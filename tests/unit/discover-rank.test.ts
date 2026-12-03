import { describe, expect, test } from 'vitest';
import { buildArtistRows, buildDiscoverRows, discoverFeatures, discoverTaste, playWeight, withVariety, type ArtistCandidate, type DiscoverCandidate } from '../../apps/server/src/services/discover-rank.js';
import { parseDiscoverMovies } from '../../packages/integrations/src/adapters/RadarrAdapter.js';

const cand = (key: string, genres: string[], extra: Partial<DiscoverCandidate> = {}): DiscoverCandidate => ({ key, title: key, genres, popularity: 0.5, rating: 7, ...extra });
const taste = (liked: string[][], disliked: string[][] = []) => discoverTaste([
  ...liked.map(genres => ({ features: discoverFeatures({ genres }), weight: 3 })),
  ...disliked.map(genres => ({ features: discoverFeatures({ genres }), weight: -3 }))
]);
const input = (t = taste([['drama']]), extra: Partial<Parameters<typeof buildDiscoverRows>[1]> = {}) => ({ taste: t, anchors: [], exclude: new Set<string>(), ...extra });
const ids = (rows: ReturnType<typeof buildDiscoverRows>, id: string) => rows.find(r => r.id === id)?.items.map(i => i.key);

describe('buildDiscoverRows', () => {
  const pool = [cand('drama1', ['drama']), cand('comedy1', ['comedy']), cand('horror1', ['horror'])];

  test('a title that matches the taste ranks above one that does not', () => {
    expect(ids(buildDiscoverRows(pool, input()), 'for-you')).toEqual(['drama1']);
  });

  test('a thumbs-down or not-interested genre sinks out of For you', () => {
    const t = taste([['drama'], ['comedy']], [['horror'], ['horror']]);
    const rows = buildDiscoverRows([...pool, cand('horror2', ['horror'], { popularity: 1, rating: 9 })], input(t));
    expect(ids(rows, 'for-you')).not.toContain('horror1');
    expect(ids(rows, 'for-you')).not.toContain('horror2');
    expect(ids(rows, 'for-you')).toEqual(expect.arrayContaining(['drama1', 'comedy1']));
  });

  test('library, requested and not-interested titles are never suggested, including by another id', () => {
    const rows = buildDiscoverRows([...pool, cand('movie:1', ['drama'], { alt: ['tmdb:1'] }), cand('drama2', ['drama'], { alt: ['title:drama2:'] })],
      input(taste([['drama']]), { exclude: new Set(['drama1', 'tmdb:1', 'title:drama2:']) }));
    for (const r of rows) for (const i of r.items) expect(['drama1', 'movie:1', 'drama2']).not.toContain(i.key);
  });

  test('a profile with no signals gets the popular order and nothing personal', () => {
    const rows = buildDiscoverRows([cand('a', ['drama'], { popularity: 0.2 }), cand('b', ['drama'], { popularity: 0.9 }), cand('c', ['comedy'], { popularity: 0.5 })], input(new Map()));
    expect(rows.map(r => r.id)).toEqual(['popular']);
    expect(ids(rows, 'popular')).toEqual(['b', 'c', 'a']);
    expect(rows[0]!.items[0]!.reason).toBe('Popular now');
  });

  test('quality breaks a tie: a well-rated popular match beats an unloved one', () => {
    const rows = buildDiscoverRows([cand('meh', ['drama'], { rating: 5, popularity: 0 }), cand('great', ['drama'], { rating: 9, popularity: 0.9 })], input());
    expect(ids(rows, 'for-you')).toEqual(['great', 'meh']);
  });

  test('variety: at most two from one collection and no genre fills the row', () => {
    const sorted = [1, 2, 3, 4].map(n => cand(`s${n}`, ['action'], { collection: 'Saga' }))
      .concat([5, 6, 7, 8, 9, 10].map(n => cand(`a${n}`, ['action'])), [1, 2, 3, 4, 5].map(n => cand(`d${n}`, ['drama'])));
    const row = withVariety(sorted, 10);
    expect(row.filter(c => c.collection).length).toBe(2);
    expect(row.filter(c => c.genres[0] === 'action').length).toBe(4);
    expect(row.filter(c => c.genres[0] === 'drama').length).toBe(4);
  });

  test('Because you watched X lists the titles closest to X, with the reason on the card', () => {
    const anchor = { title: 'Interstellar', features: discoverFeatures({ genres: ['science fiction', 'drama'] }), at: 1 };
    const rows = buildDiscoverRows([cand('scifi', ['science fiction', 'drama']), cand('romcom', ['romance', 'comedy']), cand('drama', ['drama'])],
      input(taste([['science fiction', 'drama']]), { anchors: [anchor] }));
    const because = rows.find(r => r.kind === 'because')!;
    expect(because.title).toBe('Because you watched Interstellar');
    expect(because.items.map(i => i.key)).toEqual(['scifi', 'drama']);
    expect(because.items[0]!.reason).toBe('Because you watched Interstellar');
  });

  test('a genre row appears for a liked genre, with enough titles', () => {
    const many = [1, 2, 3, 4, 5].map(n => cand(`d${n}`, ['drama']));
    expect(buildDiscoverRows(many, input()).find(r => r.id === 'genre-drama')?.title).toBe('More Drama');
    expect(buildDiscoverRows(many.slice(0, 3), input()).find(r => r.id === 'genre-drama')).toBeUndefined();
  });

  test('a genre row opens with titles that are not already in For you', () => {
    const many = [1, 2, 3, 4, 5, 6].map(n => cand(`d${n}`, ['drama'], { rating: 10 - n }));
    const rows = buildDiscoverRows(many, input(undefined, { limit: 10 }));
    expect(ids(rows, 'for-you')).toEqual(['d1', 'd2', 'd3', 'd4']);
    expect(ids(rows, 'genre-drama')?.slice(0, 2)).toEqual(['d5', 'd6']);
  });
});

