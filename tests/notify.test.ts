import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Episode } from '../src/anilist';
import { handleRequest } from '../src/index';
import { LINE_PUSH_URL } from '../src/line';
import { ConfigError, notifyAired, type Env } from '../src/notify';
import { testDatabase } from './db';

const NOW = 1797424200 + 600; // 10 minutes after episode A aired

const ep = (over: Partial<Episode> = {}): Episode => ({
  scheduleId: 1, mediaId: 152677, episode: 11, airingAt: 1797424200, title: 'Show A',
  totalEpisodes: 12, siteUrl: 'https://anilist.co/anime/152677', ...over,
});
const EP_A = ep();
const EP_B = ep({ scheduleId: 2, mediaId: 176314, airingAt: 1797424200 - 3600, title: 'Show B', siteUrl: 'https://anilist.co/anime/176314' });

/** Fake LINE push API that records every request. */
function fakeLine(status = 200) {
  const pushes: { headers: Headers; body: { to: string; messages: { type: string; text: string }[] } }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== LINE_PUSH_URL) throw new Error(`unexpected fetch ${String(input)}`);
    pushes.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return new Response(status === 200 ? '{}' : '{"message":"error"}', { status });
  }) as typeof fetch;
  return { fetcher, pushes };
}

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await testDatabase()));
afterAll(async () => dispose());
beforeEach(async () => { await db.prepare('DELETE FROM notified_episodes').run(); });

const env = (over: Partial<Env> = {}): Env => ({
  DB: db, NOTIFY_SECRET: 'test-notify-secret', LINE_CHANNEL_ACCESS_TOKEN: 'test-token', LINE_USER_ID: 'U-test', ...over,
});
const quiet = () => {};
const rowCount = async () => (await db.prepare('SELECT COUNT(*) AS n FROM notified_episodes').first<{ n: number }>())?.n;

describe('notifyAired', () => {
  it('pushes one LINE message for newly aired episodes, oldest first', async () => {
    const line = fakeLine();
    const r = await notifyAired(env(), [EP_A, EP_B], { now: NOW, fetcher: line.fetcher, log: quiet });
    expect(r).toMatchObject({ mode: 'push', notified: 2 });
    expect(line.pushes).toHaveLength(1);
    expect(line.pushes[0]!.body.to).toBe('U-test');
    expect(line.pushes[0]!.headers.get('Authorization')).toBe('Bearer test-token');
    const text = line.pushes[0]!.body.messages[0]!.text;
    expect(text.indexOf('Show B')).toBeLessThan(text.indexOf('Show A'));
  });

  it('does not notify the same episode again on the next run (A4)', async () => {
    const line = fakeLine();
    const first = await notifyAired(env(), [EP_A], { now: NOW, fetcher: line.fetcher, log: quiet });
    const second = await notifyAired(env(), [EP_A], { now: NOW + 900, fetcher: line.fetcher, log: quiet });
    expect(first.notified).toBe(1);
    expect(second).toMatchObject({ notified: 0, mode: 'none', message: null });
    expect(line.pushes).toHaveLength(1);
  });

  it('notifies only the episode that is new when an old one is still in the window', async () => {
    const later = ep({ mediaId: 999, title: 'Show C', airingAt: NOW + 300 });
    const line = fakeLine();
    await notifyAired(env(), [EP_A], { now: NOW, fetcher: line.fetcher, log: quiet });
    const r = await notifyAired(env(), [EP_A, later], { now: NOW + 900, fetcher: line.fetcher, log: quiet });
    expect(r.notified).toBe(1);
    expect(line.pushes[1]!.body.messages[0]!.text).toContain('Show C');
    expect(line.pushes[1]!.body.messages[0]!.text).not.toContain('Show A');
  });

  it('does not call LINE when nothing new aired (A7)', async () => {
    const line = fakeLine();
    const r = await notifyAired(env(), [], { now: NOW, fetcher: line.fetcher, log: quiet });
    expect(r.mode).toBe('none');
    expect(line.pushes).toHaveLength(0);
  });

  it('enforces the time window itself: ignores future episodes and ones older than LOOKBACK_HOURS', async () => {
    const line = fakeLine();
    const future = ep({ mediaId: 2, airingAt: NOW + 60 });
    const old = ep({ mediaId: 3, airingAt: NOW - 7 * 3600 });
    const r = await notifyAired(env(), [future, old], { now: NOW, fetcher: line.fetcher, log: quiet });
    expect(r).toMatchObject({ aired: 0, mode: 'none' });
    expect(await rowCount()).toBe(0);
  });

  it('releases the claim when the LINE push fails, so the next run retries (A5)', async () => {
    await expect(notifyAired(env(), [EP_A], { now: NOW, fetcher: fakeLine(500).fetcher, log: quiet })).rejects.toThrow(/HTTP 500/);
    expect(await rowCount()).toBe(0);
    const retry = await notifyAired(env(), [EP_A], { now: NOW + 900, fetcher: fakeLine().fetcher, log: quiet });
    expect(retry).toMatchObject({ mode: 'push', notified: 1 });
  });

  it('two overlapping runs send the episode only once (A6)', async () => {
    const line = fakeLine();
    const results = await Promise.all([
      notifyAired(env(), [EP_A], { now: NOW, fetcher: line.fetcher, log: quiet }),
      notifyAired(env(), [EP_A], { now: NOW, fetcher: line.fetcher, log: quiet }),
    ]);
    expect(results.map(r => r.notified).sort()).toEqual([0, 1]);
    expect(line.pushes).toHaveLength(1);
  });

  it('dry-run logs the message instead of pushing, and still records it', async () => {
    const line = fakeLine();
    const logs: string[] = [];
    const r = await notifyAired(env({ DRY_RUN: 'TRUE', LINE_CHANNEL_ACCESS_TOKEN: undefined, LINE_USER_ID: undefined }), [EP_A],
      { now: NOW, fetcher: line.fetcher, log: m => logs.push(m) });
    expect(r.mode).toBe('dry-run');
    expect(line.pushes).toHaveLength(0);
    expect(logs[0]).toContain('DRY RUN');
    expect(logs[0]).toContain(r.message!);
    expect(await rowCount()).toBe(1);
  });

  it('fails before claiming anything when LINE secrets are missing and DRY_RUN is off', async () => {
    await expect(notifyAired(env({ LINE_CHANNEL_ACCESS_TOKEN: undefined }), [EP_A], { now: NOW, fetcher: fakeLine().fetcher, log: quiet }))
      .rejects.toThrow(ConfigError);
    expect(await rowCount()).toBe(0);
  });

  it.each(['6h', 'six', '0', '-1', '721'])('rejects LOOKBACK_HOURS=%s before claiming anything', async value => {
    await expect(notifyAired(env({ LOOKBACK_HOURS: value }), [EP_A], { now: NOW, fetcher: fakeLine().fetcher, log: quiet }))
      .rejects.toThrow(ConfigError);
    expect(await rowCount()).toBe(0);
  });

  it('sends episodes that do not fit in one message on the next run instead of dropping them', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ep({ mediaId: 1000 + i, airingAt: NOW - 60 - i, title: `T${i} ` + 'L'.repeat(80) }));
    const line = fakeLine();
    const first = await notifyAired(env(), many, { now: NOW, fetcher: line.fetcher, log: quiet });
    expect(first.notified).toBeGreaterThan(0);
    expect(first.notified).toBeLessThan(60);
    let total = first.notified;
    for (let i = 1; i < 5 && total < 60; i++) {
      total += (await notifyAired(env(), many, { now: NOW + 900 * i, fetcher: line.fetcher, log: quiet })).notified;
    }
    expect(total).toBe(60);
    expect(await rowCount()).toBe(60);
  });

  it('rethrows the LINE error even if releasing the claims also fails', async () => {
    const logs: string[] = [];
    // The 1st batch is the claim; the 2nd batch (release after the failed push) fails.
    let batches = 0;
    const brokenDb = new Proxy(db, { get(t, k) {
      if (k === 'batch') return async (stmts: D1PreparedStatement[]) => { if (++batches === 2) throw new Error('d1 down'); return t.batch(stmts); };
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? v.bind(t) : v;
    } }) as D1Database;
    await expect(notifyAired(env({ DB: brokenDb }), [EP_A], { now: NOW, fetcher: fakeLine(500).fetcher, log: m => logs.push(m) }))
      .rejects.toThrow(/LINE push failed: HTTP 500/);
    expect(batches).toBe(2);
    expect(logs.some(m => m.includes('could not release claims') && m.includes('d1 down'))).toBe(true);
  });
});

