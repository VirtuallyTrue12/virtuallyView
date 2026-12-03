import { similarity, tasteOf, type Features } from './taste.js';
import { mediaFeatures } from './media-shelves.js';
import { blendWeights, homeLanguage, NO_TUNING, popularityTerm, tuningBonus, type Tuning } from './taste-tuning.js';

// Discover's ranking: titles that are not in the library yet, ordered by one profile's taste. Pure: the route reads the
// database and the sources and passes everything in, so every rule here is tested directly.

export interface DiscoverCandidate {
  /** Stable id inside Discover, such as "movie:603". */
  key: string;
  /** Other ids the same title may be known by (library or request ids), so it is never suggested twice. */
  alt?: string[];
  title: string;
  year?: number;
  genres: string[];
  language?: string;
  studio?: string;
  collection?: string;
  /** Network or web channel of a show. */
  network?: string;
  /** "Scripted", "Reality" and so on (shows). */
  type?: string;
  /** 0 to 10, when the source has one. */
  rating?: number;
  /** 0 to 1, the source's own popularity. */
  popularity: number;
  /** Age rating such as PG-13, when the source has one. */
  certification?: string;
}

export interface Anchor { title: string; features: Features; at: number }
export interface DiscoverRow<T> { id: string; title: string; kind: 'forYou' | 'because' | 'popular' | 'genre' | 'list'; items: Array<T & { reason: string }> }
export interface DiscoverInput {
  /** Taste vector from library engagement, requests (positive) and not-interested titles (negative). */
  taste: Features;
  /** Titles this profile engaged with, newest first: the "Because you watched" rows are built from them. */
  anchors: Anchor[];
  /** Library, requested and not-interested ids: never suggested. */
  exclude: Set<string>;
  limit?: number;
  /** This profile's Tune my suggestions sliders; missing means centred. */
  tuning?: Tuning;
  /** The current year, so a test is not tied to the clock. */
  thisYear?: number;
}

export const MIN_SIMILARITY = 0.05;
const BECAUSE_MIN = 0.1;
const REASON_MIN = 0.25;
const PER_COLLECTION = 2;
/** No more than this share of one row may come from the same first genre. */
const GENRE_SHARE = 0.4;
const MIN_GENRE_ROW = 4;

export function discoverFeatures(c: Partial<Pick<DiscoverCandidate, 'genres' | 'year' | 'language' | 'studio' | 'collection' | 'network' | 'type'>>): Features {
  const f = mediaFeatures({ genres: c.genres, collection: c.collection, studio: c.studio ?? c.network, year: c.year });
  if (c.language) f.set(`l:${c.language.toLowerCase()}`, 0.3);
  if (c.type) f.set(`t:${c.type.toLowerCase()}`, 0.3);
  return f;
}

/** The taste vector: each entry's features times its weight (positive: wanted, negative: not interested). */
export const discoverTaste = (entries: Array<{ features: Features; weight: number }>): Features =>
  tasteOf(entries, e => e.features, e => e.weight);

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** How good the title is on its own: rating (5 to 9 mapped to 0 to 1) and popularity. */
export const quality = (c: Pick<DiscoverCandidate, 'rating' | 'popularity'>, t: Tuning = NO_TUNING): number => {
  const popularity = blendWeights(t).popularity;
  return (1 - popularity) * (c.rating ? clamp01((c.rating - 5) / 4) : 0.5) + popularity * popularityTerm(clamp01(c.popularity), t);
};

/** Taste similarity blended with quality, so a close match that nobody rates does not top the list. */
export const blend = (sim: number, c: Pick<DiscoverCandidate, 'rating' | 'popularity'>, t: Tuning = NO_TUNING): number => {
  const taste = blendWeights(t).taste;
  return taste * sim + (1 - taste) * quality(c, t);
};

/** The score Discover ranks by: the blend, moved by the Newer/Classics and Home/World sliders. */
export const score = (sim: number, c: Pick<DiscoverCandidate, 'rating' | 'popularity' | 'year' | 'language'>, t: Tuning, home: string, thisYear?: number): number =>
  blend(sim, c, t) + tuningBonus(t, c, home, thisYear);

