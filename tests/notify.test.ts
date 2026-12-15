import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runNotify, type Env } from '../src/notify';
import { ANILIST_URL } from '../src/anilist';
import { LINE_PUSH_URL } from '../src/line';
import { testDatabase } from './db';

const NOW = 1797424200 + 600; // 10 minutes after episode A aired

interface Sched { id: number; mediaId: number; episode: number; airingAt: number; title: string }
const EP_A: Sched = { id: 1, mediaId: 152677, episode: 11, airingAt: 1797424200, title: 'Show A' };
const EP_B: Sched = { id: 2, mediaId: 176314, episode: 11, airingAt: 1797424200 - 3600, title: 'Show B' };

/** Fake AniList + LINE. AniList honours the exclusive time filters like the real API. */
function fakeApis(schedules: Sched[], lineStatus = 200) {
  const pushes: { headers: Headers; body: { to: string; messages: { type: string; text: string }[] } }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body));
    if (url === ANILIST_URL && body.query.includes('MediaListCollection')) {
      return Response.json({ data: { MediaListCollection: { lists: [{ entries: schedules.map(s => ({ mediaId: s.mediaId })) }] } } });
    }
    if (url === ANILIST_URL && body.query.includes('airingSchedules')) {
      const { ids, from, to } = body.variables;
      const rows = schedules.filter(s => ids.includes(s.mediaId) && s.airingAt > from && s.airingAt < to).map(s => ({
        id: s.id, airingAt: s.airingAt, episode: s.episode, mediaId: s.mediaId,
        media: { episodes: 12, siteUrl: `https://anilist.co/anime/${s.mediaId}`, title: { english: s.title, romaji: s.title } },
      }));
      return Response.json({ data: { Page: { pageInfo: { hasNextPage: false }, airingSchedules: rows } } });
    }
    if (url === LINE_PUSH_URL) {
      pushes.push({ headers: new Headers(init?.headers), body });
      return new Response(lineStatus === 200 ? '{}' : '{"message":"error"}', { status: lineStatus });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { fetcher, pushes };
}

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await testDatabase()));
afterAll(async () => dispose());
beforeEach(async () => { await db.prepare('DELETE FROM notified_episodes').run(); });

const env = (over: Partial<Env> = {}): Env => ({
  DB: db, ANILIST_USERNAME: 'tester', LINE_CHANNEL_ACCESS_TOKEN: 'test-token', LINE_USER_ID: 'U-test', ...over,
});
const quiet = () => {};

describe('runNotify', () => {
  it('pushes one LINE message for newly aired episodes', async () => {
    const api = fakeApis([EP_A, EP_B]);
    const r = await runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet });
    expect(r).toMatchObject({ mode: 'push', notified: 2 });
    expect(api.pushes).toHaveLength(1);
    expect(api.pushes[0]!.body.to).toBe('U-test');
    expect(api.pushes[0]!.headers.get('Authorization')).toBe('Bearer test-token');
    expect(api.pushes[0]!.body.messages[0]!.text).toContain('Show A — EP 11/12');
  });

  it('does not notify the same episode again on the next cron run (A4)', async () => {
    const api = fakeApis([EP_A]);
    const first = await runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet });
    const second = await runNotify(env(), { now: NOW + 900, fetcher: api.fetcher, log: quiet });
    expect(first.notified).toBe(1);
    expect(second).toMatchObject({ notified: 0, mode: 'none', message: null });
    expect(api.pushes).toHaveLength(1);
  });

  it('notifies only the episode that is new when an old one is still in the window', async () => {
    const later: Sched = { ...EP_A, id: 3, mediaId: 999, title: 'Show C', airingAt: NOW + 300 };
    const api = fakeApis([EP_A, later]);
    await runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet });
    const r = await runNotify(env(), { now: NOW + 900, fetcher: api.fetcher, log: quiet });
    expect(r.notified).toBe(1);
    expect(api.pushes).toHaveLength(2);
    expect(api.pushes[1]!.body.messages[0]!.text).toContain('Show C');
    expect(api.pushes[1]!.body.messages[0]!.text).not.toContain('Show A');
  });

  it('does not call LINE when nothing new aired (A7)', async () => {
    const future: Sched = { ...EP_A, airingAt: NOW + 3600 };
    const api = fakeApis([future]);
    const r = await runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet });
    expect(r.mode).toBe('none');
    expect(api.pushes).toHaveLength(0);
  });

  it('ignores episodes older than the lookback window', async () => {
    const old: Sched = { ...EP_A, airingAt: NOW - 7 * 3600 };
    const api = fakeApis([old]);
    const r = await runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet });
    expect(r.aired).toBe(0);
    expect(api.pushes).toHaveLength(0);
  });

  it('releases the claim when the LINE push fails, so the next run retries (A5)', async () => {
    const failing = fakeApis([EP_A], 500);
    await expect(runNotify(env(), { now: NOW, fetcher: failing.fetcher, log: quiet })).rejects.toThrow(/HTTP 500/);
    const rows = await db.prepare('SELECT COUNT(*) AS n FROM notified_episodes').first<{ n: number }>();
    expect(rows?.n).toBe(0);

    const ok = fakeApis([EP_A]);
    const retry = await runNotify(env(), { now: NOW + 900, fetcher: ok.fetcher, log: quiet });
    expect(retry).toMatchObject({ mode: 'push', notified: 1 });
  });

  it('two overlapping runs send the episode only once (A6)', async () => {
    const api = fakeApis([EP_A]);
    const results = await Promise.all([
      runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet }),
      runNotify(env(), { now: NOW, fetcher: api.fetcher, log: quiet }),
    ]);
    expect(results.map(r => r.notified).sort()).toEqual([0, 1]);
    expect(api.pushes).toHaveLength(1);
  });

  it('dry-run logs the message instead of pushing, and still records it', async () => {
    const api = fakeApis([EP_A]);
    const logs: string[] = [];
    const r = await runNotify(env({ DRY_RUN: 'true' }), { now: NOW, fetcher: api.fetcher, log: m => logs.push(m) });
    expect(r.mode).toBe('dry-run');
    expect(api.pushes).toHaveLength(0);
    expect(logs[0]).toContain('DRY RUN');
    expect(logs[0]).toContain(r.message!);
    const again = await runNotify(env({ DRY_RUN: 'true' }), { now: NOW + 900, fetcher: api.fetcher, log: quiet });
    expect(again.notified).toBe(0);
  });

  it('falls back to dry-run when LINE secrets are missing', async () => {
    const api = fakeApis([EP_A]);
    const r = await runNotify(env({ LINE_CHANNEL_ACCESS_TOKEN: undefined }), { now: NOW, fetcher: api.fetcher, log: quiet });
    expect(r.mode).toBe('dry-run');
    expect(api.pushes).toHaveLength(0);
  });
});
