import type { Episode } from './anilist';

export const MAX_EPISODES_PER_REQUEST = 500;

const isInt = (v: unknown, min = 0): v is number => Number.isSafeInteger(v) && (v as number) >= min;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** Validates the JSON body of `POST /notify`: `{ "episodes": Episode[] }`. */
export function parseNotifyBody(body: unknown): { episodes: Episode[] } | { error: string } {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { episodes?: unknown }).episodes)) {
    return { error: 'body must be {"episodes": [...]}' };
  }
  const raw = (body as { episodes: unknown[] }).episodes;
  if (raw.length > MAX_EPISODES_PER_REQUEST) return { error: `at most ${MAX_EPISODES_PER_REQUEST} episodes per request` };
  const episodes: Episode[] = [];
  for (const [i, e] of raw.entries()) {
    const x = (e ?? {}) as Record<string, unknown>;
    const ok = typeof e === 'object'
      && isInt(x.scheduleId) && isInt(x.mediaId, 1) && isInt(x.episode) && isInt(x.airingAt)
      && isText(x.title, 300)
      && (x.totalEpisodes === null || isInt(x.totalEpisodes, 1))
      && isText(x.siteUrl, 200) && x.siteUrl.startsWith('https://anilist.co/');
    if (!ok) return { error: `episodes[${i}] is not a valid episode` };
    episodes.push({
      scheduleId: x.scheduleId as number, mediaId: x.mediaId as number, episode: x.episode as number,
      airingAt: x.airingAt as number, title: x.title as string,
      totalEpisodes: x.totalEpisodes as number | null, siteUrl: x.siteUrl as string,
    });
  }
  return { episodes };
}