/** Best first, but at most two from one collection and no genre filling the whole row. */
export function withVariety<T extends DiscoverCandidate>(sorted: T[], limit: number): T[] {
  const perCollection = new Map<string, number>();
  const perGenre = new Map<string, number>();
  const genreCap = Math.max(2, Math.ceil(limit * GENRE_SHARE));
  const out: T[] = [];
  for (const c of sorted) {
    if (out.length >= limit) break;
    const collection = c.collection?.toLowerCase();
    const genre = c.genres[0]?.toLowerCase();
    if (collection && (perCollection.get(collection) ?? 0) >= PER_COLLECTION) continue;
    if (genre && (perGenre.get(genre) ?? 0) >= genreCap) continue;
    if (collection) perCollection.set(collection, (perCollection.get(collection) ?? 0) + 1);
    if (genre) perGenre.set(genre, (perGenre.get(genre) ?? 0) + 1);
    out.push(c);
  }
  return out;
}

const titled = (t: string) => t.replace(/\b\p{L}/gu, c => c.toUpperCase());

/** The rows for a Movies or TV shows tab. */
/** The candidates not excluded, each title once even when it is known by several ids. */
function freshPool<T extends DiscoverCandidate>(candidates: T[], exclude: Set<string>): T[] {
  const seen = new Set<string>();
  return candidates.filter(c => {
    const ids = [c.key, ...(c.alt ?? [])];
    if (ids.some(id => exclude.has(id) || seen.has(id))) return false;
    for (const id of ids) seen.add(id);
    return true;
  });
}

export function buildDiscoverRows<T extends DiscoverCandidate>(candidates: T[], input: DiscoverInput, verb: 'watched' | 'listened' = 'watched'): Array<DiscoverRow<T>> {
  const limit = input.limit ?? 20;
  const pool = freshPool(candidates, input.exclude);
  const tuning = input.tuning ?? NO_TUNING;
  const home = homeLanguage(input.taste);
  const rank = (s: number, c: T) => score(s, c, tuning, home, input.thisYear);
  const features = new Map(pool.map(c => [c.key, discoverFeatures(c)]));
  const sim = (c: T) => similarity(input.taste, features.get(c.key)!);
  const rows: Array<DiscoverRow<T>> = [];
  const add = (id: string, title: string, kind: DiscoverRow<T>['kind'], items: T[], reason: (c: T) => string, minimum = 1) => {
    if (items.length >= minimum) rows.push({ id, title, kind, items: items.slice(0, limit).map(c => ({ ...c, reason: reason(c) })) });
  };
  const anchors = input.anchors.slice(0, 5);
  const because = (c: T) => {
    const best = anchors.map(a => ({ a, s: similarity(a.features, features.get(c.key)!) })).sort((x, y) => y.s - x.s)[0];
    return best && best.s >= REASON_MIN ? `Because you ${verb} ${best.a.title}` : 'Matches your taste';
  };
  const byPopularity = [...pool].sort((a, b) => b.popularity - a.popularity);

  if (input.taste.size) {
    const scored = pool.map(c => ({ c, s: sim(c) })).filter(x => x.s > MIN_SIMILARITY).sort((a, b) => rank(b.s, b.c) - rank(a.s, a.c)).map(x => x.c);
    add('for-you', 'For you', 'forYou', withVariety(scored, limit), because);
    for (const a of anchors.slice(0, 2)) {
      const near = pool.map(c => ({ c, s: similarity(a.features, features.get(c.key)!) })).filter(x => x.s > BECAUSE_MIN).sort((x, y) => y.s - x.s || quality(y.c) - quality(x.c)).map(x => x.c);
      add(`because-${a.title.toLowerCase()}`, `Because you ${verb} ${a.title}`, 'because', near, () => `Because you ${verb} ${a.title}`);
    }
  }
  add('popular', 'Popular now', 'popular', withVariety(byPopularity, limit), () => 'Popular now');
  // The two genres this profile likes most, each with the best titles in it.
  const liked = [...input.taste].filter(([k, v]) => k.startsWith('g:') && v > 0).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k.slice(2));
  for (const g of liked) {
    // Titles already in For you go to the back, so the row does not open with the same posters again.
    const shown = new Set(rows.find(r => r.id === 'for-you')?.items.map(c => c.key));
    const inGenre = pool.filter(c => c.genres.some(x => x.toLowerCase() === g))
      .sort((a, b) => Number(shown.has(a.key)) - Number(shown.has(b.key)) || rank(sim(b), b) - rank(sim(a), a));
    add(`genre-${g}`, `More ${titled(g)}`, 'genre', withVariety(inGenre, limit), () => `Because you like ${titled(g)}`, MIN_GENRE_ROW);
  }
  return rows;
}

