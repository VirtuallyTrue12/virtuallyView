import { similarity, tasteOf, type Features } from './taste.js';
import { explain, type Explanation } from './discover-rank.js';
import { homeLanguage, NO_TUNING, tuningBonus, type Tuning } from './taste-tuning.js';

// Personal shelves for Movies, TV shows and Music, ranked by the same taste vector as Books: what this person
// finished, started, thumbed up or played becomes weights over genres, collection, studio and decade.
// Pure: the routes read the database and pass the signals in.

export interface ShelfItem {
  id: string;
  title: string;
  status: string;
  year?: number;
  genres?: string[];
  collection?: string;
  studio?: string;
  language?: string;
  createdAt: Date | string;
  watchProgress?: number;
  watched?: boolean;
  favorite?: boolean;
}
export interface MediaShelf<T> { id: string; title: string; kind: string; items: T[] }

export interface MediaSignals {
  /** Latest resume point per movie, or per show (from its episodes), as a percent and an ISO time. */
  progress: Map<string, { percent: number; at: string }>;
  /** Titles marked watched, with the time they were marked. */
  finished: Map<string, string>;
  thumbsUp: Set<string>;
  thumbsDown: Set<string>;
}

const FOR_YOU_MIN = 0.05;
const BECAUSE_MIN = 0.1;
const time = (v: Date | string | undefined) => (v ? new Date(v).getTime() || 0 : 0);

export function mediaFeatures(item: Pick<ShelfItem, 'genres' | 'collection' | 'studio' | 'year'>): Features {
  const f: Features = new Map();
  const genres = [...new Set((item.genres ?? []).map(g => g.toLowerCase()))];
  for (const g of genres) f.set(`g:${g}`, 1 / Math.sqrt(genres.length));
  if (item.collection) f.set(`c:${item.collection.toLowerCase()}`, 1.5);
  if (item.studio) f.set(`st:${item.studio.toLowerCase()}`, 0.5);
  if (item.year) f.set(`d:${Math.floor(item.year / 10) * 10}`, 0.3);
  return f;
}

const titled = (t: string) => t.replace(/\b\p{L}/gu, c => c.toUpperCase());

/** Genre rows: the genres this person likes most first, then the most common; at least 3 titles each. */
function genreShelves<T extends { id: string; genres?: string[] }>(items: T[], taste: Features): MediaShelf<T>[] {
  const by = new Map<string, T[]>();
  for (const i of items) for (const g of new Set((i.genres ?? []).map(x => x.toLowerCase()))) (by.get(g) ?? by.set(g, []).get(g)!).push(i);
  return [...by.entries()].filter(([, l]) => l.length >= 3)
    .sort((a, b) => (taste.get(`g:${b[0]}`) ?? 0) - (taste.get(`g:${a[0]}`) ?? 0) || b[1].length - a[1].length)
    .slice(0, 4).map(([g, l]) => ({ id: `genre-${g}`, title: titled(g), kind: 'genre', items: l }));
}

/** How much a viewer engaged with each title: finished 3, started 1 to 2, thumbs up +2, thumbs down -2. Shared with Discover. */
export function engagementOf<T extends ShelfItem>(kind: 'movie' | 'series', signals: MediaSignals) {
  const percentOf = (i: T) => signals.progress.get(i.id)?.percent ?? i.watchProgress ?? 0;
  // A show's progress is its latest episode's: finishing one episode is not finishing the show.
  const isFinished = (i: T) => !!i.watched || signals.finished.has(i.id) || (kind === 'movie' && percentOf(i) >= 90);
  const started = (i: T) => (kind === 'series' ? signals.progress.has(i.id) : percentOf(i) >= 3);
  const engagement = (i: T) => {
    if (signals.thumbsDown.has(i.id)) return -2;
    const p = percentOf(i);
    return (isFinished(i) ? 3 : started(i) ? 1 + p / 50 : 0) + (signals.thumbsUp.has(i.id) ? 2 : 0);
  };
  return { percentOf, isFinished, started, engagement };
}

