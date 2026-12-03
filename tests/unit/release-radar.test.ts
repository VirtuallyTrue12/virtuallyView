import { describe, expect, test } from 'vitest';
import { dueWeek, orderRadar, radarWindow, type Release } from '../../apps/server/src/services/release-radar.js';

// 2026-12-04 is a Friday.
const NOW = Date.parse('2026-12-04T10:00:00Z');
const rel = (title: string, date: string, own: boolean, artist = 'Artist'): Release => ({ title, artist, date, reason: own ? `New from ${artist}` : `Like ${artist}`, href: '/x', own });

describe('release radar', () => {
  test('the window is 4 weeks back and 2 weeks ahead', () => {
    expect(radarWindow(NOW)).toEqual(['2026-11-06', '2026-12-18']);
    const out = orderRadar([rel('old', '2026-11-05', true), rel('edge', '2026-11-06', true), rel('soon', '2026-12-18', true), rel('far', '2026-12-19', true)], [], NOW);
    expect(out.map(r => r.title)).toEqual(['soon', 'edge']);
  });

  test('own artists come first, newest first inside each group', () => {
    const out = orderRadar([rel('a', '2026-11-20', true), rel('b', '2026-12-02', true)], [rel('c', '2026-12-03', false), rel('d', '2026-11-10', false)], NOW);
    expect(out.map(r => r.title)).toEqual(['b', 'a', 'c', 'd']);
  });

  test('the same album from both sources shows once, as the library one', () => {
    const out = orderRadar([rel('Hybrid Theory (Deluxe)', '2026-12-01', true, 'Linkin Park')], [rel('Hybrid Theory (Deluxe)', '2026-12-01', false, 'Linkin  Park!')], NOW);
    expect(out).toHaveLength(1);
    expect(out[0]!.own).toBe(true);
  });

  test('at most 30', () => {
    const many = Array.from({ length: 40 }, (_, i) => rel(`t${i}`, '2026-12-01', false, `A${i}`));
    expect(orderRadar([], many, NOW)).toHaveLength(30);
  });

  test('a profile switches to a new week at the same weekday and hour every week, never back', () => {
    const week = (iso: string) => dueWeek('u-1', new Date(iso));
    const hours = (from: string) => Array.from({ length: 7 * 24 }, (_, h) => week(new Date(Date.parse(from) + h * 3_600_000).toISOString()));
    const a = hours('2026-12-07T00:00:00Z');
    const b = hours('2026-12-14T00:00:00Z');
    const switchA = a.findIndex(w => w === '2026-W50');
    expect(switchA).toBeGreaterThanOrEqual(0);
    expect(a.slice(switchA).every(w => w === '2026-W50')).toBe(true);
    expect(a.slice(0, switchA).every(w => w === '2026-W49')).toBe(true);
    expect(b.findIndex(w => w === '2026-W51')).toBe(switchA);
  });
});
