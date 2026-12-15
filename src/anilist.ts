// Minimal AniList GraphQL client (public API, no auth): https://docs.anilist.co
export const ANILIST_URL = 'https://graphql.anilist.co';

export interface Episode {
  /** AniList airingSchedule id */
  scheduleId: number;
  mediaId: number;
  episode: number;
  /** Unix seconds (UTC) */
  airingAt: number;
  title: string;
  /** Total episodes, if known */
  totalEpisodes: number | null;
  siteUrl: string;
}

type Fetch = typeof fetch;

export class AniListError extends Error {}

async function gql<T>(query: string, variables: Record<string, unknown>, fetcher: Fetch): Promise<T> {
  const res = await fetcher(ANILIST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null;
  if (!res.ok || !body || body.errors?.length || !body.data) {
    const msg = body?.errors?.map(e => e.message).join('; ') ?? `HTTP ${res.status}`;
    throw new AniListError(`AniList request failed: ${msg}`);
  }
  return body.data;
}

const WATCHING_QUERY = `
query ($userName: String) {
  MediaListCollection(userName: $userName, type: ANIME, status_in: [CURRENT, REPEATING]) {
    lists { entries { mediaId } }
  }
}`;

/** Media ids on the user's "Watching" and "Rewatching" lists. The list must be public. */
export async function fetchWatchingIds(userName: string, fetcher: Fetch = fetch): Promise<number[]> {
  const data = await gql<{ MediaListCollection: { lists: { entries: { mediaId: number }[] }[] } | null }>(
    WATCHING_QUERY, { userName }, fetcher);
  const ids = new Set<number>();
  for (const list of data.MediaListCollection?.lists ?? []) for (const e of list.entries) ids.add(e.mediaId);
  return [...ids];
}

const SCHEDULE_QUERY = `
query ($ids: [Int], $from: Int, $to: Int, $page: Int) {
  Page(page: $page, perPage: 50) {
    pageInfo { hasNextPage }
    airingSchedules(mediaId_in: $ids, airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
      id airingAt episode mediaId
      media { episodes siteUrl title { romaji english } }
    }
  }
}`;

interface ScheduleRow {
  id: number; airingAt: number; episode: number; mediaId: number;
  media: { episodes: number | null; siteUrl: string; title: { romaji: string | null; english: string | null } };
}

/**
 * Episodes of the given media with `from < airingAt < to` (unix seconds; AniList's
 * greater/lesser filters are exclusive), sorted by air time.
 */
export const MAX_PAGES = 10;

export async function fetchAiring(mediaIds: number[], from: number, to: number, fetcher: Fetch = fetch,
  log: (msg: string) => void = console.warn): Promise<Episode[]> {
  if (mediaIds.length === 0) return [];
  const out: Episode[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await gql<{ Page: { pageInfo: { hasNextPage: boolean }; airingSchedules: ScheduleRow[] } }>(
      SCHEDULE_QUERY, { ids: mediaIds, from, to, page }, fetcher);
    for (const r of data.Page.airingSchedules) {
      out.push({
        scheduleId: r.id, mediaId: r.mediaId, episode: r.episode, airingAt: r.airingAt,
        title: r.media.title.english ?? r.media.title.romaji ?? `Media ${r.mediaId}`,
        totalEpisodes: r.media.episodes, siteUrl: r.media.siteUrl,
      });
    }
    if (!data.Page.pageInfo.hasNextPage) break;
    if (page === MAX_PAGES) log(`[anime-notify] airing schedule truncated at ${MAX_PAGES * 50} rows`);
  }
  return out.sort((a, b) => a.airingAt - b.airingAt || a.mediaId - b.mediaId);
}
