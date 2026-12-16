import type { Episode } from './anilist';
import { buildNotification } from './format';
import { pushText } from './line';
import { claimEpisodes, pruneOld, releaseEpisodes } from './store';

export interface Env {
  DB: D1Database;
  /** Shared secret the GitHub Actions job sends as `Authorization: Bearer <secret>`. */
  NOTIFY_SECRET?: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  LINE_USER_ID?: string;
  /** "true" logs the message instead of pushing it to LINE. */
  DRY_RUN?: string;
  /** Episodes that aired longer ago than this are never notified. Default 6. */
  LOOKBACK_HOURS?: string;
}

export interface RunResult {
  /** Episodes received that aired inside the lookback window. */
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

export function parseLookbackHours(value: string | undefined): number {
  const hours = Number(value?.trim() || '6');
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_LOOKBACK_HOURS) {
    throw new ConfigError(`LOOKBACK_HOURS must be a number of hours between 0 and ${MAX_LOOKBACK_HOURS}, got "${value}"`);
  }
  return hours;
}

/** Validates configuration before anything is claimed, so a bad config never consumes episodes. */
export function readConfig(env: Env) {
  const lookbackSeconds = Math.round(parseLookbackHours(env.LOOKBACK_HOURS) * 3600);
  const dryRun = env.DRY_RUN?.trim().toLowerCase() === 'true';
  if (!dryRun && (!env.LINE_CHANNEL_ACCESS_TOKEN || !env.LINE_USER_ID)) {
    // Fail loudly instead of silently marking episodes as sent without sending them.
    throw new ConfigError('LINE_CHANNEL_ACCESS_TOKEN and LINE_USER_ID must be set, or set DRY_RUN=true');
  }
  return { lookbackSeconds, dryRun };
}

/**
 * Claims the episodes that aired inside the lookback window and have not been notified yet,
 * then pushes them as one LINE message. On a failed push the claims are released.
 */
export async function notifyAired(env: Env, episodes: Episode[], deps: Deps = {}): Promise<RunResult> {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const fetcher = deps.fetcher ?? fetch;
  const log = deps.log ?? console.log;
  const { lookbackSeconds, dryRun } = readConfig(env);

  // The caller is trusted only to report what aired; the time window is enforced here.
  const aired = episodes
    .filter(e => e.airingAt > now - lookbackSeconds && e.airingAt <= now)
    .sort((a, b) => a.airingAt - b.airingAt || a.mediaId - b.mediaId);
  const claimed = await claimEpisodes(env.DB, aired, now);
  await pruneOld(env.DB, now - MAX_LOOKBACK_HOURS * 3600);

  if (claimed.length === 0) {
    log(`[anime-notify] nothing new (received=${episodes.length}, aired in window=${aired.length})`);
    return { aired: aired.length, notified: 0, mode: 'none', message: null };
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
    return { aired: aired.length, notified: sent.length, mode: 'dry-run', message };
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
  return { aired: aired.length, notified: sent.length, mode: 'push', message };
}
