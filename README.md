# MesterMaler generator

Turns paintings from [SMK's open API](https://api.smk.dk/api/v1/docs) into paint-by-numbers puzzles and publishes
them to the [database](https://github.com/MartinDreyer/mestermaler-db) that the
[MesterMaler app](https://github.com/MartinDreyer/mestermaler-app) reads. The app's README explains how the
three repos fit together.

| Folder | What it is |
|---|---|
| `src/` | The image pipeline: picture in, numbered regions out |
| `backend/` | The admin panel, publishing, and the weekly fill |
| `cloudflare/` | Runs `backend/` on Cloudflare, behind a login |

## Run it

Set up a local Supabase and `backend/.env.local` first:
[DEV_SETUP.md](https://github.com/MartinDreyer/mestermaler-app/blob/main/DEV_SETUP.md). Then, in `backend/`:

```
npm run dev:local         # admin panel on http://127.0.0.1:4000, against .env.local
npm run dev               # the same against .env (the hosted project: changes are live)
npm run fill              # prepare puzzles until the schedule reaches 21 days ahead
npm run fill:check        # only report how far the schedule reaches
npm run test:local-db     # all tests, on a throwaway Supabase (needs Docker)
```

`docker compose up` runs the panel from the Docker image instead. Locally the panel has no login, so
it listens only on this machine. Keep it that way.

## Weekly fill

Once a week, `npm run fill` picks random unused paintings and schedules puzzles until 21 days are
covered. Rerunning it is safe. Exactly one place does this, chosen by the GitHub repository variable
`PUZZLE_FILL_HOST`:

| Value | Who fills | What GitHub's *Weekly puzzle fill* does (Mondays 06:17 UTC) |
|---|---|---|
| not set | GitHub Actions | Fills the schedule |
| `cloudflare` | The Worker, Mondays 04:17 UTC | Checks the result, changes nothing |

Cloudflare reads the variable when it is deployed, so run *Deploy to Cloudflare* after changing it.
Either way, GitHub opens a `schedule-alert` issue if something is wrong.

## On Cloudflare

A Worker (`cloudflare/src/index.ts`) passes requests to one container running the Docker image. It lets
in only the address in `ADMIN_EMAIL`, logged in through Cloudflare Access, and refuses everyone if
either is missing. The container sleeps after 30 minutes without use. Unpublished previews are lost then.

- **Deploy:** *Deploy to Cloudflare* in GitHub Actions, by hand on `main`. With the repository variable
  `CLOUDFLARE_AUTO_DEPLOY` set to `true`, it also runs after every merge to `main` that passes CI.
- **First-time setup and the custom domain:**
  [OWNER_STEPS.md](https://github.com/MartinDreyer/mestermaler-app/blob/main/OWNER_STEPS.md).
- **Check changes** in `cloudflare/`: `npm ci && npm run check` (types, tests, image build and a deploy
  dry run, no Cloudflare login needed).
- **Try it locally:** put `ADMIN_EMAIL`, `SUPABASE_URL` (with `host.docker.internal` as the host),
  `SUPABASE_SECRET_KEY` and an empty `ANTHROPIC_API_KEY` in `cloudflare/.dev.vars`, then run
  `DEV_ACCESS_EMAIL=<the same address> npm run dev`. Without `DEV_ACCESS_EMAIL` you see what a stranger sees.

## Branches

Feature branch → PR to `develop` → PR from `develop` to `main`. GitHub refuses anything else.

## Credit

The image pipeline comes from [drake7707/paintbynumbersgenerator](https://github.com/drake7707/paintbynumbersgenerator)
(MIT, see [LICENSE](LICENSE)). Its web app and command line tool are not part of this repo; use the original for those.