describe('POST /notify', () => {
  const post = (body: unknown, auth: string | null = 'Bearer test-notify-secret') => new Request('https://w.example/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  it('notifies and answers with the run result', async () => {
    const line = fakeLine();
    const res = await handleRequest(post({ episodes: [EP_A] }), env(), { now: NOW, fetcher: line.fetcher, log: quiet });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: 'push', notified: 1 });
    expect(line.pushes).toHaveLength(1);
  });

  it.each([null, 'Bearer wrong', 'test-notify-secret', 'Bearer '])('rejects Authorization=%s with 401 and touches nothing (A10)', async auth => {
    const line = fakeLine();
    const res = await handleRequest(post({ episodes: [EP_A] }, auth), env(), { now: NOW, fetcher: line.fetcher, log: quiet });
    expect(res.status).toBe(401);
    expect(await rowCount()).toBe(0);
    expect(line.pushes).toHaveLength(0);
  });

  it('refuses every request when the Worker has no NOTIFY_SECRET', async () => {
    const res = await handleRequest(post({ episodes: [EP_A] }), env({ NOTIFY_SECRET: undefined }), { now: NOW, log: quiet });
    expect(res.status).toBe(500);
    expect(await rowCount()).toBe(0);
  });

  it.each([
    ['not JSON', '{oops'],
    ['missing episodes', {}],
    ['wrong types', { episodes: [{ ...EP_A, airingAt: '1797424200' }] }],
    ['link outside AniList', { episodes: [{ ...EP_A, siteUrl: 'https://evil.example/' }] }],
    ['too many episodes', { episodes: Array.from({ length: 501 }, () => EP_A) }],
  ])('rejects a malformed body (%s) with 400 (A10)', async (_name, body) => {
    const res = await handleRequest(post(body), env(), { now: NOW, fetcher: fakeLine().fetcher, log: quiet });
    expect(res.status).toBe(400);
    expect(await rowCount()).toBe(0);
  });

  it('maps a LINE failure to 502 and a config error to 500', async () => {
    const lineDown = await handleRequest(post({ episodes: [EP_A] }), env(), { now: NOW, fetcher: fakeLine(500).fetcher, log: quiet });
    expect(lineDown.status).toBe(502);
    const badConfig = await handleRequest(post({ episodes: [EP_A] }), env({ LINE_USER_ID: undefined }), { now: NOW, log: quiet });
    expect(badConfig.status).toBe(500);
    expect(await rowCount()).toBe(0);
  });

  it('answers 405 for GET /notify and 404 elsewhere', async () => {
    expect((await handleRequest(new Request('https://w.example/notify'), env())).status).toBe(405);
    expect((await handleRequest(new Request('https://w.example/nope'), env())).status).toBe(404);
    expect((await handleRequest(new Request('https://w.example/'), env())).status).toBe(200);
  });
});
