import { describe, expect, test } from 'vitest';
import { blend, buildDiscoverRows, discoverFeatures, discoverTaste, explain, featureWords, groupScore, quality, rankGroup, type DiscoverCandidate } from '../../apps/server/src/services/discover-rank.js';
import { buildMediaShelves, explainShelfItem, type MediaSignals, type ShelfItem } from '../../apps/server/src/services/media-shelves.js';
import { NO_TUNING, toTuning, tuningBonus } from '../../apps/server/src/services/taste-tuning.js';
import { ratingAllowed } from '../../apps/server/src/services/parental.js';
import { runAsActor } from '../../apps/server/src/services/user-context.js';

const cand = (key: string, genres: string[], extra: Partial<DiscoverCandidate> = {}): DiscoverCandidate => ({ key, title: key, genres, popularity: 0.5, rating: 7, ...extra });
const tasteOf = (...liked: string[][]) => discoverTaste(liked.map(genres => ({ features: discoverFeatures({ genres }), weight: 3 })));
const keys = (rows: Array<{ key: string }>) => rows.map(r => r.key);

describe('movie night ranking', () => {
  const asha = { name: 'Asha', taste: tasteOf(['science fiction']) };
  const ravi = { name: 'Ravi', taste: tasteOf(['comedy']) };

  test('a title both like beats one only a single profile is thrilled by', () => {
    const pool = [cand('scifi', ['science fiction']), cand('both', ['science fiction', 'comedy']), cand('comedy', ['comedy'])];
    expect(keys(rankGroup(pool, [asha, ravi]))[0]).toBe('both');
    expect(groupScore([0.9, 0])).toBeLessThan(groupScore([0.4, 0.4]));
  });

  test('each card says who it suits, and falls back to the whole group', () => {
    const rows = rankGroup([cand('both', ['science fiction', 'comedy']), cand('scifi', ['science fiction']), cand('drama', ['drama'])], [asha, ravi]);
    const reason = (k: string) => rows.find(r => r.key === k)!.reason;
    expect(reason('both')).toBe('Great for Asha and Ravi');
    expect(reason('scifi')).toBe('Great for Asha');
    expect(reason('drama')).toBe('A safe pick for Asha and Ravi');
  });

  test('a title in the exclude set (anyone not interested, library, requested) is left out', () => {
    const rows = rankGroup([cand('a', ['comedy']), cand('b', ['comedy'], { alt: ['tmdb:2'] })], [asha, ravi], { exclude: new Set(['tmdb:2']) });
    expect(keys(rows)).toEqual(['a']);
  });

  test('the youngest profile sets the age limit; unrated titles are hidden for a limited profile', () => {
    const kid = { userId: 'k', username: 'Kit', role: 'user' as const, maxRating: 'PG' };
    const allowed = (c: DiscoverCandidate) => runAsActor(kid, () => ratingAllowed(c.certification));
    const rows = rankGroup([cand('g', ['comedy'], { certification: 'G' }), cand('r', ['comedy'], { certification: 'R' }), cand('none', ['comedy'])], [asha, ravi], { allowed });
    expect(keys(rows)).toEqual(['g']);
  });
});

describe('explain', () => {
  const taste = discoverTaste([{ features: discoverFeatures({ genres: ['science fiction'], year: 1999, language: 'English' }), weight: 3 }]);
  const anchors = ['Matrix', 'Dark City', 'Notebook'].map((title, i) => ({ title, at: i, features: discoverFeatures(title === 'Notebook' ? { genres: ['romance'] } : { genres: ['science fiction'], year: 1999 }) }));
  const target = discoverFeatures({ genres: ['science fiction'], year: 1997, language: 'English' });

  test('names the top three matches in words and the titles they came from', () => {
    const e = explain(taste, target, anchors);
    expect(e.matched[0]).toBe('Science Fiction');
    expect(e.matched.slice(1).sort()).toEqual(['1990s', 'English']);
    expect(e.from).toEqual(['Matrix', 'Dark City']);
    expect(e.reason).toBe('Because you watched Matrix');
  });

  test('splits the score between taste and popularity, and says so when there is no history', () => {
    const e = explain(taste, target, anchors, 'watched', { tasteShare: 0.6, quality: 0.5 });
    expect(e.tastePct + e.popularityPct).toBe(100);
    expect(e.tastePct).toBeGreaterThan(50);
    expect(explain(new Map(), target, [], 'watched', { tasteShare: 0.6, quality: 0.5 })).toMatchObject({ reason: 'Popular now', tastePct: 0, matched: [] });
  });

  test('feature words', () => {
    expect([featureWords('d:1990'), featureWords('st:legendary pictures'), featureWords('c:dark knight'), featureWords('g:sci-fi')]).toEqual(['1990s', 'From Legendary Pictures', 'Dark Knight collection', 'Sci-Fi']);
  });
});

