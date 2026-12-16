# anime-notify

Get a LINE message when a new episode of an anime you are watching comes out.

anime-notify reads the **Watching** list of your [AniList](https://anilist.co) account, checks
AniList's airing schedule every 15 minutes, and pushes one LINE message for every batch of
newly aired episodes. A [GitHub Actions](https://docs.github.com/actions) schedule fetches
AniList; a [Cloudflare Worker](https://developers.cloudflare.com/workers/) records what has been
sent in [D1](https://developers.cloudflare.com/d1/) and pushes to LINE, so the same episode is
never announced twice. Everything fits in the free tiers of AniList, GitHub, Cloudflare and LINE.

```
📺 2 new episodes are out!

• The Apothecary Diaries Season 3 — EP 11/12
  Aired Fri 11 Dec 2026, 21:00 (ICT)
  https://anilist.co/anime/195516

• Firefly Wedding — EP 10/12
  Aired Fri 11 Dec 2026, 21:30 (ICT)
  https://anilist.co/anime/205909
```

## How it works

```mermaid
flowchart LR
  gha["GitHub Actions<br/>every 15 min<br/>scripts/check.ts"]
  gha -- "1. Watching list +<br/>airingSchedules (last 6 h)" --> anilist[(AniList<br/>GraphQL API)]
  gha -- "2. POST /notify<br/>Bearer NOTIFY_SECRET" --> worker["Cloudflare Worker"]
  worker -- "3. claim new episodes<br/>INSERT … ON CONFLICT DO NOTHING" --> d1[(D1<br/>notified_episodes)]
  worker -- "4. push one message" --> line[LINE Messaging API]
```

1. The workflow fetches the media ids on the user's `CURRENT` and `REPEATING` lists, then the
   episodes of those shows that aired in the last `LOOKBACK_HOURS`.
2. It posts them to the Worker's `POST /notify`, authenticated with a shared secret.
3. The Worker validates the payload, applies its own time window, and **claims** each episode in
   D1. The primary key `(media_id, episode)` plus `ON CONFLICT DO NOTHING RETURNING` means only
   one request can claim an episode, even if two overlap.
4. It pushes the claimed episodes as one LINE text message. If the push fails, the claims are
   deleted so the next run tries again. If nothing new was claimed, LINE is not called at all.

**Why the fetch runs on GitHub and not in the Worker:** AniList answers every request from
Cloudflare Workers with `403 "You have been manually blocked"`, with or without a `User-Agent`,
while the same request from a normal machine works. The first version of this project used a
Workers cron trigger and hit exactly that in production, so fetching moved to GitHub Actions.

| File | Purpose |
|------|---------|
| [`.github/workflows/notify.yml`](.github/workflows/notify.yml) | Schedule that runs `npm run check` every 15 minutes |
| [`scripts/check.ts`](scripts/check.ts) | Fetches aired episodes from AniList and posts them to the Worker |
| [`src/index.ts`](src/index.ts) | Worker entry: `POST /notify` (auth, validation, error mapping) |
| [`src/notify.ts`](src/notify.ts) | Config checks and the claim → push / release logic |
| [`src/payload.ts`](src/payload.ts) | Validation of the `/notify` request body |
| [`src/anilist.ts`](src/anilist.ts) | AniList GraphQL queries (no auth, no SDK) |
| [`src/store.ts`](src/store.ts) | D1 claim / release / prune |
| [`src/line.ts`](src/line.ts) | LINE push API call with an `X-Line-Retry-Key` and a timeout |
| [`src/format.ts`](src/format.ts) | Message text and Asia/Bangkok time formatting |
| [`scripts/upcoming.ts`](scripts/upcoming.ts) | CLI: episodes airing in the next 24 h |
| [`migrations/`](migrations) | D1 schema |
| [`tests/`](tests) | Vitest tests against a real local D1 (via `wrangler`'s `getPlatformProxy`) |

## Quick start (no accounts needed)

Requirements: Node.js 22 or newer.

```bash
git clone https://github.com/kittanu-t/anime-notify.git
cd anime-notify
npm ci
```

See what will air in the next 24 hours for any AniList user with a public list:

```bash
npm run upcoming -- <anilist-username>
```

```
AniList user "<anilist-username>": 4 title(s) on Watching list
Episodes airing in the next 24h (times in Asia/Bangkok):
  Fri 18 Dec 2026, 21:00  The Apothecary Diaries Season 3 — EP 12/12  [airingAt=1797602400] https://anilist.co/anime/195516
  Fri 18 Dec 2026, 21:30  Firefly Wedding — EP 11/12  [airingAt=1797604200] https://anilist.co/anime/205909
```

Pass a second argument to change the window, e.g. `npm run upcoming -- <username> 72`.

Run the tests and the type check:

```bash
npm test
npm run typecheck
```

## Run the whole flow locally

This runs the real Worker with a local D1 database. With `DRY_RUN=true` it prints the message
instead of sending it, so you do not need a LINE account yet.

```bash
cp .dev.vars.example .dev.vars      # contains DRY_RUN=true and a local NOTIFY_SECRET
npm run db:migrate:local
npm run dev                          # Worker on http://localhost:8787
```

In another terminal, run the check twice against the local Worker (PowerShell: set the variables
with `$env:NAME = "value"` instead of `export`):

```bash
export ANILIST_USERNAME=<anilist-username> WORKER_URL=http://localhost:8787 NOTIFY_SECRET=local-dev-secret LOOKBACK_HOURS=168
npm run check
npm run check
```

The first run answers `"mode":"dry-run"` with the message, and the Worker logs
`DRY RUN, would push to LINE:`. The second answers `"mode":"none"`, because the episodes are
already recorded in D1. Use the same `LOOKBACK_HOURS` on both sides (the Worker reads its own from
`.dev.vars`) to see a week of episodes. To start over, delete `.wrangler/state` and migrate again.

## Set up LINE

1. Create a LINE Official Account at <https://manager.line.biz/> (the free plan is enough).
2. In LINE Official Account Manager, open **Settings → Messaging API** and enable the
   Messaging API. This creates a channel you can open in the
   [LINE Developers Console](https://developers.line.biz/console/).
3. In the Developers Console, open the channel:
   - **Messaging API** tab → **Channel access token (long-lived)** → *Issue*. This is
     `LINE_CHANNEL_ACCESS_TOKEN`.
   - **Basic settings** tab → **Your user ID** (starts with `U`). This is `LINE_USER_ID`.
     It is your own ID for this channel, so no webhook is needed.
4. Add the bot as a friend by scanning the QR code on the **Messaging API** tab. LINE only
   delivers push messages to users who have added the bot.

Push messages count toward your Official Account's monthly free message quota. The bot sends at
most one message per run, and only when a new episode has aired.

## Deploy

You need a free Cloudflare account and your fork of this repository on GitHub.

### 1. Worker and database

```bash
npx wrangler login
npx wrangler d1 create anime-notify
```

Copy the `database_id` it prints into `wrangler.jsonc`, then create the table and deploy:

```bash
npm run db:migrate:remote
npm run deploy
```

Note the Worker URL it prints, e.g. `https://anime-notify.<your-subdomain>.workers.dev`.

### 2. Secrets

Run each command and type the value when asked. Do not put a secret on the command line: it
would be saved in your shell history.

```bash
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put LINE_USER_ID
npx wrangler secret put NOTIFY_SECRET        # any long random string, e.g. from `openssl rand -hex 32`
```

### 3. GitHub Actions

GitHub runs scheduled workflows only from the default branch, and a fork starts with Actions
turned off: open the **Actions** tab of your fork and enable workflows first.

In your repository on GitHub, open **Settings → Secrets and variables → Actions**:

- **Secrets:** `NOTIFY_SECRET`, the same value you gave the Worker.
- **Variables:** `ANILIST_USERNAME` (your public AniList user) and `WORKER_URL` (the URL from
  step 1). Optional: `LOOKBACK_HOURS`.

Or with the GitHub CLI (it asks for the secret value):

```bash
gh secret set NOTIFY_SECRET
gh variable set ANILIST_USERNAME --body "<anilist-username>"
gh variable set WORKER_URL --body "https://anime-notify.<your-subdomain>.workers.dev"
```

Start a run by hand to check everything, then let the schedule take over:

```bash
gh workflow run notify.yml
gh run watch
```

A successful run ends with `Worker responded 200: {...}`. Use `npx wrangler tail` to see the
Worker's side.

## Configuration

| Name | Where | Default | Meaning |
|------|-------|---------|---------|
| `ANILIST_USERNAME` | GitHub variable | — | AniList user whose `Watching` and `Rewatching` lists are followed. The list must be public. |
| `WORKER_URL` | GitHub variable | — | Base URL of the deployed Worker. |
| `NOTIFY_SECRET` | GitHub secret **and** Worker secret | — | Shared secret for `POST /notify`. Without it the Worker refuses every request. |
| `LOOKBACK_HOURS` | GitHub variable and Worker var | `6` | Episodes that aired longer ago than this are never sent. Stops a flood of old episodes on the first deploy or after downtime. More than 0, at most 720. The Worker enforces its own value. |
| `DRY_RUN` | Worker var | `false` | `true` logs the message instead of pushing it. Episodes logged in dry-run count as sent. |
| `LINE_CHANNEL_ACCESS_TOKEN` | Worker secret | — | Messaging API channel access token. Required unless `DRY_RUN=true`. |
| `LINE_USER_ID` | Worker secret | — | Who receives the push. Required unless `DRY_RUN=true`. |

The Worker checks its configuration on every request. If anything is missing or invalid (for
example `LOOKBACK_HOURS=6h` or a missing LINE secret), it answers with an error before it touches
D1, so no episode is marked as sent by mistake, and the workflow run fails visibly.

## Design notes and limits

- **Why D1, not KV:** preventing duplicates needs an atomic "insert if absent". KV is eventually
  consistent and has no such operation; D1 (SQLite) does.
- **The Worker does not trust the caller:** `/notify` needs the shared secret (compared in
  constant time), the body is validated, links must point to `anilist.co`, and only episodes
  inside the Worker's own time window are accepted.
- **Failure handling:** a push that fails (or takes longer than 10 seconds) releases its claims,
  so the next run sends those episodes again. That means a push LINE accepted but the Worker saw
  as failed can arrive twice. The opposite gap also exists: if the Worker is killed after claiming
  but before pushing, those episodes stay claimed and are not sent. Fixing that would need a
  "pending" state with a sweeper; for a personal notifier it is an accepted trade-off.
- **Long batches:** a LINE text message holds 5000 characters. If more episodes aired than fit,
  the ones that do not fit are released and sent by the next run.
- **Latency:** GitHub runs scheduled workflows on a best-effort basis; runs often start several
  minutes late. Expect a notification roughly 15 to 30 minutes after an episode airs.
- **Scheduled workflows pause on inactive repositories:** GitHub disables them in a public
  repository after 60 days without activity. Re-enable the workflow in the Actions tab if that
  happens.
- **AniList data:** times come from AniList's `airingSchedule`, which tracks the original
  Japanese TV broadcast. Streaming sites may publish at a different time.
- Single user only. Following shows is done on AniList itself, not in the LINE chat.

## License

[MIT](LICENSE)
