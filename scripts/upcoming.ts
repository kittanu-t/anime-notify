// Usage: npm run upcoming -- <anilist-username> [hours=24]
// Lists episodes from the user's Watching list that air in the next N hours, in Asia/Bangkok time.
import { fetchAiring, fetchWatchingIds } from '../src/anilist';
import { episodeLabel, formatThaiTime } from '../src/format';

const [userName, hoursArg] = process.argv.slice(2);
if (!userName) {
  console.error('Usage: npm run upcoming -- <anilist-username> [hours=24]');
  process.exit(1);
}
const hours = Number(hoursArg ?? 24);
const now = Math.floor(Date.now() / 1000);

let ids: number[];
let episodes: Awaited<ReturnType<typeof fetchAiring>>;
try {
  ids = await fetchWatchingIds(userName);
  episodes = await fetchAiring(ids, now, now + hours * 3600);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
console.log(`AniList user "${userName}": ${ids.length} title(s) on Watching list`);
console.log(`Episodes airing in the next ${hours}h (times in Asia/Bangkok):`);
if (episodes.length === 0) console.log('  (none)');
for (const e of episodes) {
  console.log(`  ${formatThaiTime(e.airingAt)}  ${e.title} — ${episodeLabel(e)}  [airingAt=${e.airingAt}] ${e.siteUrl}`);
}
