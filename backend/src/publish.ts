import * as canvas from "canvas";
import { randomUUID } from "crypto";
import { PUZZLES_BUCKET, supabase } from "./supabaseClient";
import { SmkArtwork } from "./smkClient";
import { GenerateResult } from "./generate";
import { generatePaintingBlurb } from "./enrichment";
import { Settings } from "../../src/settings";

// Longest edge of the generated reference thumbnail, in px. This only needs to be big
// enough for the app's history/archive grid tiles, which are a few hundred CSS px
// square at most.
const THUMBNAIL_MAX_DIMENSION = 320;
const THUMBNAIL_JPEG_QUALITY = 0.82;

// The full reference photo the app downloads when a painting is completed. SMK
// originals can be thousands of px and hundreds of MB; 2048px is plenty for an iPad
// screen and keeps each file to a few MB at most, well under the bucket's 50MiB
// limit and the hosting plan's egress budget.
const REFERENCE_MAX_DIMENSION = 2048;
const REFERENCE_JPEG_QUALITY = 0.85;

function drawScaledJpeg(img: canvas.Image, maxDimension: number, quality: number): { buffer: Buffer; width: number; height: number } {
    const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const c = canvas.createCanvas(width, height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0, width, height);

    return { buffer: c.toBuffer("image/jpeg", { quality }), width, height };
}

// Also returns the source image's own pixel dimensions (reference_width/height —
// see mestermaler-db's puzzle_reference_dimensions migration) as a side effect of the
// decode this already has to do. Used by backfillThumbnails.ts.
export async function createThumbnail(imageBuffer: Buffer): Promise<{ buffer: Buffer; sourceWidth: number; sourceHeight: number }> {
    const img = await canvas.loadImage(imageBuffer);
    const { buffer } = drawScaledJpeg(img, THUMBNAIL_MAX_DIMENSION, THUMBNAIL_JPEG_QUALITY);
    return { buffer, sourceWidth: img.width, sourceHeight: img.height };
}

/**
 * Decodes the source image once and produces both stored variants: the reference photo
 * (JPEG, at most REFERENCE_MAX_DIMENSION px) and its thumbnail. width/height are the
 * stored reference photo's, which is what the app actually displays (same aspect ratio
 * as the original either way).
 */
export async function prepareReferenceImages(
    imageBuffer: Buffer,
): Promise<{ reference: Buffer; thumbnail: Buffer; width: number; height: number }> {
    const img = await canvas.loadImage(imageBuffer);
    const reference = drawScaledJpeg(img, REFERENCE_MAX_DIMENSION, REFERENCE_JPEG_QUALITY);
    const thumbnail = drawScaledJpeg(img, THUMBNAIL_MAX_DIMENSION, THUMBNAIL_JPEG_QUALITY);
    return { reference: reference.buffer, thumbnail: thumbnail.buffer, width: reference.width, height: reference.height };
}

/**
 * Paintings whose puzzle has actually been scheduled into rotation (i.e. shown, or
 * guaranteed to be shown, to end users). A painting that was only generated/previewed as
 * a draft and never scheduled is still fair game and won't show up here.
 */
export async function listUsedSmkObjectNumbers(): Promise<Set<string>> {
    const { data, error } = await supabase.from("paintings").select("smk_object_number").not("used_at", "is", null);
    if (error) throw error;
    return new Set((data || []).map((row) => row.smk_object_number as string));
}

export async function ensurePainting(artwork: SmkArtwork): Promise<{ id: string }> {
    const { data: existing, error: selectError } = await supabase
        .from("paintings")
        .select("id")
        .eq("smk_object_number", artwork.objectNumber)
        .maybeSingle();
    if (selectError) throw selectError;
    if (existing) return existing;

    const { data, error } = await supabase
        .from("paintings")
        .insert({
            smk_object_number: artwork.objectNumber,
            title: artwork.title,
            artist: artwork.artist,
            production_date: artwork.productionDate,
            source_image_url: artwork.imageUrl,
            license: "public_domain",
        })
        .select("id")
        .single();
    if (error) throw error;

    // Best-effort, non-fatal: a new painting is worth enriching once, but a missing
    // ANTHROPIC_API_KEY or a failed request must never block publishing the puzzle
    // (generatePaintingBlurb already catches its own errors and returns null).
    const blurb = await generatePaintingBlurb(artwork.title, artwork.artist);
    if (blurb) {
        const { error: blurbError } = await supabase.from("paintings").update({ ai_summary: blurb }).eq("id", data.id);
        if (blurbError) console.error("Failed to save painting blurb (non-fatal):", blurbError);
    }

    return data;
}

export interface PublishPuzzleInput {
    paintingId: string;
    settings: Settings;
    generated: GenerateResult;
    // The downloaded source image (any format canvas can decode); re-encoded here as a
    // bounded-size JPEG before upload, see prepareReferenceImages.
    referenceImage: { buffer: Buffer; contentType: string };
    status: "draft" | "published";
}

/**
 * Uploads the puzzle's files first and only then inserts its row, so a puzzle never
 * exists (let alone as "published") with missing or empty file paths. If any upload or
 * the insert fails, files uploaded so far are removed again (best effort) and the error
 * is rethrown.
 */
