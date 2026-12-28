// Fully-automated pipeline: pick a not-yet-used SMK painting, generate its puzzle, and
// publish it straight into the next rotation slot. This is what "find a new one on
// schedule and prepare it" runs, whether triggered manually (POST /api/daily/run) or by
// the server's own interval check (see server.ts) — no control-panel review step in
// between, since the goal is a self-sustaining supply of puzzles for the frontend.
//
// Cadence and generation tuning come from generator_config (see config.ts) rather than
// being hardcoded, so the admin panel's Settings section controls this end-to-end.

import { getGeneratorConfig } from "./config";
import { DEFAULT_SVG_OPTIONS, GenerateResult, generatePuzzle, SvgRenderOptions } from "./generate";
import { ensurePainting, getNextRotationWindow, listUsedSmkObjectNumbers, publishPuzzle, scheduleRotation } from "./publish";
import { downloadArtworkImage, pickRandomArtworks, SmkArtwork } from "./smkClient";

// The outside-world steps of a preparation, injectable so tests can run the real
// database/storage flow without SMK or the (slow) image pipeline.
export interface PreparationDeps {
    pickArtworks: (exclude: Set<string>, count: number) => Promise<SmkArtwork[]>;
    downloadImage: (artwork: SmkArtwork) => Promise<{ buffer: Buffer; contentType: string }>;
    generate: (buffer: Buffer, settings: Settings, svgOptions: SvgRenderOptions) => Promise<GenerateResult>;
}

export const defaultPreparationDeps: PreparationDeps = {
    pickArtworks: pickRandomArtworks,
    downloadImage: downloadArtworkImage,
    generate: generatePuzzle,
};
import { Settings } from "../../src/settings";

function cadenceLabel(cadenceDays: number): "daily" | "weekly" | "custom" {
    if (cadenceDays === 1) return "daily";
    if (cadenceDays === 7) return "weekly";
    return "custom";
}

const MAX_ARTWORK_ATTEMPTS = 3;

export interface DailyPreparationResult {
    artwork: SmkArtwork;
    paintingId: string;
    puzzleId: string;
    scheduleId: string;
    activeFrom: string;
    activeUntil: string;
}

export async function runDailyPreparation(deps: PreparationDeps = defaultPreparationDeps): Promise<DailyPreparationResult> {
    const config = await getGeneratorConfig();

    // Same rationale as /api/generate's default in server.ts: SMK originals can be
    // several thousand px wide, and this pipeline runs unattended, so it favors a fast,
    // bounded run over maximum facet detail — the resize cap stays fixed (not
    // user-configurable), while color/facet/region tuning comes from generator_config.
    const settings = Object.assign(new Settings(), {
        resizeImageWidth: 640,
        resizeImageHeight: 640,
        kMeansNrOfClusters: config.nrOfColors,
        maximumNumberOfFacets: config.maxFacets,
        removeFacetsSmallerThanNrOfPoints: config.minFacetSize,
        maxFacetsPerColor: config.maxRegionsPerColor,
    });

    // A few candidates rather than one: an unattended run shouldn't fail outright just
    // because one painting's image can't be downloaded or decoded.
    const usedObjectNumbers = await listUsedSmkObjectNumbers();
    const candidates = await deps.pickArtworks(usedObjectNumbers, MAX_ARTWORK_ATTEMPTS);
    if (candidates.length === 0) {
        throw new Error("No unused SMK artworks found to prepare a puzzle from.");
    }

    let artwork: SmkArtwork | null = null;
    let painting: { id: string } | null = null;
    let puzzle: { id: string } | null = null;
    let lastError: unknown = null;
    for (const candidate of candidates) {
        try {
            const { buffer, contentType } = await deps.downloadImage(candidate);
            const generated = await deps.generate(buffer, settings, DEFAULT_SVG_OPTIONS);
            const candidatePainting = await ensurePainting(candidate);
            puzzle = await publishPuzzle({
                paintingId: candidatePainting.id,
                settings,
                generated,
                referenceImage: { buffer, contentType },
                status: "published",
            });
            artwork = candidate;
            painting = candidatePainting;
            break;
        } catch (err) {
            lastError = err;
            console.warn(`Could not prepare a puzzle from ${candidate.objectNumber} ("${candidate.title}"), trying another:`, (err as Error).message);
        }
    }
    if (!artwork || !painting || !puzzle) {
        throw lastError ?? new Error("Failed to prepare a puzzle from any candidate artwork.");
    }

    const window = await getNextRotationWindow(config.cadenceDays);
    const schedule = await scheduleRotation({
        puzzleId: puzzle.id,
        paintingId: painting.id,
        cadence: cadenceLabel(config.cadenceDays),
        activeFrom: window.activeFrom.toISOString(),
        activeUntil: window.activeUntil.toISOString(),
    });

    return {
        artwork,
        paintingId: painting.id,
        puzzleId: puzzle.id,
        scheduleId: schedule.id,
        activeFrom: window.activeFrom.toISOString(),
        activeUntil: window.activeUntil.toISOString(),
    };
}
