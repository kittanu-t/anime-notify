import { describe, expect, it } from 'vitest';
import { buildNotification, formatThaiTime, LINE_TEXT_LIMIT } from '../src/format';
import type { Episode } from '../src/anilist';

const ep = (over: Partial<Episode> = {}): Episode => ({
  scheduleId: 1, mediaId: 100, episode: 3, airingAt: 1797424200, title: 'Show A',
  totalEpisodes: 12, siteUrl: 'https://anilist.co/anime/100', ...over,
});

describe('formatThaiTime', () => {
  it('converts unix seconds to Asia/Bangkok (UTC+7)', () => {
    // 1797424200 = 2026-12-16T12:30:00Z -> 19:30 in Bangkok (checked with Python zoneinfo-free +7 offset)
    expect(formatThaiTime(1797424200)).toBe('Wed 16 Dec 2026, 19:30');
  });
  it('rolls over to the next day when UTC is still the previous day', () => {
    // 2026-12-31T17:30:00Z -> 2027-01-01 00:30 in Bangkok
    expect(formatThaiTime(Date.UTC(2026, 11, 31, 17, 30) / 1000)).toBe('Fri 01 Jan 2027, 00:30');
  });
  it('uses 00 for midnight, not 24', () => {
    expect(formatThaiTime(Date.UTC(2026, 11, 15, 17, 0) / 1000)).toBe('Wed 16 Dec 2026, 00:00');
  });
});

describe('buildNotification', () => {
  it('formats a single episode', () => {
    expect(buildNotification([ep()])).toEqual({ included: 1, text:
      '📺 New episode is out!\n\n• Show A — EP 3/12\n  Aired Wed 16 Dec 2026, 19:30 (ICT)\n  https://anilist.co/anime/100' });
  });
  it('counts multiple episodes and omits unknown totals', () => {
    const { text } = buildNotification([ep(), ep({ mediaId: 200, title: 'Show B', totalEpisodes: null, episode: 7 })]);
    expect(text.startsWith('📺 2 new episodes are out!')).toBe(true);
    expect(text).toContain('• Show B — EP 7\n');
  });
  it('keeps only whole episodes within the LINE text limit and reports how many fit', () => {
    const many = Array.from({ length: 200 }, (_, i) => ep({ mediaId: i, title: `Show ${i} ` + 'X'.repeat(60) }));
    const { text, included } = buildNotification(many);
    expect(text.length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
    expect(included).toBeGreaterThan(0);
    expect(included).toBeLessThan(200);
    expect(text.startsWith(`📺 ${included} new episodes are out!`)).toBe(true);
    expect(text).toContain(`Show ${included - 1} `);
    expect(text).not.toContain(`Show ${included} `);
  });
});