/** The shelves for a movie or show library. Titles that are not downloaded yet stay in the grid only. */
export function buildMediaShelves<T extends ShelfItem>(kind: 'movie' | 'series', items: T[], signals: MediaSignals, limit = 20, tuning: Tuning = NO_TUNING, thisYear?: number): MediaShelf<T>[] {
  const { percentOf, isFinished, started, engagement } = engagementOf<T>(kind, signals);
  const taste = tasteOf(items, mediaFeatures, engagement);
  // The sliders need a home language, which the shelves' own taste vector does not carry.
  const home = homeLanguage(tasteOf(items, i => new Map(i.language ? [[`l:${i.language.toLowerCase()}`, 1]] : []), engagement));
  const forYouScore = (i: T) => similarity(taste, mediaFeatures(i)) + tuningBonus(tuning, i, home, thisYear);
  const pool = items.filter(i => i.status === 'available' && !signals.thumbsDown.has(i.id));
  const shelves: MediaShelf<T>[] = [];
  const add = (shelf: MediaShelf<T>, minimum = 1) => { if (shelf.items.length >= minimum) shelves.push({ ...shelf, items: shelf.items.slice(0, limit) }); };
  const lastAt = (i: T) => Math.max(time(signals.progress.get(i.id)?.at), time(signals.finished.get(i.id)));

  const continuing = pool.filter(i => !isFinished(i) && started(i) && (kind === 'series' || percentOf(i) <= 95))
    .sort((a, b) => lastAt(b) - lastAt(a)).map(i => ({ ...i, watchProgress: percentOf(i) }));
  add({ id: 'continue', title: 'Continue watching', kind: 'continue', items: continuing });

  if (taste.size) {
    const fresh = pool.filter(i => !isFinished(i) && !started(i));
    add({ id: 'for-you', title: 'For you', kind: 'forYou', items: fresh.filter(i => similarity(taste, mediaFeatures(i)) > FOR_YOU_MIN).map(i => ({ i, s: forYouScore(i) })).sort((a, b) => b.s - a.s).map(x => x.i) });
    const anchor = items.filter(i => engagement(i) >= 1).sort((a, b) => lastAt(b) - lastAt(a))[0];
    if (anchor) {
      const like = mediaFeatures(anchor);
      add({ id: `because-${anchor.id}`, title: `Because you watched ${anchor.title}`, kind: 'because', items: pool.filter(i => i.id !== anchor.id && !isFinished(i)).map(i => ({ i, s: similarity(like, mediaFeatures(i)) })).filter(x => x.s > BECAUSE_MIN).sort((a, b) => b.s - a.s).map(x => x.i) });
    }
  }
  add({ id: 'recent', title: 'Recently added', kind: 'recent', items: [...pool].sort((a, b) => time(b.createdAt) - time(a.createdAt)) });
  add({ id: 'favorites', title: 'Your favourites', kind: 'favorites', items: pool.filter(i => signals.thumbsUp.has(i.id)) });

  if (kind === 'movie') {
    const byCollection = new Map<string, T[]>();
    for (const i of pool) if (i.collection) (byCollection.get(i.collection) ?? byCollection.set(i.collection, []).get(i.collection)!).push(i);
    const weight = (l: T[]) => l.reduce((n, i) => n + Math.max(0, engagement(i)), 0);
    const best = [...byCollection.entries()].filter(([, l]) => l.length >= 2).sort((a, b) => weight(b[1]) - weight(a[1]) || b[1].length - a[1].length)[0];
    if (best) add({ id: `collection-${best[0].toLowerCase()}`, title: `More from ${best[0]}`, kind: 'collection', items: best[1] });
  }
  for (const s of genreShelves(pool, taste)) add(s, 3);
  return shelves;
}

export interface ArtistPlay { artistId: string | null; artist: string; plays: number; lastAt: string }

