import type { Episode } from './anilist';

export const TIMEZONE = 'Asia/Bangkok';

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIMEZONE, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** e.g. "Tue 15 Dec 2026, 23:30" in Asia/Bangkok (UTC+7). */
export function formatThaiTime(unixSeconds: number): string {
  const p = Object.fromEntries(fmt.formatToParts(new Date(unixSeconds * 1000)).map(x => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
}

export function episodeLabel(e: Episode): string {
  return e.totalEpisodes ? `EP ${e.episode}/${e.totalEpisodes}` : `EP ${e.episode}`;
}

/** LINE text messages are limited to 5000 characters. */
export const LINE_TEXT_LIMIT = 5000;

const header = (n: number) => (n === 1 ? '📺 New episode is out!' : `📺 ${n} new episodes are out!`);
const block = (e: Episode) => `• ${e.title} — ${episodeLabel(e)}\n  Aired ${formatThaiTime(e.airingAt)} (ICT)\n  ${e.siteUrl}`;

/**
 * The text pushed to LINE for newly aired episodes. Whole episodes are kept, never cut in the
 * middle: `included` says how many of `episodes` (from the start) fit within the LINE limit.
 */
export function buildNotification(episodes: Episode[]): { text: string; included: number } {
  const blocks = episodes.map(block);
  for (let n = blocks.length; n > 0; n--) {
    const text = [header(n), ...blocks.slice(0, n)].join('\n\n');
    if (text.length <= LINE_TEXT_LIMIT) return { text, included: n };
  }
  // A single block longer than the limit (absurd title): send a shortened version of it.
  const text = [header(1), blocks[0] ?? ''].join('\n\n');
  return { text: [...text].slice(0, LINE_TEXT_LIMIT - 1).join('') + '…', included: Math.min(1, episodes.length) };
}
