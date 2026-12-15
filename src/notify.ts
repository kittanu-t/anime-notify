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

export class ConfigError extends Error {}

/** Rows are pruned after this many hours, so the lookback must stay below it. */
export const MAX_LOOKBACK_HOURS = 720;
const PLACEHOLDER_USERNAME = 'your-anilist-username';

/** Validates configuration before anything is claimed, so a bad config never consumes episodes. */
export function readConfig(env: Env) {
  const userName = env.ANILIST_USERNAME?.trim();
  if (!userName || userName === PLACEHOLDER_USERNAME) {
    throw new ConfigError('ANILIST_USERNAME is not set (edit "vars" in wrangler.jsonc or .dev.vars)');
  }
  const raw = env.LOOKBACK_HOURS?.trim() || '6';
  const lookbackHours = Number(raw);
  if (!Number.isFinite(lookbackHours) || lookbackHours <= 0 || lookbackHours > MAX_LOOKBACK_HOURS) {
    throw new ConfigError(`LOOKBACK_HOURS must be a number of hours between 0 and ${MAX_LOOKBACK_HOURS}, got "${env.LOOKBACK_HOURS}"`);
  }
  const dryRun = env.DRY_RUN?.trim().toLowerCase() === 'true';
  if (!dryRun && (!env.LINE_CHANNEL_ACCESS_TOKEN || !env.LINE_USER_ID)) {
    // Fail loudly instead of silently marking episodes as sent without sending them.
    throw new ConfigError('LINE_CHANNEL_ACCESS_TOKEN and LINE_USER_ID must be set, or set DRY_RUN=true');
  }
  return { userName, lookbackSeconds: Math.round(lookbackHours * 3600), dryRun };
}

export async function runNotify(env: Env, deps: Deps = {}): Promise<RunResult> {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const fetcher = deps.fetcher ?? fetch;
  const log = deps.log ?? console.log;
  const { userName, lookbackSeconds: lookback, dryRun } = readConfig(env);

  const ids = await fetchWatchingIds(userName, fetcher);
  // airingAt_lesser is exclusive, so now + 1 includes episodes airing exactly now.
  const aired = await fetchAiring(ids, now - lookback, now + 1, fetcher, log);
  const claimed = await claimEpisodes(env.DB, aired, now);
  await pruneOld(env.DB, now - MAX_LOOKBACK_HOURS * 3600);

  const base = { watching: ids.length, aired: aired.length };
  if (claimed.length === 0) {
    log(`[anime-notify] nothing new (watching=${ids.length}, aired in window=${aired.length})`);
    return { ...base, notified: 0, mode: 'none', message: null };
  }

  // Episodes that do not fit in one LINE message are released and sent by the next run.
  const { text: message, included } = buildNotification(claimed);
  const sent = claimed.slice(0, included);
  const overflow = claimed.slice(included);
  if (overflow.length) {
    await releaseEpisodes(env.DB, overflow);
    log(`[anime-notify] ${overflow.length} episode(s) did not fit in one message; they will be sent next run`);
  }

  if (dryRun) {
    log(`[anime-notify] DRY RUN, would push to LINE:\n${message}`);
    return { ...base, notified: sent.length, mode: 'dry-run', message };
  }

  try {
    await pushText(env.LINE_CHANNEL_ACCESS_TOKEN!, env.LINE_USER_ID!, message, (deps.retryKey ?? (() => crypto.randomUUID()))(), fetcher);
  } catch (err) {
    try {
      await releaseEpisodes(env.DB, sent);
    } catch (releaseErr) {
      log(`[anime-notify] could not release claims after a failed push: ${String(releaseErr)}`);
    }
    throw err;
  }
  log(`[anime-notify] pushed ${sent.length} episode(s) to LINE`);
  return { ...base, notified: sent.length, mode: 'push', message };
}
