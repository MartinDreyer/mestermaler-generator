# AGENTS.md

Rules and guidance for coding agents in this repo. [README.md](README.md) covers what is here, the
commands, the weekly fill and Cloudflare. `CLAUDE.md` only imports this file; make changes here.

## Shipping changes: always this way

1. Update `develop` and branch from it: `git switch develop && git pull && git switch -c <type>/<short-name>`
   (`feat/`, `fix/`, `docs/`, `chore/`).
2. Run the tests, and update the docs in the same branch (next section).
3. Open a PR to `develop` and wait for green checks.
4. To ship, open a PR from `develop` to `main`. **Merge it only when the owner has asked to ship.** Once
   automatic deploys are switched on, merging also deploys to Cloudflare.

This also goes for urgent fixes and one-line changes. GitHub refuses direct pushes, and any PR to `main` that
isn't from `develop`. If something blocks you, fix the cause or tell the owner. Never bypass, weaken or
switch off a branch rule, a required check or a test. If several repos change together, ship the database
first, then the generator, then the app.

## Docs: part of every change

A change isn't done while a doc still describes the old behaviour. Before you open the PR:

- Search the Markdown files, workflow comments and `.env.example` files, in **all three repos**, for what
  you changed: commands, file names, settings, secrets, table columns, behaviour. Fix or delete what is no
  longer true. If another repo's docs need it, open a PR there too.
- Each fact has one home. Link to it instead of repeating it.
- Open work for all three repos is in `TODO.md` and `ROADMAP.md` in the `mestermaler-app` repo. Delete the line when
  something ships, and add one when new work is agreed. Don't start a list here.
- Run the commands and open the links you add or change.
- Keep it short and in plain words. Describe how things are now; git has the history.
- In the PR description, say which docs you updated, or that none needed it.

## Never without the owner asking

- Run a fill or publish against the hosted Supabase project. `backend/.env` points at it, and its data is
  live. Use `.env.local` for development.
- Deploy to Cloudflare, or change anything in that account.
- Put a secret in a file, a log or a PR. The repos are public.

Cloudflare here means the `cf` CLI and `cloudflare.config.ts`, not Wrangler.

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
