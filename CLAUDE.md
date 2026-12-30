# CLAUDE.md

Guidance for Claude Code in this repo. [README.md](README.md) covers what is here, the commands, the
weekly fill and Cloudflare.

## Working rules

- **Branches:** feature branch → PR to `develop` → PR from `develop` to `main`. Branch rules enforce it.
- **Hosted data is live.** `backend/.env` points at the hosted Supabase project. Use `.env.local` for
  development. Without the owner asking, don't run a fill or publish against the hosted project, and
  don't deploy to Cloudflare or change anything in that account.
- **Tracker:** `TODO.md` and `ROADMAP.md` in the sibling `pnb-app` repo cover this repo too. Update them
  there when work ships or is agreed; don't start a copy here.
- **Cloudflare:** the project uses the `cf` CLI and `cloudflare.config.ts`, not Wrangler.

## The image pipeline (`src/`, called from `backend/src/generate.ts`)

1. Resize the image (the backend caps it at 640 px, to keep generation fast).
2. Reduce it to a few colours with k-means (`colorreductionmanagement.ts`). `randomSeed` makes it repeatable.
3. Find the regions, called facets, and remove small ones (`facetCreator.ts`, `facetReducer.ts`). There
   are caps on the total and per colour. This runs several times together with the removal of
   one-pixel strips, because each can cause the other.
4. Trace and smooth the borders (`facetBorderTracer.ts`, `facetBorderSegmenter.ts`).
5. Place the number labels (`facetLabelPlacer.ts`).
6. Write the SVG and the palette (`generate.ts`). The app relies on each region being a `<path>` filled
   with its exact palette colour, followed by its `<g class="label">`.

`backend/test/engine.test.ts` fails if the output changes for the same input. If you meant to change
it, look at the new result and update the hash.

## Publishing (`backend/src/publish.ts`)

Files are uploaded before the puzzle row is written, and removed again if anything fails, so the app
never sees half a puzzle. Source images come from SMK's image server at 2048 px, not as originals,
which can be hundreds of MB.
