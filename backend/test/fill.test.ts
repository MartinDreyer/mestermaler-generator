// Integration tests for scheduling, reruns and failed uploads, against a throwaway
// local Supabase (see with-test-supabase.sh). SMK and image generation are faked;
// the database, storage and publish/schedule code are real.
import { strict as assert } from "assert";
import { after, before, beforeEach, test } from "node:test";
import * as canvas from "canvas";

if (process.env.PNB_TEST_DB !== "1" || !/^http:\/\/(127\.0\.0\.1|localhost):553\d\d$/.test(process.env.SUPABASE_URL || "")) {
    throw new Error("Refusing to run: these tests wipe their database. Use `npm run test:local-db` (throwaway stack on port 553xx).");
}

import { PreparationDeps } from "../src/daily";
import { coverageProblems, fillSchedule, getCoverage } from "../src/fill";
import { updateGeneratorConfig } from "../src/config";
import { PUZZLES_BUCKET, supabase } from "../src/supabaseClient";
import { SmkArtwork } from "../src/smkClient";

const DAY = 24 * 3600 * 1000;
let counter = 0;
const png = (() => {
    const c = canvas.createCanvas(40, 30);
    const g = c.getContext("2d");
    g.fillStyle = "#2d6a4f"; g.fillRect(0, 0, 40, 30); g.fillStyle = "#e9c46a"; g.fillRect(0, 0, 20, 15);
    return c.toBuffer("image/png");
})();

function fakeDeps(svg: () => string = () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><path d="M0 0h40v30H0z"/></svg>'): PreparationDeps {
    return {
        pickArtworks: async (_exclude, count) =>
            Array.from({ length: count }, (): SmkArtwork => {
                counter += 1;
                return { objectNumber: `TEST-${counter}`, title: `Test painting ${counter}`, artist: "Test", productionDate: null, imageUrl: "https://example.test/x.jpg", thumbnailUrl: "https://example.test/t.jpg", iiifId: null, imageWidth: 40, imageHeight: 30 };
            }),
        downloadImage: async () => ({ buffer: png, contentType: "image/png" }),
        generate: async () => ({ svg: svg(), width: 40, height: 30, palette: [{ index: 1, color: [45, 106, 79] }] as any }),
    };
}

async function wipe(): Promise<void> {
    for (const table of ["rotation_schedule", "puzzles", "paintings"]) {
        const { error } = await supabase.from(table).delete().not("id", "is", null);
        if (error) throw error;
    }
    const { data } = await supabase.storage.from(PUZZLES_BUCKET).list("", { limit: 1000 });
    for (const dir of data || []) {
        const { data: files } = await supabase.storage.from(PUZZLES_BUCKET).list(dir.name);
        if (files && files.length) await supabase.storage.from(PUZZLES_BUCKET).remove(files.map((f) => `${dir.name}/${f.name}`));
    }
}

async function counts() {
    const { count: puzzles } = await supabase.from("puzzles").select("id", { count: "exact", head: true });
    const { data: windows } = await supabase.from("rotation_schedule").select("active_from, active_until").order("active_from");
    const { data: dirs } = await supabase.storage.from(PUZZLES_BUCKET).list("", { limit: 1000 });
    return { puzzles: puzzles || 0, windows: windows || [], storageDirs: (dirs || []).length };
}

before(async () => { await updateGeneratorConfig({ enabled: true, cadenceDays: 7 }); });
beforeEach(wipe);
after(wipe);

test("fills an empty schedule at least 21 days ahead, with one puzzle active now and no gaps", async () => {
    const report = await fillSchedule({ aheadDays: 21, deps: fakeDeps() });
    assert.equal(report.prepared.length, 4, "weekly cadence: the 4th week takes it past 21 days");
    assert.ok(report.activeNow);
    assert.ok(report.daysAhead >= 21, `daysAhead ${report.daysAhead}`);
    const { windows, puzzles, storageDirs } = await counts();
    assert.equal(puzzles, 4);
    assert.equal(storageDirs, 4);
    for (let i = 1; i < windows.length; i++) {
        assert.equal(new Date(windows[i].active_from).getTime(), new Date(windows[i - 1].active_until).getTime(), "windows are contiguous");
    }
    const { data: rows } = await supabase.from("puzzles").select("status, svg_storage_path, reference_png_storage_path, reference_thumbnail_storage_path, reference_width");
    for (const row of rows || []) {
        assert.equal(row.status, "published");
        assert.ok(row.svg_storage_path && row.reference_png_storage_path && row.reference_thumbnail_storage_path && row.reference_width > 0);
    }
    assert.deepEqual(coverageProblems(report, 10), []);
});

test("rerunning is safe: a second run prepares nothing and changes nothing", async () => {
    await fillSchedule({ aheadDays: 21, deps: fakeDeps() });
    const first = await counts();
    const again = await fillSchedule({ aheadDays: 21, deps: fakeDeps() });
    assert.equal(again.prepared.length, 0);
    assert.deepEqual(await counts(), first);
});

test("a schedule that runs short is topped up, not duplicated", async () => {
    await fillSchedule({ aheadDays: 7, deps: fakeDeps() });
    const short = await counts();
    assert.equal(short.puzzles, 2, "7 days ahead needs 2 weekly puzzles");
    const report = await fillSchedule({ aheadDays: 21, deps: fakeDeps() });
    assert.equal(report.prepared.length, 2);
    assert.ok(report.daysAhead >= 21);
    const { windows } = await counts();
    assert.equal(windows.length, 4);
    assert.equal(new Set(windows.map((w) => w.active_from)).size, 4, "no duplicate windows");
});

test("a failed upload leaves no puzzle row and no files, and the run fails", async () => {
    await fillSchedule({ aheadDays: 7, deps: fakeDeps() });
    const before = await counts();
    // 51 MiB SVG: over the bucket's 50 MiB limit, so every candidate's upload fails.
    const huge = () => "<svg>" + " ".repeat(51 * 1024 * 1024) + "</svg>";
    await assert.rejects(fillSchedule({ aheadDays: 21, deps: fakeDeps(huge) }));
    const afterFail = await counts();
    assert.equal(afterFail.puzzles, before.puzzles, "no puzzle row was inserted");
    assert.equal(afterFail.storageDirs, before.storageDirs, "uploaded files were cleaned up");
    assert.deepEqual(afterFail.windows, before.windows, "schedule unchanged");
});

test("alerts when under 10 days remain, nothing is active, or automation is off", async () => {
    await fillSchedule({ aheadDays: 1, deps: fakeDeps() });
    const short = await getCoverage();
    assert.ok(short.daysAhead < 10);
    assert.match(coverageProblems(short, 10).join(" "), /Only .* days/);

    await wipe();
    assert.match(coverageProblems(await getCoverage(), 10).join(" "), /No puzzle is active/);

    await updateGeneratorConfig({ enabled: false });
    try {
        const report = await fillSchedule({ aheadDays: 21, deps: fakeDeps() });
        assert.equal(report.prepared.length, 0);
        assert.match(coverageProblems(report, 10).join(" "), /disabled/);
    } finally {
        await updateGeneratorConfig({ enabled: true });
    }
});
