// Runs in GitHub Actions, because AniList blocks requests from Cloudflare Workers.
// Fetches the episodes on the user's Watching list that aired in the lookback window
// and posts them to the Worker, which de-duplicates them in D1 and pushes to LINE.
//
// Env: ANILIST_USERNAME, WORKER_URL, NOTIFY_SECRET, optional LOOKBACK_HOURS (default 6).
import { fetchAiring, fetchWatchingIds } from '../src/anilist';
import { parseLookbackHours } from '../src/notify';

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`Missing environment variable ${name}`);
    process.exit(1);
  }
  return v;
}

const userName = required('ANILIST_USERNAME');
const workerUrl = required('WORKER_URL').replace(/\/+$/, '');
const secret = required('NOTIFY_SECRET');

try {
  const lookback = Math.round(parseLookbackHours(process.env.LOOKBACK_HOURS) * 3600);
  const now = Math.floor(Date.now() / 1000);
  const ids = await fetchWatchingIds(userName);
  // airingAt_lesser is exclusive, so now + 1 includes episodes airing exactly now.
  const episodes = await fetchAiring(ids, now - lookback, now + 1);
  console.log(`AniList "${userName}": ${ids.length} title(s) on Watching list, ${episodes.length} aired in the last ${lookback / 3600}h`);

  const res = await fetch(`${workerUrl}/notify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ episodes }),
    signal: AbortSignal.timeout(30_000),
  });
  console.log(`Worker responded ${res.status}: ${await res.text()}`);
  if (!res.ok) process.exit(1);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
