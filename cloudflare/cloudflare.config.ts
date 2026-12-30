// The generator on Cloudflare. Values that differ per deploy come from the environment
// (GitHub variables, see .github/workflows/deploy-cloudflare.yml):
//   PUZZLE_FILL_HOST  "cloudflare" lets the weekly run here fill the schedule. Anything
//                     else leaves that to GitHub Actions, so only one place ever does it.
//   CUSTOM_DOMAIN     e.g. mestermaler.deklogeugler.dk, once its DNS is on Cloudflare.
//                     Empty: the panel is on workers.dev.
import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const NAME = "mestermaler-generator";
const customDomain = process.env.CUSTOM_DOMAIN?.trim();
// Local development only: pretend this email logged in through Cloudflare Access.
const devEmail = process.env.DEV_ACCESS_EMAIL?.trim();

const generator = defineContainer({
    name: NAME,
    schedulingPolicy: "durable-object",
    images: { base: { dockerfile: "../Dockerfile", buildContext: ".." } },
});

export default defineConfig(({ mode }) => ({
    worker: {
        name: NAME,
        entrypoint,
        compatibilityDate: "2026-12-17",
        workersDev: !customDomain,
        previewUrls: false,
        ...(customDomain ? { domains: [customDomain] } : {}),
        ...(mode === "development" && devEmail ? { access: { dev: { aud: "local-dev", identity: { email: devEmail } } } } : {}),
        observability: { enabled: true },
        // Mondays 04:17 UTC, two hours before the GitHub run checks the result.
        triggers: [triggers.scheduled({ schedule: "17 4 * * 1" })],
        env: {
            GENERATOR: bindings.durableObject({ worker: NAME, exportName: "Generator" }),
            FILL_ENABLED: bindings.text(process.env.PUZZLE_FILL_HOST === "cloudflare" ? "true" : "false"),
            ADMIN_EMAIL: bindings.secret(),
            SUPABASE_URL: bindings.secret(),
            SUPABASE_SECRET_KEY: bindings.secret(),
            // Empty when AI painting texts are off.
            ANTHROPIC_API_KEY: bindings.secret(),
        },
        exports: {
            Generator: exports.durableObject({ storage: "sqlite", container: generator }),
        },
    },
    containers: [generator],
}));