describe('buildArtistRows', () => {
  const a = (name: string): ArtistCandidate => ({ key: `artist:${name}`, alt: [`name:${name.toLowerCase()}`], name });
  const top = (name: string, weight: number, related: string[], at = 1) => ({ name, weight, at, related: related.map(a) });

  test('an artist related to two favourites beats one related to one', () => {
    const rows = buildArtistRows([top('Daft Punk', 3, ['Justice', 'Moderat']), top('Air', 3, ['Moderat', 'Phoenix'])], [], new Set());
    const forYou = rows.find(r => r.id === 'for-you')!;
    expect(forYou.items[0]!.name).toBe('Moderat');
    expect(forYou.items[0]!.reason).toBe('Like Air and Daft Punk');
    expect(forYou.items.map(i => i.name)).toEqual(['Moderat', 'Justice', 'Phoenix']);
  });

  test("a higher spot in Deezer's list counts for more, and a heavier favourite counts for more", () => {
    const rows = buildArtistRows([top('X', 1, ['first', 'second']), top('Y', 5, ['third'])], [], new Set());
    expect(rows[0]!.items.map(i => i.name)).toEqual(['third', 'first', 'second']);
  });

  test('library, requested and own artists are left out; the chart fills Trending', () => {
    const rows = buildArtistRows([top('Daft Punk', 3, ['Justice', 'Moderat', 'Daft Punk'])], [a('Justice'), a('Adele'), a('Moderat')], new Set(['name:justice']));
    expect(rows.find(r => r.id === 'for-you')!.items.map(i => i.name)).toEqual(['Moderat']);
    expect(rows.find(r => r.id === 'popular')!.items.map(i => i.name)).toEqual(['Adele', 'Moderat']);
  });

  test('a profile that plays nothing sees only the chart', () => {
    expect(buildArtistRows([], [a('Adele')], new Set()).map(r => r.id)).toEqual(['popular']);
  });

  test('recent plays weigh more than old ones', () => {
    const now = Date.now();
    expect(playWeight(now, now)).toBe(1);
    expect(playWeight(now - 30 * 86_400_000, now)).toBeCloseTo(0.5);
    expect(playWeight(now - 90 * 86_400_000, now)).toBeLessThan(playWeight(now - 10 * 86_400_000, now));
  });
});

describe('Radarr discover rows', () => {
  test('keeps what Discover needs, proxies artwork, and skips rows without an id', () => {
    const rows = parseDiscoverMovies([
      { title: 'Heat', tmdbId: 949, year: 1995, genres: ['Crime'], images: [{ coverType: 'poster', remoteUrl: 'https://image.tmdb.org/t/p/original/p.jpg' }, { coverType: 'fanart', remoteUrl: 'https://image.tmdb.org/t/p/original/f.jpg' }],
        ratings: { imdb: { value: 8.3 }, tmdb: { value: 7.9 } }, youTubeTrailerId: 'abc', collection: { tmdbId: 0 }, originalLanguage: { name: 'English' }, popularity: 12, isTrending: true },
      { title: 'No id' }
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tmdbId: 949, rating: 8.3, youtubeTrailerId: 'abc', language: 'English', isTrending: true, isExcluded: false });
    expect(rows[0]!.poster).toBe('/api/art?u=' + encodeURIComponent('https://image.tmdb.org/t/p/w500/p.jpg'));
    expect(rows[0]!.collection).toBeUndefined();
    expect(parseDiscoverMovies('nope')).toEqual([]);
  });
});
