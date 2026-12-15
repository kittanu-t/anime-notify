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

/** The text pushed to LINE for newly aired episodes. */
export function buildNotification(episodes: Episode[]): string {
  const head = episodes.length === 1 ? '📺 New episode is out!' : `📺 ${episodes.length} new episodes are out!`;
  const blocks = episodes.map(e => `• ${e.title} — ${episodeLabel(e)}\n  Aired ${formatThaiTime(e.airingAt)} (ICT)\n  ${e.siteUrl}`);
  let text = [head, ...blocks].join('\n\n');
  if (text.length > LINE_TEXT_LIMIT) text = text.slice(0, LINE_TEXT_LIMIT - 1) + '…';
  return text;
}