describe('Tune my suggestions', () => {
  const old = cand('old', ['drama'], { year: 1962, language: 'French' });
  const fresh = cand('fresh', ['drama'], { year: 2025, language: 'English' });
  const first = (tuning: Partial<typeof NO_TUNING>, pool = [old, fresh]) => buildDiscoverRows(pool, { taste: tasteOf(['drama']), anchors: [], exclude: new Set(), tuning: { ...NO_TUNING, ...tuning }, thisYear: 2026 })
    .find(r => r.id === 'for-you')!.items.map(i => i.key)[0];

  test('defaults reproduce the ranking exactly', () => {
    const c = cand('x', ['drama'], { rating: 8.1, popularity: 0.37 });
    expect(quality(c)).toBe(0.6 * ((8.1 - 5) / 4) + 0.4 * 0.37);
    expect(blend(0.42, c)).toBe(0.6 * 0.42 + 0.4 * (0.6 * ((8.1 - 5) / 4) + 0.4 * 0.37));
    expect(tuningBonus(NO_TUNING, { year: 1960, language: 'French' }, 'english')).toBe(0);
    const pool = [1, 2, 3, 4, 5, 6].map(n => cand(`m${n}`, ['drama'], { rating: 5 + n / 2, popularity: n / 7, year: 1990 + n * 5, language: n % 2 ? 'English' : 'Korean' }));
    const input = { taste: tasteOf(['drama']), anchors: [], exclude: new Set<string>() };
    expect(buildDiscoverRows(pool, { ...input, tuning: NO_TUNING })).toEqual(buildDiscoverRows(pool, input));
  });

  test('Newer <-> Classics: each end puts its decade first', () => {
    expect(first({ era: -1 })).toBe('fresh');
    expect(first({ era: 1 })).toBe('old');
  });

  test('Home <-> World: each end puts its language first (home is the most watched language)', () => {
    const english = (region: number) => buildDiscoverRows([old, fresh], { taste: discoverTaste([{ features: discoverFeatures({ genres: ['drama'], language: 'English' }), weight: 3 }]), anchors: [], exclude: new Set(), tuning: { ...NO_TUNING, region } })
      .find(r => r.id === 'for-you')!.items.map(i => i.key)[0];
    expect(english(-1)).toBe('fresh');
    expect(english(1)).toBe('old');
  });

  test('Popular <-> Hidden gems: each end puts its kind of title first', () => {
    const hit = cand('hit', ['drama'], { rating: 7, popularity: 1 });
    const gem = cand('gem', ['drama'], { rating: 8.5, popularity: 0.05 });
    expect(first({ gems: -1 }, [hit, gem])).toBe('hit');
    expect(first({ gems: 1 }, [hit, gem])).toBe('gem');
  });

  test('toTuning keeps sliders in range and tolerates junk', () => {
    expect(toTuning({ era: 5, region: -9, gems: 'x' })).toEqual({ era: 1, region: -1, gems: 0 });
    expect(toTuning(null)).toEqual(NO_TUNING);
  });

  const lib = (extra: Array<Partial<ShelfItem>>): ShelfItem[] => extra.map((e, i) => ({ id: `i${i}`, title: `T${i}`, status: 'available', genres: ['drama'], createdAt: '2024-01-01', ...e }));
  const seen = (...ids: string[]): MediaSignals => ({ progress: new Map(), finished: new Map(ids.map(id => [id, '2024-02-01'])), thumbsUp: new Set(), thumbsDown: new Set() });

  test('the library For you shelf follows Newer <-> Classics, and centred is unchanged', () => {
    const items = lib([{ id: 'seen' }, { id: 'old', year: 1960 }, { id: 'new', year: 2025 }]);
    const forYou = (era: number) => buildMediaShelves('movie', items, seen('seen'), 20, { ...NO_TUNING, era }, 2026).find(s => s.id === 'for-you')!.items.map(i => i.id)[0];
    expect(forYou(-1)).toBe('new');
    expect(forYou(1)).toBe('old');
    expect(buildMediaShelves('movie', items, seen('seen'), 20, NO_TUNING, 2026)).toEqual(buildMediaShelves('movie', items, seen('seen')));
  });

  test('a library title can be explained from the shelf taste', () => {
    const items = lib([{ id: 'seen', title: 'Alien', genres: ['horror'] }, { id: 'next', title: 'Next', genres: ['horror'] }]);
    expect(explainShelfItem('movie', items, seen('seen'), 'next')).toMatchObject({ matched: ['Horror'], from: ['Alien'], tastePct: 100 });
    expect(explainShelfItem('movie', items, seen('seen'), 'nope')).toBeNull();
  });
});