/** Which artists were played (first matching play row wins) and the taste vector that makes of them, plus favourites. */
function artistTaste<T extends ShelfItem>(artists: T[], plays: ArtistPlay[]) {
  const playOf = new Map<T, ArtistPlay>();
  for (const p of plays) {
    const a = artists.find(x => x.id === p.artistId) ?? artists.find(x => x.title.toLowerCase() === p.artist.toLowerCase());
    if (a && !playOf.has(a)) playOf.set(a, p);
  }
  const taste = tasteOf(artists, (a: T) => mediaFeatures({ genres: a.genres }), a => (playOf.has(a) ? 1 + Math.log(playOf.get(a)!.plays) : 0) + (a.favorite ? 2 : 0));
  return { taste, playOf };
}

/** The shelves for the music library, from what was played in the last 90 days and the favourites. */
export function buildArtistShelves<T extends ShelfItem>(artists: T[], plays: ArtistPlay[], limit = 20): MediaShelf<T>[] {
  const features = (a: T): Features => mediaFeatures({ genres: a.genres });
  const { taste, playOf } = artistTaste(artists, plays);
  const pool = artists.filter(a => a.status === 'available');
  const shelves: MediaShelf<T>[] = [];
  const add = (shelf: MediaShelf<T>, minimum = 1) => { if (shelf.items.length >= minimum) shelves.push({ ...shelf, items: shelf.items.slice(0, limit) }); };
  const played = pool.filter(a => playOf.has(a));
  add({ id: 'top', title: 'Your most played', kind: 'top', items: [...played].sort((a, b) => playOf.get(b)!.plays - playOf.get(a)!.plays) });
  if (taste.size) {
    add({ id: 'for-you', title: 'For you', kind: 'forYou', items: pool.filter(a => !playOf.has(a)).map(a => ({ a, s: similarity(taste, features(a)) })).filter(x => x.s > FOR_YOU_MIN).sort((a, b) => b.s - a.s).map(x => x.a) });
    const anchor = [...played].sort((a, b) => time(playOf.get(b)!.lastAt) - time(playOf.get(a)!.lastAt))[0];
    if (anchor) {
      const like = features(anchor);
      add({ id: `because-${anchor.id}`, title: `Because you listened to ${anchor.title}`, kind: 'because', items: pool.filter(a => a !== anchor).map(a => ({ a, s: similarity(like, features(a)) })).filter(x => x.s > BECAUSE_MIN).sort((a, b) => b.s - a.s).map(x => x.a) });
    }
  }
  add({ id: 'recent', title: 'Recently added', kind: 'recent', items: [...pool].sort((a, b) => time(b.createdAt) - time(a.createdAt)) });
  add({ id: 'favorites', title: 'Your favourites', kind: 'favorites', items: pool.filter(a => a.favorite) });
  for (const s of genreShelves(pool, taste)) add(s, 3);
  return shelves;
}

/** Why a library title is on a shelf's For you row: the shelf's own taste vector and the titles it came from. */
export function explainShelfItem<T extends ShelfItem>(kind: 'movie' | 'series', items: T[], signals: MediaSignals, id: string): Explanation | null {
  const item = items.find(i => i.id === id);
  if (!item) return null;
  const { engagement } = engagementOf<T>(kind, signals);
  const at = (i: T) => Math.max(time(signals.progress.get(i.id)?.at), time(signals.finished.get(i.id)));
  const anchors = items.filter(i => i.id !== id && engagement(i) >= 1).sort((a, b) => at(b) - at(a)).map(i => ({ title: i.title, features: mediaFeatures(i), at: at(i) }));
  return explain(tasteOf(items, mediaFeatures, engagement), mediaFeatures(item), anchors);
}

/** The same for a music library, from the artists played and favourited. */
export function explainArtist<T extends ShelfItem>(artists: T[], plays: ArtistPlay[], id: string): Explanation | null {
  const artist = artists.find(a => a.id === id);
  if (!artist) return null;
  const { taste, playOf } = artistTaste(artists, plays);
  const anchors = artists.filter(a => a.id !== id && playOf.has(a)).sort((a, b) => time(playOf.get(b)!.lastAt) - time(playOf.get(a)!.lastAt)).map(a => ({ title: a.title, features: mediaFeatures({ genres: a.genres }), at: time(playOf.get(a)!.lastAt) }));
  return explain(taste, mediaFeatures({ genres: artist.genres }), anchors, 'listened');
}
