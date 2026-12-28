// One-shot schedule fill: `npm run fill`. Prepares puzzles until the schedule
// reaches PREPARE_AHEAD_DAYS (default 21) ahead, then exits non-zero if anything
// failed or fewer than MIN_DAYS_AHEAD (default 10) days remain, so the weekly
// GitHub Actions run (and anyone running it by hand) notices.
import "dotenv/config";
import { appendFileSync } from "fs";
import { coverageProblems, fillSchedule } from "./fill";

const aheadDays = Math.max(1, Number(process.env.PREPARE_AHEAD_DAYS) || 21);
const minDaysAhead = Math.max(0, Number(process.env.MIN_DAYS_AHEAD) || 10);

function summary(lines: string[]): void {
    const text = lines.join("\n");
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
}

async function main(): Promise<void> {
    const host = new URL(process.env.SUPABASE_URL || "http://missing").host;
    console.log(`Filling the schedule ${aheadDays} days ahead on ${host}...`);
    const report = await fillSchedule({ aheadDays });
    const lines = [
        `## Puzzle schedule`,
        ``,
        `- Prepared this run: ${report.prepared.length}`,
        ...report.prepared.map((p) => `  - ${p.activeFrom.slice(0, 10)} → ${p.activeUntil.slice(0, 10)}: ${p.artwork.title} (${p.artwork.objectNumber})`),
        `- Active puzzle now: ${report.activeNow ? "yes" : "NO"}`,
        `- Scheduled until: ${report.coveredUntil ? report.coveredUntil.toISOString() : "nothing scheduled"}`,
        `- Days ahead: ${report.daysAhead.toFixed(1)} (target ${aheadDays}, alert below ${minDaysAhead})`,
    ];
    const problems = coverageProblems(report, minDaysAhead);
    if (problems.length) lines.push("", "### Problems", ...problems.map((p) => `- ${p}`));
    summary(lines);
    if (problems.length) process.exitCode = 1;
}

main().catch((err) => {
    console.error("Schedule fill failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
});
