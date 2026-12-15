import { fetchAiring, fetchWatchingIds } from './anilist';
import { buildNotification } from './format';
import { pushText } from './line';
import { claimEpisodes, pruneOld, releaseEpisodes } from './store';

export interface Env {
  DB: D1Database;
  ANILIST_USERNAME: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  LINE_USER_ID?: string;
  /** "true" logs the message instead of pushing it to LINE. */
  DRY_RUN?: string;
  /** Episodes that aired longer ago than this are never notified. Default 6. */
  LOOKBACK_HOURS?: string;
}

export interface RunResult {
  watching: number;
  aired: number;
  /** Episodes notified by this run (sent, or logged in dry-run). */
  notified: number;
  mode: 'push' | 'dry-run' | 'none';
  message: string | null;
}

export interface Deps {
  now?: number;
  fetcher?: typeof fetch;
  log?: (msg: string) => void;
  retryKey?: () => string;
}

export async function runNotify(env: Env, deps: Deps = {}): Promise<RunResult> {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const fetcher = deps.fetcher ?? fetch;
  const log = deps.log ?? console.log;
  const lookback = Number(env.LOOKBACK_HOURS ?? 6) * 3600;
  if (!env.ANILIST_USERNAME) throw new Error('ANILIST_USERNAME is not set');

  const ids = await fetchWatchingIds(env.ANILIST_USERNAME, fetcher);
  // airingAt_lesser is exclusive, so now + 1 includes episodes airing exactly now.
  const aired = await fetchAiring(ids, now - lookback, now + 1, fetcher);
  const claimed = await claimEpisodes(env.DB, aired, now);
  await pruneOld(env.DB, now - 30 * 86400);

  const base = { watching: ids.length, aired: aired.length };
  if (claimed.length === 0) {
    log(`[anime-notify] nothing new (watching=${ids.length}, aired in window=${aired.length})`);
    return { ...base, notified: 0, mode: 'none', message: null };
  }

  const message = buildNotification(claimed);
  const dryRun = env.DRY_RUN === 'true' || !env.LINE_CHANNEL_ACCESS_TOKEN || !env.LINE_USER_ID;
  if (dryRun) {
    log(`[anime-notify] DRY RUN, would push to LINE:\n${message}`);
    return { ...base, notified: claimed.length, mode: 'dry-run', message };
  }

  try {
    await pushText(env.LINE_CHANNEL_ACCESS_TOKEN!, env.LINE_USER_ID!, message, (deps.retryKey ?? (() => crypto.randomUUID()))(), fetcher);
  } catch (err) {
    await releaseEpisodes(env.DB, claimed);
    throw err;
  }
  log(`[anime-notify] pushed ${claimed.length} episode(s) to LINE`);
  return { ...base, notified: claimed.length, mode: 'push', message };
}
