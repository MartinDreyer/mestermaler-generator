import { DurableObject } from "cloudflare:workers";
import { refuse, type AccessContext } from "./guard.ts";

interface Env {
    GENERATOR: DurableObjectNamespace<Generator>;
    FILL_ENABLED: string;
    ADMIN_EMAIL: string;
    SUPABASE_URL: string;
    SUPABASE_SECRET_KEY: string;
    ANTHROPIC_API_KEY: string;
}

const PORT = 4000;
// Previews live in the container's memory between "generate" and "publish", so it stays
// up for a while after the last request. It costs money only while it runs.
const SLEEP_AFTER_MS = 30 * 60 * 1000;

/** The one container: the admin panel, and the weekly fill as a second process in it. */
export class Generator extends DurableObject<Env> {
    private starting: Promise<void> | undefined;
    private filling: Promise<void> | undefined;

    constructor(ctx: DurableObjectState, env: Env) {
        super(ctx, env);
        const container = ctx.container;
        if (container?.running) void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(SLEEP_AFTER_MS));
    }

    async fetch(request: Request): Promise<Response> {
        await this.ready();
        const url = new URL(request.url);
        url.protocol = "http:";
        url.host = "container";
        return this.ctx.container!.getTcpPort(PORT).fetch(new Request(url, request));
    }

    /** Fills the schedule and resolves when done; throws if the fill reports a problem. */
    fill(): Promise<void> {
        this.filling ??= this.runFill().finally(() => {
            this.filling = undefined;
        });
        // Keeps this object, and with it the container, alive even if the caller goes away.
        this.ctx.waitUntil(this.filling.catch(() => undefined));
        return this.filling;
    }

    private async runFill(): Promise<void> {
        await this.ready();
        const process = await this.ctx.container!.exec(["node", "dist/backend/src/fillCli.js"], {
            cwd: "/app/backend",
            env: this.containerEnv(),
            stderr: "combined",
        });
        const output = await process.output();
        console.log(new TextDecoder().decode(output.stdout));
        if (output.exitCode !== 0) throw new Error(`The weekly fill failed with exit code ${output.exitCode}; see the log above.`);
    }

    private containerEnv(): Record<string, string> {
        const { SUPABASE_URL, SUPABASE_SECRET_KEY, ANTHROPIC_API_KEY } = this.env;
        return {
            SUPABASE_URL,
            SUPABASE_SECRET_KEY,
            ...(ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY } : {}),
        };
    }

    // Concurrent requests share one start.
    private ready(): Promise<void> {
        this.starting ??= this.startAndWait().finally(() => {
            this.starting = undefined;
        });
        return this.starting;
    }

    private async startAndWait(): Promise<void> {
        const container = this.ctx.container!;
        if (!container.running) {
            container.start({
                image: container.images!.base,
                instance: "standard-1",
                enableInternet: true,
                env: this.containerEnv(),
            });
            this.ctx.waitUntil(
                container.monitor().then(
                    () => console.log("Container stopped"),
                    (error: unknown) => console.error("Container failed:", error),
                ),
            );
        }
        await container.setInactivityTimeout(SLEEP_AFTER_MS);

        const port = container.getTcpPort(PORT);
        for (let attempt = 0; attempt < 150; attempt++) {
            try {
                const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
                await response.body?.cancel();
                if (response.ok) return;
            } catch {
                // Not listening yet.
            }
            await scheduler.wait(200);
        }
        throw new Error("The generator container did not start in time.");
    }
}

// One fixed name, so there is never more than one container.
const theGenerator = (env: Env) => env.GENERATOR.getByName("generator");

export default {
    async fetch(request, env, ctx): Promise<Response> {
        const refusal = await refuse(request, (ctx as { access?: AccessContext }).access, env.ADMIN_EMAIL);
        if (refusal) return new Response(refusal.message, { status: refusal.status });
        try {
            return await theGenerator(env).fetch(request);
        } catch (error) {
            console.error(error);
            // The panel shows the "error" field of JSON answers.
            return Response.json({ error: "The generator is not available right now. Try again in a minute." }, { status: 503 });
        }
    },

    async scheduled(_controller, env): Promise<void> {
        if (env.FILL_ENABLED !== "true") {
            console.log("Weekly fill skipped: GitHub Actions fills the schedule (PUZZLE_FILL_HOST).");
            return;
        }
        await theGenerator(env).fill();
    },
} satisfies ExportedHandler<Env>;