// ---------- Movie night ----------

export interface Taster { name: string; taste: Features; tuning?: Tuning }

/** Who a title suits: a profile whose taste is at least this close to it. */
const SUITS_MIN = 0.1;
// Weakest link counts most, the group's average the rest (see groupScore).
const WEAKEST = 0.7;

/**
 * One title's score for a group. Each person's own score is their taste similarity blended with quality (and their
 * sliders), as in Discover. The group score is 0.7 x the lowest of those plus 0.3 x their average: a plain minimum
 * would ignore everyone else once one person is unmoved, so the average breaks ties, while a one-sided favourite
 * (loved by one, flat for another) still loses to a title both are fairly happy with.
 */
export function groupScore(scores: number[]): number {
  return WEAKEST * Math.min(...scores) + (1 - WEAKEST) * (scores.reduce((a, b) => a + b, 0) / scores.length);
}

const joinNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * Titles ranked for several profiles at once. Anything in `exclude` (the union of every picked profile's library,
 * requests and Not interested titles) or refused by `allowed` (the youngest profile's age limit) is left out.
 */
export function rankGroup<T extends DiscoverCandidate>(candidates: T[], tasters: Taster[], opts: { exclude?: Set<string>; allowed?: (c: T) => boolean; limit?: number; thisYear?: number } = {}): Array<T & { reason: string }> {
  const limit = opts.limit ?? 20;
  const pool = freshPool(candidates, opts.exclude ?? new Set()).filter(c => opts.allowed?.(c) ?? true);
  const homes = tasters.map(t => homeLanguage(t.taste));
  const ranked = pool.map(c => {
    const features = discoverFeatures(c);
    const sims = tasters.map(t => similarity(t.taste, features));
    const own = sims.map((s, i) => score(s, c, tasters[i]!.tuning ?? NO_TUNING, homes[i]!, opts.thisYear));
    const suits = tasters.filter((_, i) => sims[i]! >= SUITS_MIN).map(t => t.name);
    const reason = suits.length ? `Great for ${joinNames(suits)}` : `A safe pick for ${joinNames(tasters.map(t => t.name))}`;
    return { c: { ...c, reason }, s: groupScore(own) };
  }).sort((a, b) => b.s - a.s).map(x => x.c);
  return withVariety(ranked, limit);
}

// ---------- Why this? ----------

export interface Explanation {
  reason: string;
  /** What matched, in words (up to 3). */
  matched: string[];
  /** Titles of the viewer's that those features came from (up to 3). */
  from: string[];
  /** How the score splits: the viewer's taste against how well liked and popular the title is. Sums to 100. */
  tastePct: number;
  popularityPct: number;
}

/** A taste feature in plain words ("g:science fiction" becomes "Science fiction", "d:1990" becomes "1990s"). */
export function featureWords(key: string): string {
  const name = titled(key.slice(key.indexOf(':') + 1));
  switch (key.slice(0, key.indexOf(':'))) {
    case 'd': return `${name}s`;
    case 'st': return `From ${name}`;
    case 'c': return `${name} collection`;
    case 't': return `${name} shows`;
    default: return name;
  }
}

/**
 * Why a title is suggested, from the same vectors as the ranking. `mix` is the taste/quality blend the ranking used
 * (the library shelves rank by taste alone, so they leave it out).
 */
export function explain(taste: Features, features: Features, anchors: Anchor[], verb: 'watched' | 'listened' = 'watched', mix?: { tasteShare: number; quality: number }): Explanation {
  const matched = [...features].map(([k, v]) => [k, (taste.get(k) ?? 0) * v] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => featureWords(k));
  const near = anchors.map(a => ({ a, s: similarity(a.features, features) })).filter(x => x.s > 0).sort((x, y) => y.s - x.s);
  const best = near[0];
  const sim = taste.size ? Math.max(0, similarity(taste, features)) : 0;
  const tasteWeight = mix ? mix.tasteShare * sim : sim;
  const total = tasteWeight + (mix ? (1 - mix.tasteShare) * mix.quality : 0);
  const tastePct = total > 0 ? Math.round((100 * tasteWeight) / total) : 0;
  return {
    reason: best && best.s >= REASON_MIN ? `Because you ${verb} ${best.a.title}` : taste.size ? 'Matches your taste' : 'Popular now',
    matched, from: near.slice(0, 3).map(x => x.a.title), tastePct, popularityPct: 100 - tastePct
  };
}

// ---------- Music ----------

export interface ArtistCandidate { key: string; alt?: string[]; name: string; popularity?: number }
export interface TopArtist<T extends ArtistCandidate> {
  name: string;
  /** Play count with a recency decay (see playWeight), plus a bonus for a favourite. */
  weight: number;
  at: number;
  /** Deezer's related artists for this one, closest first. */
  related: T[];
}

/** One play's weight: halves every 30 days, so what is played now counts more than what was played months ago. */
export const playWeight = (playedAt: number, now = Date.now()): number => 0.5 ** (Math.max(0, now - playedAt) / (30 * 86_400_000));

/** The rows for the Music tab: related artists scored from every favourite, the closest ones of the latest favourites, and the chart. */
export function buildArtistRows<T extends ArtistCandidate>(top: Array<TopArtist<T>>, chart: T[], exclude: Set<string>, limit = 20): Array<DiscoverRow<T>> {
  const own = new Set(top.map(t => `name:${t.name.toLowerCase()}`));
  const allowed = (c: T) => ![c.key, ...(c.alt ?? [])].some(id => exclude.has(id) || own.has(id));
  const scores = new Map<string, { item: T; score: number; from: Map<string, number> }>();
  for (const t of top) {
    t.related.forEach((r, i) => {
      if (!allowed(r)) return;
      // Higher in Deezer's list counts for more; every favourite an artist is related to adds up.
      const w = t.weight * (0.3 + 0.7 * (t.related.length - i) / t.related.length);
      const e = scores.get(r.key) ?? { item: r, score: 0, from: new Map<string, number>() };
      e.score += w;
      e.from.set(t.name, (e.from.get(t.name) ?? 0) + w);
      scores.set(r.key, e);
    });
  }
  const rows: Array<DiscoverRow<T>> = [];
  const add = (id: string, title: string, kind: DiscoverRow<T>['kind'], items: Array<T & { reason: string }>, minimum = 1) => {
    if (items.length >= minimum) rows.push({ id, title, kind, items: items.slice(0, limit) });
  };
  const forYou = [...scores.values()].sort((a, b) => b.score - a.score).map(e => ({
    ...e.item, reason: `Like ${[...e.from].sort((a, b) => b[1] - a[1]).slice(0, 2).map(f => f[0]).join(' and ')}`
  }));
  add('for-you', 'For you', 'forYou', forYou);
  for (const t of [...top].sort((a, b) => b.at - a.at).slice(0, 2)) {
    add(`because-${t.name.toLowerCase()}`, `Because you listen to ${t.name}`, 'because', t.related.filter(allowed).map(r => ({ ...r, reason: `Because you listen to ${t.name}` })));
  }
  const popular = chart.filter(allowed).map(c => ({ ...c, reason: 'Popular now' }));
  add('popular', 'Trending', 'popular', popular);
  return rows;
}
