import type { Episode } from './anilist';

/**
 * Atomically claims episodes that have not been notified yet.
 * Returns only the episodes this call inserted; rows that already exist
 * (sent earlier, or claimed by a concurrent run) are skipped.
 */
export async function claimEpisodes(db: D1Database, episodes: Episode[], now: number): Promise<Episode[]> {
  if (episodes.length === 0) return [];
  const results = await db.batch<{ media_id: number; episode: number }>(episodes.map(e =>
    db.prepare(`INSERT INTO notified_episodes (media_id, episode, airing_at, notified_at) VALUES (?, ?, ?, ?)
                ON CONFLICT (media_id, episode) DO NOTHING RETURNING media_id, episode`)
      .bind(e.mediaId, e.episode, e.airingAt, now)));
  return episodes.filter((_, i) => (results[i]?.results.length ?? 0) > 0);
}

/** Gives claimed episodes back so the next run retries them (used when the LINE push fails). */
export async function releaseEpisodes(db: D1Database, episodes: Episode[]): Promise<void> {
  if (episodes.length === 0) return;
  await db.batch(episodes.map(e =>
    db.prepare('DELETE FROM notified_episodes WHERE media_id = ? AND episode = ?').bind(e.mediaId, e.episode)));
}

/** Drops rows far outside the lookback window so the table stays small. */
export async function pruneOld(db: D1Database, olderThan: number): Promise<void> {
  await db.prepare('DELETE FROM notified_episodes WHERE airing_at < ?').bind(olderThan).run();
}
