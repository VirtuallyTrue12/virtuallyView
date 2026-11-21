import { describe, expect, test } from 'vitest';
import { similarity, tasteOf } from '../../apps/server/src/services/taste.js';
import { buildArtistShelves, buildMediaShelves, mediaFeatures, type MediaSignals, type ShelfItem } from '../../apps/server/src/services/media-shelves.js';

const item = (id: string, genres: string[], extra: Partial<ShelfItem> = {}): ShelfItem => ({ id, title: id, status: 'available', genres, createdAt: '2024-01-01', ...extra });
const none = (): MediaSignals => ({ progress: new Map(), finished: new Map(), thumbsUp: new Set(), thumbsDown: new Set() });
const ids = (shelf?: { items: { id: string }[] }) => shelf?.items.map(i => i.id);

describe('taste maths', () => {
  test('similarity is 1 for equal, 0 for disjoint; tasteOf weights and skips zero', () => {
    const a = new Map([['x', 1]]);
    expect(similarity(a, a)).toBeCloseTo(1);
    expect(similarity(a, new Map([['y', 1]]))).toBe(0);
    const t = tasteOf(['p', 'q', 'r'], k => new Map([[k, 1]]), k => (k === 'p' ? 2 : k === 'q' ? -1 : 0));
    expect([...t]).toEqual([['p', 2], ['q', -1]]);
  });
  test('mediaFeatures', () => {
    const f = mediaFeatures({ genres: ['Drama', 'Crime'], collection: 'Saga', studio: 'A24', year: 1997 });
    expect(f.get('g:drama')).toBeCloseTo(1 / Math.sqrt(2));
    expect([f.get('c:saga'), f.get('st:a24'), f.get('d:1990')]).toEqual([1.5, 0.5, 0.3]);
  });
});

describe('buildMediaShelves', () => {
  const lib = [
    item('seen', ['drama']),
    item('half', ['comedy']),
    item('d1', ['drama']), item('d2', ['drama']), item('d3', ['drama']),
    item('c1', ['comedy']),
    item('down', ['drama']),
    item('missing', ['drama'], { status: 'missing' })
  ];
  const signals = (): MediaSignals => ({ ...none(), finished: new Map([['seen', '2024-05-01T00:00:00Z']]), progress: new Map([['half', { percent: 40, at: '2024-04-01T00:00:00Z' }]]), thumbsDown: new Set(['down']) });

  test('For you leaves out finished, started and thumbs-down titles; continue lists the started one', () => {
    const shelves = buildMediaShelves('movie', lib, signals());
    const forYou = ids(shelves.find(s => s.id === 'for-you'))!;
    expect(forYou).toEqual(expect.arrayContaining(['d1', 'd2', 'd3']));
    for (const gone of ['seen', 'half', 'down', 'missing']) expect(forYou).not.toContain(gone);
    expect(ids(shelves.find(s => s.id === 'continue'))).toEqual(['half']);
    expect(shelves.flatMap(s => ids(s)!)).not.toContain('missing');
    expect(shelves.flatMap(s => ids(s)!)).not.toContain('down');
  });

  test('thumbs-down lowers similar titles', () => {
    const base = [item('liked', ['drama', 'crime']), item('near', ['crime']), item('far', ['war', 'drama'])];
    const sig = { ...none(), thumbsUp: new Set(['liked']) };
    const forYou = (extra: ShelfItem[], s: MediaSignals) => ids(buildMediaShelves('movie', [...base, ...extra], s).find(x => x.id === 'for-you'))!;
    // Disliking a war title drags similar war titles down until they leave the shelf.
    const down = { ...sig, thumbsDown: new Set(['bad']) };
    const order = forYou([item('bad', ['war', 'drama'])], down);
    expect(order).not.toContain('bad');
    expect(forYou([], sig)).toContain('far');
    expect(order).not.toContain('far');
  });

  test('Because anchor is the latest engaged title', () => {
    const shelves = buildMediaShelves('movie', lib, signals());
    expect(shelves.find(s => s.id.startsWith('because-'))?.title).toBe('Because you watched seen');
  });

  test('genre rows rank liked genres first', () => {
    const items = [...Array(3)].map((_, i) => item(`a${i}`, ['action'])).concat([...Array(4)].map((_, i) => item(`b${i}`, ['drama'])));
    const g = (s: MediaSignals) => buildMediaShelves('movie', items, s).filter(x => x.kind === 'genre').map(x => x.title);
    expect(g(none())).toEqual(['Drama', 'Action']);
    expect(g({ ...none(), thumbsUp: new Set(['a0']) })).toEqual(['Action', 'Drama']);
  });

  test('continue for shows uses the episode progress keyed by the show', () => {
    const s = { ...none(), progress: new Map([['show1', { percent: 30, at: '2024-04-01T00:00:00Z' }]]) };
    const shelf = buildMediaShelves('series', [item('show1', ['drama'])], s).find(x => x.id === 'continue')!;
    expect(shelf.items[0]).toMatchObject({ id: 'show1', watchProgress: 30 });
  });

  test('a show whose latest episode is finished stays in Continue watching and out of For you', () => {
    const s = { ...none(), progress: new Map([['show1', { percent: 100, at: '2024-04-01T00:00:00Z' }]]) };
    const shelves = buildMediaShelves('series', [item('show1', ['drama']), item('show2', ['drama'])], s);
    expect(shelves.find(x => x.id === 'continue')!.items.map(i => i.id)).toEqual(['show1']);
    expect(shelves.find(x => x.id === 'for-you')!.items.map(i => i.id)).toEqual(['show2']);
  });

  test('a collection shelf for movies, favourites for thumbs up', () => {
    const items = [item('m1', ['x'], { collection: 'Saga' }), item('m2', ['x'], { collection: 'Saga' })];
    const shelves = buildMediaShelves('movie', items, { ...none(), thumbsUp: new Set(['m1']) });
    expect(shelves.find(s => s.id === 'collection-saga')?.title).toBe('More from Saga');
    expect(ids(shelves.find(s => s.id === 'favorites'))).toEqual(['m1']);
  });
});

describe('buildArtistShelves', () => {
  const artists = [item('a1', ['rock']), item('a2', ['rock']), item('a3', ['rock']), item('a4', ['jazz']), item('a5', ['rock'])];
  const plays = [{ artistId: 'a1', artist: 'a1', plays: 9, lastAt: '2024-01-01' }, { artistId: null, artist: 'A2', plays: 3, lastAt: '2024-02-01' }];
  const shelves = buildArtistShelves(artists, plays);
  test('most played order and For you leaves out recently played', () => {
    expect(ids(shelves.find(s => s.id === 'top'))).toEqual(['a1', 'a2']);
    const forYou = ids(shelves.find(s => s.id === 'for-you'))!;
    expect(forYou).toEqual(expect.arrayContaining(['a3', 'a5']));
    expect(forYou).not.toContain('a1');
    expect(forYou).not.toContain('a4');
    expect(shelves.find(s => s.id.startsWith('because-'))?.title).toBe('Because you listened to a2');
  });
  test('genre rows need 3 titles', () => {
    expect(shelves.filter(s => s.kind === 'genre').map(s => s.title)).toEqual(['Rock']);
  });
});
