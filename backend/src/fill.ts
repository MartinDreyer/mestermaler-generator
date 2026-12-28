// Keeps the rotation schedule filled ahead of time. Used by the one-shot command
// (fillCli.ts, run weekly by GitHub Actions) and by the admin server's hourly check.
// Safe to rerun: it only prepares puzzles while the schedule ends before the horizon.

import { getGeneratorConfig } from "./config";
import { DailyPreparationResult, defaultPreparationDeps, PreparationDeps, runDailyPreparation } from "./daily";
import { getNextRotationWindow } from "./publish";
import { supabase } from "./supabaseClient";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FillOptions {
    aheadDays: number;
    // Upper bound per run, so a misconfiguration can't loop forever.
    maxPreparations?: number;
    deps?: PreparationDeps;
}

export interface Coverage {
    activeNow: boolean;
    coveredUntil: Date | null;
    // Whole schedule left from now, counted only if a puzzle is active now.
    daysAhead: number;
}

export interface FillReport extends Coverage {
    enabled: boolean;
    cadenceDays: number;
    prepared: DailyPreparationResult[];
}

export async function getCoverage(now = new Date()): Promise<Coverage> {
    const nowIso = now.toISOString();
    const [{ data: active, error: activeError }, { data: latest, error: latestError }] = await Promise.all([
        supabase.from("rotation_schedule").select("id").lte("active_from", nowIso).gt("active_until", nowIso).limit(1),
        supabase.from("rotation_schedule").select("active_until").order("active_until", { ascending: false }).limit(1),
    ]);
    if (activeError) throw activeError;
    if (latestError) throw latestError;
    const activeNow = (active || []).length > 0;
    const coveredUntil = latest && latest[0] ? new Date(latest[0].active_until as string) : null;
    const daysAhead = activeNow && coveredUntil ? Math.max(0, (coveredUntil.getTime() - now.getTime()) / DAY_MS) : 0;
    return { activeNow, coveredUntil, daysAhead };
}

export async function fillSchedule(options: FillOptions): Promise<FillReport> {
    const config = await getGeneratorConfig();
    const prepared: DailyPreparationResult[] = [];
    if (config.enabled) {
        const max = options.maxPreparations ?? 20;
        for (let i = 0; i < max; i++) {
            // Recomputed each time: a preparation takes a while, and the schedule must
            // still reach aheadDays when the run ends, not just when it started.
            const horizon = new Date(Date.now() + options.aheadDays * DAY_MS);
            const window = await getNextRotationWindow(config.cadenceDays);
            if (window.coversNow && window.activeFrom > horizon) break;
            prepared.push(await runDailyPreparation(options.deps ?? defaultPreparationDeps));
        }
    }
    return { enabled: config.enabled, cadenceDays: config.cadenceDays, prepared, ...(await getCoverage()) };
}

/** Problems that should alert the owner, or [] when the schedule is healthy. */
export function coverageProblems(report: Coverage & { enabled?: boolean }, minDaysAhead: number): string[] {
    const problems: string[] = [];
    if (report.enabled === false) problems.push("Automation is disabled in generator_config (enabled = false), so no puzzles were prepared.");
    if (!report.activeNow) problems.push("No puzzle is active right now: the app shows 'no painting this week'.");
    else if (report.daysAhead < minDaysAhead) {
        problems.push(`Only ${report.daysAhead.toFixed(1)} days of puzzles are scheduled ahead (minimum ${minDaysAhead}).`);
    }
    return problems;
}