export async function publishPuzzle(
    input: PublishPuzzleInput,
): Promise<{ id: string; svgStoragePath: string; referencePngStoragePath: string; referenceThumbnailStoragePath: string }> {
    const puzzleId = randomUUID();
    const svgPath = `${puzzleId}/puzzle.svg`;
    // Column is named reference_png_storage_path for historical reasons; the file is
    // always a JPEG now.
    const refPath = `${puzzleId}/reference.jpg`;
    const thumbPath = `${puzzleId}/thumbnail.jpg`;

    const images = await prepareReferenceImages(input.referenceImage.buffer);

    const uploads: Array<{ path: string; body: Buffer | string; contentType: string }> = [
        { path: svgPath, body: input.generated.svg, contentType: "image/svg+xml" },
        { path: refPath, body: images.reference, contentType: "image/jpeg" },
        { path: thumbPath, body: images.thumbnail, contentType: "image/jpeg" },
    ];
    const uploaded: string[] = [];

    try {
        for (const file of uploads) {
            const { error } = await supabase.storage
                .from(PUZZLES_BUCKET)
                .upload(file.path, file.body, { contentType: file.contentType, upsert: true });
            if (error) throw error;
            uploaded.push(file.path);
        }

        const { error: insertError } = await supabase.from("puzzles").insert({
            id: puzzleId,
            painting_id: input.paintingId,
            settings: input.settings,
            palette: input.generated.palette.map((p) => ({ num: p.index, rgb: p.color })),
            svg_storage_path: svgPath,
            reference_png_storage_path: refPath,
            reference_thumbnail_storage_path: thumbPath,
            reference_width: images.width,
            reference_height: images.height,
            status: input.status,
        });
        if (insertError) throw insertError;
    } catch (err) {
        if (uploaded.length > 0) {
            const { error: cleanupError } = await supabase.storage.from(PUZZLES_BUCKET).remove(uploaded);
            if (cleanupError) console.error(`Failed to clean up uploads for puzzle ${puzzleId}:`, cleanupError);
        }
        throw err;
    }

    return { id: puzzleId, svgStoragePath: svgPath, referencePngStoragePath: refPath, referenceThumbnailStoragePath: thumbPath };
}

export interface ScheduleInput {
    puzzleId: string;
    paintingId: string;
    cadence: "daily" | "weekly" | "custom";
    activeFrom: string;
    activeUntil: string;
}

export async function scheduleRotation(input: ScheduleInput): Promise<{ id: string }> {
    const { data, error } = await supabase
        .from("rotation_schedule")
        .insert({
            puzzle_id: input.puzzleId,
            cadence: input.cadence,
            active_from: input.activeFrom,
            active_until: input.activeUntil,
        })
        .select("id")
        .single();
    if (error) throw error;

    // Scheduling is what actually commits a painting to being shown to end users, so
    // that's the moment it should stop being offered as a candidate for new puzzles.
    const { error: usedError } = await supabase
        .from("paintings")
        .update({ used_at: new Date().toISOString() })
        .eq("id", input.paintingId);
    if (usedError) throw usedError;

    return data;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Where the next rotation slot should start: right after the latest scheduled window's
 * end, or now if nothing is scheduled (or the schedule has already lapsed). Window
 * length is `cadenceDays` (7 = weekly, 1 = daily, or any other configured interval).
 * `coversNow` tells the caller whether a puzzle is currently live, so a startup/interval
 * check can skip preparing a new one when one's already showing.
 */
export async function getNextRotationWindow(cadenceDays: number): Promise<{ activeFrom: Date; activeUntil: Date; coversNow: boolean }> {
    const { data, error } = await supabase
        .from("rotation_schedule")
        .select("active_until")
        .order("active_until", { ascending: false })
        .limit(1);
    if (error) throw error;

    const now = new Date();
    const latestEnd = data && data[0] ? new Date(data[0].active_until as string) : null;
    const coversNow = latestEnd !== null && latestEnd > now;
    const activeFrom = coversNow ? (latestEnd as Date) : now;
    const activeUntil = new Date(activeFrom.getTime() + cadenceDays * DAY_MS);
    return { activeFrom, activeUntil, coversNow };
}

export async function listSchedule() {
    // Newest first: the row an admin cares most about (what's active now, what's
    // coming up next) is always near the top instead of buried below months of past
    // history — the UI itself marks each row past/active/upcoming (see app.js).
    const { data, error } = await supabase
        .from("rotation_schedule")
        .select("id, cadence, active_from, active_until, puzzles(id, status, paintings(title, artist))")
        .order("active_from", { ascending: false });
    if (error) throw error;
    return data;
}

/**
 * Every painting pulled from SMK so far, newest first, with its usage status —
 * "used" (used_at set, i.e. actually scheduled into rotation at some point) vs still
 * available as a candidate for a future puzzle.
 */
export async function listPaintings() {
    const { data, error } = await supabase
        .from("paintings")
        .select("id, title, artist, smk_object_number, used_at, fetched_at")
        .order("fetched_at", { ascending: false });
    if (error) throw error;
    return data;
}

/**
 * Puzzles that have been generated (and possibly published) but never actually put into
 * the rotation schedule — i.e. "prepared but not used yet". Drafts from the manual
 * Generate panel land here until published+scheduled, and a published-but-unscheduled
 * puzzle (published without picking a date range) would too.
 */
export async function listUnscheduledPuzzles() {
    const [{ data: scheduled, error: scheduleError }, { data: puzzles, error: puzzleError }] = await Promise.all([
        supabase.from("rotation_schedule").select("puzzle_id"),
        supabase.from("puzzles").select("id, status, created_at, paintings(title, artist)").order("created_at", { ascending: false }),
    ]);
    if (scheduleError) throw scheduleError;
    if (puzzleError) throw puzzleError;

    const scheduledIds = new Set((scheduled || []).map((row) => row.puzzle_id as string));
    return (puzzles || []).filter((p) => !scheduledIds.has(p.id as string));
}
