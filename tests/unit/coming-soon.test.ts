import { describe, expect, test } from 'vitest';
import { groupComing, type ComingItem } from '../../apps/server/src/services/coming-soon.js';
import { parsePremieres } from '../../apps/server/src/services/discover-tvmaze.js';

// 2026-12-04 is a Friday: "this week" runs to Sunday the 6th, "next week" is the 7th to the 13th.
const NOW = Date.parse('2026-12-04T10:00:00Z');
const item = (id: string, date: string, score = 0.5): ComingItem => ({
  id, type: 'movie', title: id, artwork: {}, reason: 'At home', href: `/discover/${id}`, date, what: 'At home', inLibrary: false, saved: false, score
});

describe('groupComing', () => {
  const groups = groupComing([
    item('later-jan', '2027-01-05'), item('next-a', '2026-12-08'), item('this-low', '2026-12-04', 0.2), item('this-high', '2026-12-06', 0.9),
    item('dec-20', '2026-12-20'), item('gone', '2026-12-03'), item('next-b', '2026-12-13', 0.7)
  ], NOW);

  test('weeks first, then month names, in date order', () => {
    expect(groups.map(g => g.title)).toEqual(['This week', 'Next week', 'December', 'January 2027']);
  });

  test('inside a group soonest first (best taste match on the same day), and past days are dropped', () => {
    expect(groups[0]!.items.map(i => i.id)).toEqual(['this-low', 'this-high']);
    expect(groups[1]!.items.map(i => i.id)).toEqual(['next-a', 'next-b']);
    expect(groups.flatMap(g => g.items).some(i => i.id === 'gone')).toBe(false);
  });

  test('nothing coming is an empty list', () => {
    expect(groupComing([], NOW)).toEqual([]);
  });
});

describe('parsePremieres', () => {
  const entry = (over: Record<string, unknown>, show: Record<string, unknown> = {}) => ({ season: 1, number: 1, airdate: '2026-12-20', _embedded: { show: { id: 1, name: 'A', weight: 95, ...show } }, ...over });

  test('keeps episode 1 of a season inside the next 90 days, one per show and season', () => {
    const rows = parsePremieres([entry({}), entry({ airdate: '2026-12-21' }), entry({ number: 2 }), entry({ airdate: '2027-06-01' }), entry({ airdate: '2026-11-01' }), entry({ season: 3 })], NOW);
    expect(rows.map(r => [r.show.id, r.season])).toEqual([[1, 1], [1, 3]]);
  });

  test('a show nobody rates yet is kept, a badly rated or obscure one is not', () => {
    const rows = parsePremieres([entry({}, { id: 2 }), entry({}, { id: 3, rating: { average: 5.5 } }), entry({}, { id: 4, weight: 10 })], NOW);
    expect(rows.map(r => r.show.id)).toEqual([2]);
  });
});
