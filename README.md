# anime-notify

Get a LINE message when a new episode of an anime you are watching comes out.

anime-notify reads the **Watching** list of your [AniList](https://anilist.co) account, checks
AniList's airing schedule every 15 minutes, and pushes one LINE message for every batch of
newly aired episodes. It runs on a [Cloudflare Workers](https://developers.cloudflare.com/workers/)
cron trigger and stores what it has already sent in [D1](https://developers.cloudflare.com/d1/),
so the same episode is never announced twice. Everything fits in the free tiers of AniList,
Cloudflare and LINE.

```
📺 2 new episodes are out!

• Reincarnated as a Sword Season 2 — EP 12/12
  Aired Wed 16 Dec 2026, 22:30 (ICT)
  https://anilist.co/anime/159042

• The World's Strongest Witch — EP 11
  Aired Wed 16 Dec 2026, 20:00 (ICT)
  https://anilist.co/anime/211778
```

## How it works

```mermaid
flowchart LR
  cron["Cron trigger<br/>every 15 min"] --> worker["Worker<br/>runNotify()"]
  worker -- "1. MediaListCollection<br/>(Watching list)" --> anilist[(AniList<br/>GraphQL API)]
  worker -- "2. airingSchedules<br/>aired in last 6 h" --> anilist
  worker -- "3. claim new episodes<br/>INSERT … ON CONFLICT DO NOTHING" --> d1[(D1<br/>notified_episodes)]
  worker -- "4. push one message" --> line[LINE Messaging API]
```

1. Fetch the media ids on the user's `CURRENT` and `REPEATING` lists.
2. Fetch the airing schedules of those shows that aired between `now − LOOKBACK_HOURS` and `now`.
3. **Claim** each episode in D1. The primary key `(media_id, episode)` plus
   `ON CONFLICT DO NOTHING RETURNING` means only one run can claim an episode, even if two runs overlap.
4. Push the claimed episodes as one LINE text message. If the push fails, the claims are
   deleted so the next run tries again. If nothing new was claimed, LINE is not called at all.

| File | Purpose |
|------|---------|
| [`src/index.ts`](src/index.ts) | Worker entry: `scheduled` (cron) and a tiny `fetch` health route |
| [`src/notify.ts`](src/notify.ts) | The run: fetch → claim → push / release |
| [`src/anilist.ts`](src/anilist.ts) | AniList GraphQL queries (no auth, no SDK) |
| [`src/store.ts`](src/store.ts) | D1 claim / release / prune |
| [`src/line.ts`](src/line.ts) | LINE push API call with an `X-Line-Retry-Key` |
| [`src/format.ts`](src/format.ts) | Message text and Asia/Bangkok time formatting |
| [`scripts/upcoming.ts`](scripts/upcoming.ts) | CLI: episodes airing in the next 24 h |
| [`migrations/`](migrations) | D1 schema |
| [`tests/`](tests) | Vitest tests against a real local D1 (via `wrangler`'s `getPlatformProxy`) |

## Quick start (no accounts needed)

Requirements: Node.js 20 or newer.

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
AniList user "<anilist-username>": 21 title(s) on Watching list
Episodes airing in the next 24h (times in Asia/Bangkok):
  Wed 16 Dec 2026, 19:30  The Detective Is Already Dead Season 2 — EP 11/13  [airingAt=1797424200] https://anilist.co/anime/152677
  Wed 16 Dec 2026, 22:30  Reincarnated as a Sword Season 2 — EP 12/12  [airingAt=1797435000] https://anilist.co/anime/159042
```

Pass a second argument to change the window, e.g. `npm run upcoming -- <username> 72`.

Run the tests and the type check:

```bash
npm test
npm run typecheck
```

## Run the cron job locally

This runs the real Worker with a local D1 database. With `DRY_RUN=true` it prints the
message instead of sending it, so you do not need a LINE account yet.

```bash
cp .dev.vars.example .dev.vars      # then set ANILIST_USERNAME in .dev.vars
npm run db:migrate:local
npm run dev                          # wrangler dev --test-scheduled, on http://localhost:8787
```

In another terminal, trigger the cron handler twice:

```bash
curl "http://localhost:8787/__scheduled?cron=*/15+*+*+*+*"
curl "http://localhost:8787/__scheduled?cron=*/15+*+*+*+*"
```

The first run logs `DRY RUN, would push to LINE:` followed by the message (if something aired
in the last 6 hours). The second run logs `nothing new`, because the episodes are already
recorded in D1. To see more episodes in a demo, add `LOOKBACK_HOURS=48` to `.dev.vars`.
To start over, delete the `.wrangler/state` folder and run the migration again.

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

Push messages count toward your Official Account's monthly free message quota. The bot
sends at most one message per 15-minute run, and only when a new episode has aired.

## Deploy to Cloudflare

You need a free Cloudflare account.

```bash
npx wrangler login
npx wrangler d1 create anime-notify
```

Copy the `database_id` it prints into `wrangler.jsonc`, and set your AniList username there:

```jsonc
"database_id": "<id from the command above>",
...
"vars": { "ANILIST_USERNAME": "<your-anilist-username>", "LOOKBACK_HOURS": "6", "DRY_RUN": "false" }
```

Then create the table, add the LINE secrets and deploy:

```bash
npm run db:migrate:remote
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put LINE_USER_ID
npm run deploy
```

Watch it run (the cron fires at :00, :15, :30 and :45):

```bash
npx wrangler tail
```

## Configuration

| Name | Kind | Default | Meaning |
|------|------|---------|---------|
| `ANILIST_USERNAME` | var | — | AniList user whose `Watching` and `Rewatching` lists are followed. The list must be public. |
| `LOOKBACK_HOURS` | var | `6` | Episodes that aired longer ago than this are never sent. Stops a flood of old episodes on the first deploy or after downtime. Must be more than 0 and at most 720. |
| `DRY_RUN` | var | `false` | `true` logs the message instead of pushing it. Episodes logged in dry-run count as sent. |
| `LINE_CHANNEL_ACCESS_TOKEN` | secret | — | Messaging API channel access token. Required unless `DRY_RUN=true`. |
| `LINE_USER_ID` | secret | — | Who receives the push. Required unless `DRY_RUN=true`. |

The configuration is checked at the start of every run. If anything is missing or invalid
(for example the placeholder username, `LOOKBACK_HOURS=6h`, or a missing LINE secret), the run
fails with a clear error before it touches D1, so no episode is marked as sent by mistake.

## Design notes and limits

- **Why D1, not KV:** preventing duplicates needs an atomic "insert if absent". KV is eventually
  consistent and has no such operation; D1 (SQLite) does.
- **Failure handling:** a push that fails (or takes longer than 10 seconds) releases its claims,
  so the next run sends those episodes again. That means a push LINE accepted but the Worker saw
  as failed can arrive twice. The opposite gap also exists: if the Worker is killed after claiming
  but before pushing, those episodes stay claimed and are not sent. Fixing that would need a
  "pending" state with a sweeper; for a personal notifier it is an accepted trade-off.
- **Long batches:** a LINE text message holds 5000 characters. If more episodes aired than fit,
  the ones that do not fit are released and sent by the next run.
- **Latency:** up to about 15 minutes after an episode airs, because of the cron interval.
- **AniList data:** times come from AniList's `airingSchedule`, which tracks the original
  Japanese TV broadcast. Streaming sites may publish at a different time.
- AniList's public API is rate-limited (about 30 requests per minute right now); one run makes
  two requests.
- Single user only. Following shows is done on AniList itself, not in the LINE chat.

## License

[MIT](LICENSE)
