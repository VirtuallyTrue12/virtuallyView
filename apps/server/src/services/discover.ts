import type { Media } from '@virtuallyview/types';
import type { LidarrAdapter, RadarrAdapter, SonarrAdapter, DiscoverMovie } from '@virtuallyview/integrations';
import { all, run } from '../db/app-db.js';
import { getAdapter } from './registry.js';
import { getRequests, type RequestItem } from './requests.js';
import { currentUserId } from './user-context.js';
import { engagementOf } from './media-shelves.js';
import { watchSignals } from './watch-signals.js';
import { flagsForLibrary } from './user-flags.js';
import { normalizeArtist } from './music-videos.js';
import { findTrailer } from './trailers.js';
import { blendWeights } from './taste-tuning.js';
import { getTuning } from './tuning-store.js';
import { buildArtistRows, buildDiscoverRows, discoverFeatures, discoverTaste, explain, playWeight, quality, type DiscoverCandidate, type DiscoverRow, type Explanation, type TopArtist } from './discover-rank.js';
import { loadSchedule, startTvCrawl, tvDetails, tvPoster, tvPool, tvPremieres, type TvRow } from './discover-tvmaze.js';
import { isOut, isSaved, outLabel, removeTitle, saveTitle, savedTitles } from './watchlist.js';
import type { ReleaseDates } from './release-check.js';
import { artistDetails, chartArtists, deezerId, relatedArtists, topTracks, type DiscoverArtist } from './discover-music.js';

// Discover for one profile: reads the library, requests, watch history and the sources, then hands the ranking to
// discover-rank.ts. A source that is down leaves its rows empty with a plain sentence, never an error.

export type DiscoverKind = 'movie' | 'series' | 'artist';
export const isKind = (v: string): v is DiscoverKind => v === 'movie' || v === 'series' || v === 'artist';

/** What a card in a Discover row carries; MediaRail and MediaCard draw it like a library title. */
export interface DiscoverCard {
  id: string;
  type: DiscoverKind;
  title: string;
  year?: number;
  artwork: { poster?: string };
  reason: string;
  href: string;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
export const titleKey = (title: string, year?: number) => `title:${norm(title)}:${year ?? ''}`;
const REQUEST_WEIGHT = 2;
// A saved title counts as half a request: wanted, but not yet asked for.
const SAVE_WEIGHT = 1;
const DISMISS_WEIGHT = -3;

interface Meta { genres?: string[]; year?: number; language?: string; studio?: string; collection?: string; network?: string; type?: string; name?: string }

const dismissedRows = () => all<{ media_key: string; meta: string }>('SELECT media_key, meta FROM discover_dismissed WHERE user_id = ?', currentUserId());

/** Requests that are still wanted by anyone in the house: not suggested again. */
const liveRequests = (kind: DiscoverKind): RequestItem[] => getRequests().filter(r => r.mediaType === kind && r.status !== 'cancelled' && r.status !== 'failed');

const requestKeys = (r: RequestItem): string[] =>
  r.mediaType === 'artist' ? [`name:${normalizeArtist(r.title)}`]
    : [titleKey(r.title, r.year), titleKey(r.title), ...(r.selectedProviderId ? [`${r.mediaType === 'movie' ? 'tmdb' : 'tvdb'}:${r.selectedProviderId}`] : [])];

/** The request already made for a title, so the page shows its state instead of a second Request button. */
export function requestFor(kind: DiscoverKind, keys: string[]): RequestItem | undefined {
  const wanted = new Set(keys);
  return liveRequests(kind).find(r => requestKeys(r).some(k => wanted.has(k)));
}

async function libraryItems(key: 'radarr' | 'sonarr' | 'lidarr'): Promise<Media[]> {
  try { return await getAdapter<RadarrAdapter | SonarrAdapter | LidarrAdapter>(key).getItems(); } catch { return []; }
}

const metaOf = (i: Media & { studio?: string; language?: string }) => ({ genres: i.genres ?? [], year: i.year, collection: i.collection, studio: i.studio, language: i.language });

// ---------- Movies and TV shows ----------

export type VideoCandidate = DiscoverCandidate & { poster?: string; kind: 'movie' | 'series' };

export const movieCandidate = (m: DiscoverMovie): VideoCandidate => ({
  key: `movie:${m.tmdbId}`, alt: [`tmdb:${m.tmdbId}`, titleKey(m.title, m.year)], kind: 'movie', title: m.title, ...(m.year ? { year: m.year } : {}),
  genres: m.genres, ...(m.language ? { language: m.language } : {}), ...(m.studio ? { studio: m.studio } : {}), ...(m.collection ? { collection: m.collection } : {}),
  ...(m.rating ? { rating: m.rating } : {}), ...(m.certification ? { certification: m.certification } : {}),
  // TMDB popularity is open ended: a log scale, with a nudge for what Radarr marks trending or popular.
  popularity: Math.min(1, Math.log10(1 + m.popularity) / 2 + (m.isTrending ? 0.1 : 0) + (m.isPopular ? 0.05 : 0)),
  ...(m.poster ? { poster: m.poster } : {})
});

export const showCandidate = (s: TvRow): VideoCandidate => ({
  key: `series:${s.id}`, alt: [...(s.tvdb ? [`tvdb:${s.tvdb}`] : []), titleKey(s.name, s.year)], kind: 'series', title: s.name, ...(s.year ? { year: s.year } : {}),
  genres: s.genres, ...(s.language ? { language: s.language } : {}), ...(s.network ? { network: s.network } : {}), ...(s.type ? { type: s.type } : {}),
  ...(s.rating ? { rating: s.rating } : {}), popularity: s.weight / 100, ...(tvPoster(s) ? { poster: tvPoster(s)! } : {})
});

const toCard = (c: VideoCandidate & { reason: string }): DiscoverCard => ({
  id: c.key, type: c.kind, title: c.title, ...(c.year ? { year: c.year } : {}), artwork: { ...(c.poster ? { poster: c.poster } : {}) },
  reason: c.reason, href: `/discover/${c.key.replace(':', '/')}`
});

export interface DiscoverRows { rows: Array<Omit<DiscoverRow<DiscoverCard>, 'items'> & { items: DiscoverCard[] }>; notice?: string }

let movieDownUntil = 0;

export async function videoCandidates(kind: 'movie' | 'series'): Promise<{ candidates: VideoCandidate[]; notice?: string }> {
  if (kind === 'movie') {
    const down = { candidates: [], notice: 'Movie suggestions are not available right now: Radarr could not build its discover list. Try again in a few minutes.' };
    // A failed build can take most of a minute: do not make the next visit wait for it again.
    if (Date.now() < movieDownUntil) return down;
    try {
      return { candidates: (await getAdapter<RadarrAdapter>('radarr').discoverMovies()).filter(m => !m.isExcluded).map(movieCandidate) };
    } catch { movieDownUntil = Date.now() + 2 * 60_000; return down; }
  }
  if (!tvPool().length) await loadSchedule();
  const candidates = tvPool().map(showCandidate);
  return candidates.length ? { candidates } : { candidates, notice: 'TV suggestions are still being gathered. Check back in a few minutes.' };
}

/** What one profile's taste, library and hidden titles say about a list of candidates. */
export async function tasteContext(kind: 'movie' | 'series', candidates: VideoCandidate[]) {
  const library = (await libraryItems(kind === 'movie' ? 'radarr' : 'sonarr')) as Array<Media & { studio?: string; language?: string }>;
  const { engagement } = engagementOf<Media>(kind, watchSignals());
  const meta = (i: Media) => metaOf(i as Media & { studio?: string });

  const exclude = new Set<string>();
  for (const i of library) {
    const m = i.provider?.metadata ?? {};
    for (const k of kind === 'movie' ? [`movie:${m.tmdbId}`, `tmdb:${m.tmdbId}`] : [`series:${m.tvMazeId}`, `tvdb:${m.tvdbId}`]) exclude.add(k);
    exclude.add(titleKey(i.title, i.year));
  }
  const requested = liveRequests(kind);
  for (const r of requested) for (const k of requestKeys(r)) exclude.add(k);
  const dismissed = dismissedRows().filter(r => r.media_key.startsWith(`${kind}:`));
  for (const d of dismissed) exclude.add(d.media_key);
  // Saved titles are on My list already.
  const saved = savedTitles(kind);
  for (const t of saved) exclude.add(t.key);

  const engaged = library.map(i => ({ i, w: engagement(i) })).filter(x => x.w !== 0);
  const mine = new Set(requested.filter(r => r.requesterId === currentUserId()).flatMap(requestKeys));
  const wanted = candidates.filter(c => [c.key, ...(c.alt ?? [])].some(k => mine.has(k)));
  const taste = discoverTaste([
    ...engaged.map(x => ({ features: discoverFeatures(meta(x.i)), weight: x.w })),
    ...wanted.map(c => ({ features: discoverFeatures(c), weight: REQUEST_WEIGHT })),
    ...saved.map(t => ({ features: discoverFeatures(t.meta), weight: SAVE_WEIGHT })),
    ...dismissed.map(d => ({ features: discoverFeatures(JSON.parse(d.meta) as Meta), weight: DISMISS_WEIGHT }))
  ]);
  const signals = watchSignals();
  const at = (i: Media) => Math.max(Date.parse(signals.progress.get(i.id)?.at ?? '') || 0, Date.parse(signals.finished.get(i.id) ?? '') || 0);
  const anchors = engaged.filter(x => x.w >= 1).sort((a, b) => at(b.i) - at(a.i)).map(x => ({ title: x.i.title, features: discoverFeatures(meta(x.i)), at: at(x.i) }));
  return { library, engaged, exclude, taste, anchors };
}

/** This profile's saved titles of one kind (all kinds when omitted), as cards for My list rows. */
export const myListCards = (kind?: 'movie' | 'series', now = Date.now()): DiscoverCard[] => savedTitles(kind).map(t => ({
  id: t.key, type: t.kind, title: t.title, ...(t.year ? { year: t.year } : {}), artwork: { ...(t.poster ? { poster: t.poster } : {}) },
  reason: outLabel(t, now), href: `/discover/${t.key.replace(':', '/')}`
}));

async function videoRows(kind: 'movie' | 'series'): Promise<DiscoverRows> {
  const { candidates, notice } = await videoCandidates(kind);
  const list = myListCards(kind);
  const mine = list.length ? [{ id: 'my-list', title: 'My list', kind: 'list' as const, items: list.map(c => ({ ...c })) }] : [];
  if (!candidates.length) return { rows: mine, ...(notice ? { notice } : {}) };
  const { exclude, taste, anchors } = await tasteContext(kind, candidates);
  const rows = buildDiscoverRows(candidates, { taste, anchors, exclude, tuning: getTuning() });
  return { rows: [...mine, ...rows.map(r => ({ ...r, items: r.items.map(toCard) }))], ...(notice ? { notice } : {}) };
}

// ---------- Music ----------

const toArtistCard = (a: DiscoverArtist & { reason: string }): DiscoverCard => ({
  id: a.key, type: 'artist', title: a.name, artwork: { ...(a.poster ? { poster: a.poster } : {}) }, reason: a.reason, href: `/discover/${a.key.replace(':', '/')}`
});

/** What this profile plays, and the related artists Deezer suggests for it (never artists already in the library or hidden). */
export async function artistInputs(): Promise<{ top: Array<TopArtist<DiscoverArtist>>; exclude: Set<string> }> {
  const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
  const weights = new Map<string, { name: string; weight: number; at: number }>();
  const add = (name: string, weight: number, at: number) => {
    const k = normalizeArtist(name);
    if (!k) return;
    const e = weights.get(k) ?? { name, weight: 0, at: 0 };
    weights.set(k, { name: e.name, weight: e.weight + weight, at: Math.max(e.at, at) });
  };
  for (const p of all<{ artist: string; played_at: string }>(`SELECT artist, played_at FROM music_plays WHERE user_id = ? AND played_at >= ? AND artist <> ''`, currentUserId(), since)) {
    add(p.artist, playWeight(Date.parse(p.played_at)), Date.parse(p.played_at));
  }
  const library = await libraryItems('lidarr');
  const flags = flagsForLibrary('artist', library.map(i => i.id));
  for (const i of library) if (flags.get(i.id)?.favorite) add(i.title, 2, 0);
  for (const r of getRequests()) if (r.mediaType === 'artist' && r.requesterId === currentUserId() && r.status !== 'cancelled' && r.status !== 'failed') add(r.title, REQUEST_WEIGHT, Date.parse(r.createdAt));

  const exclude = new Set<string>(library.map(i => `name:${normalizeArtist(i.title)}`));
  for (const r of liveRequests('artist')) for (const k of requestKeys(r)) exclude.add(k);
  for (const d of dismissedRows().filter(r => r.media_key.startsWith('artist:'))) { exclude.add(d.media_key); const n = (JSON.parse(d.meta) as Meta).name; if (n) exclude.add(`name:${normalizeArtist(n)}`); }

  const favourites = [...weights.values()].sort((a, b) => b.weight - a.weight).slice(0, 8);
  const top: Array<TopArtist<DiscoverArtist>> = (await Promise.all(favourites.map(async f => {
    const id = await deezerId(f.name).catch(() => null);
    return { name: f.name, weight: f.weight, at: f.at, related: id ? await relatedArtists(id) : [] };
  }))).filter(t => t.related.length > 0);
  return { top, exclude };
}

async function artistRows(): Promise<DiscoverRows> {
  const { top, exclude } = await artistInputs();
  const chart = await chartArtists().catch(() => []);
  if (!top.length && !chart.length) return { rows: [], notice: 'Music suggestions come from Deezer, which is not reachable right now.' };
  return { rows: buildArtistRows(top, chart, exclude).map(r => ({ ...r, items: r.items.map(toArtistCard) })) };
}

export function discoverRows(kind: DiscoverKind): Promise<DiscoverRows> {
  return kind === 'artist' ? artistRows() : videoRows(kind);
}

/** Why a Discover title is suggested to this profile. Null when it is not on offer any more. */
export async function whyThis(kind: DiscoverKind, rawId: string): Promise<Explanation | null> {
  const key = `${kind}:${Number(rawId)}`;
  if (kind === 'artist') {
    const { top } = await artistInputs();
    const from = top.filter(t => t.related.some(r => r.key === key)).sort((a, b) => b.weight - a.weight).slice(0, 3).map(t => t.name);
    return { reason: from.length ? `Like ${from.join(' and ')}` : 'Popular now', matched: [], from, tastePct: from.length ? 100 : 0, popularityPct: from.length ? 0 : 100 };
  }
  const { candidates } = await videoCandidates(kind);
  const c = candidates.find(x => x.key === key);
  if (!c) return null;
  const { taste, anchors } = await tasteContext(kind, candidates);
  const tuning = getTuning();
  return explain(taste, discoverFeatures(c), anchors, 'watched', { tasteShare: blendWeights(tuning).taste, quality: quality(c, tuning) });
}

// ---------- Details ----------

export interface DiscoverDetails {
  id: string;
  kind: DiscoverKind;
  title: string;
  year?: number;
  overview?: string;
  genres: string[];
  poster?: string;
  backdrop?: string;
  rating?: number;
  runtime?: number;
  certification?: string;
  studio?: string;
  network?: string;
  language?: string;
  seasons?: number;
  status?: string;
  /** The id to request by: TMDB for films, TheTVDB for shows. */
  providerId?: string;
  /** A trailer the source already knows; the page asks for one when this is missing. */
  youtubeId?: string;
  tracks?: Awaited<ReturnType<typeof topTracks>>;
  albums?: Array<{ title: string; year?: number; date?: string; cover?: string }>;
  fans?: number;
  request?: { id: string; status: string };
  /** When it comes out: a film's dates, or the day a show premieres. */
  release?: ReleaseDates;
  premiere?: string;
  /** Not out yet, so it can be saved to My list; and whether it is saved by this profile. */
  upcoming?: boolean;
  saved?: boolean;
  hidden: boolean;
  /** What to store when this title is marked not interested. */
  meta: Meta;
}

export async function discoverDetails(kind: DiscoverKind, rawId: string): Promise<DiscoverDetails | null> {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const key = `${kind}:${id}`;
  const hidden = dismissedRows().some(d => d.media_key === key);
  const ask = (keys: string[]) => { const r = requestFor(kind, keys); return r ? { request: { id: r.id, status: r.status } } : {}; };
  if (kind === 'movie') {
    let list: DiscoverMovie[];
    try { list = await getAdapter<RadarrAdapter>('radarr').discoverMovies(); } catch { return null; }
    const m = list.find(x => x.tmdbId === id);
    if (!m) return null;
    const release: ReleaseDates = { ...(m.status ? { status: m.status } : {}), ...(m.inCinemas ? { inCinemas: m.inCinemas } : {}), ...(m.digitalRelease ? { digitalRelease: m.digitalRelease } : {}), ...(m.physicalRelease ? { physicalRelease: m.physicalRelease } : {}) };
    return {
      id: key, kind, title: m.title, ...(m.year ? { year: m.year } : {}), ...(m.overview ? { overview: m.overview } : {}), genres: m.genres,
      ...(m.poster ? { poster: m.poster } : {}), ...(m.backdrop ? { backdrop: m.backdrop } : {}), ...(m.rating ? { rating: m.rating } : {}),
      ...(m.runtime ? { runtime: m.runtime } : {}), ...(m.certification ? { certification: m.certification } : {}), ...(m.studio ? { studio: m.studio } : {}),
      ...(m.language ? { language: m.language } : {}), providerId: String(id), ...(m.youtubeTrailerId ? { youtubeId: m.youtubeTrailerId } : {}),
      ...ask([`tmdb:${id}`, titleKey(m.title, m.year)]), release, upcoming: !isOut({ kind, release }), saved: isSaved(key), hidden,
      meta: { genres: m.genres, year: m.year, language: m.language, studio: m.studio, collection: m.collection }
    };
  }
  if (kind === 'series') {
    const s = await tvDetails(id).catch(() => null);
    if (!s) return null;
    // The next premiere the schedule knows, else the show's first one when it is still ahead.
    const today = new Date().toISOString().slice(0, 10);
    const next = tvPremieres().filter(p => p.show.id === id).map(p => p.airdate).sort()[0] ?? (s.premiered && s.premiered >= today ? s.premiered : undefined);
    return {
      id: key, kind, title: s.name, ...(s.year ? { year: s.year } : {}), ...(s.overview ? { overview: s.overview } : {}), genres: s.genres,
      ...(tvPoster(s) ? { poster: tvPoster(s)! } : {}), ...(s.rating ? { rating: s.rating } : {}), ...(s.runtime ? { runtime: s.runtime } : {}),
      ...(s.network ? { network: s.network } : {}), ...(s.language ? { language: s.language } : {}), ...(s.seasons ? { seasons: s.seasons } : {}),
      ...(s.status ? { status: s.status } : {}), ...(s.tvdb ? { providerId: String(s.tvdb) } : {}),
      ...(next ? { premiere: next } : {}), upcoming: !!next && !isOut({ kind, release: {}, premiere: next }), saved: isSaved(key),
      ...ask([...(s.tvdb ? [`tvdb:${s.tvdb}`] : []), titleKey(s.name, s.year)]), hidden, meta: { genres: s.genres, year: s.year, language: s.language, network: s.network, type: s.type }
    };
  }
  const artist = await artistDetails(id);
  if (!artist) return null;
  const tracks = await topTracks(id, artist.name);
  return {
    id: key, kind, title: artist.name, genres: [], ...(artist.poster ? { poster: artist.poster } : {}), ...(artist.fans ? { fans: artist.fans } : {}),
    tracks, albums: artist.albums, ...ask([`name:${normalizeArtist(artist.name)}`]), hidden, meta: { name: artist.name }
  };
}

/** A trailer for a title (a music video for an artist), looked up on its own so the page does not wait for it. */
export async function discoverTrailer(kind: DiscoverKind, rawId: string): Promise<string | null> {
  const d = await discoverDetails(kind, rawId);
  if (!d) return null;
  if (d.youtubeId) return d.youtubeId;
  return findTrailer(kind, d.title, d.year, kind === 'movie' ? d.providerId : undefined);
}

// ---------- Not interested ----------

export async function dismiss(kind: DiscoverKind, rawId: string): Promise<boolean> {
  const d = await discoverDetails(kind, rawId);
  if (!d) return false;
  run('INSERT OR REPLACE INTO discover_dismissed (user_id, media_key, meta, created_at) VALUES (?, ?, ?, ?)', currentUserId(), d.id, JSON.stringify(d.meta), new Date().toISOString());
  return true;
}

/** Background work: the TV crawl, and Radarr's discover list kept warm (it can take most of a minute to build). */
export function startDiscover(): void {
  startTvCrawl();
  const warm = () => void getAdapter<RadarrAdapter>('radarr').discoverMovies().catch(() => undefined);
  setTimeout(warm, 45_000).unref();
  setInterval(warm, 3 * 3_600_000).unref();
}

// ---------- My list ----------

/** Saves a film or show that is not out yet; false when it is not in Discover or is already out (request it instead). */
export async function saveToList(kind: DiscoverKind, rawId: string): Promise<boolean> {
  const d = await discoverDetails(kind, rawId);
  if (!d || (d.kind !== 'movie' && d.kind !== 'series') || !d.upcoming) return false;
  saveTitle({
    key: d.id, kind: d.kind, title: d.title, ...(d.year ? { year: d.year } : {}), ...(d.poster ? { poster: d.poster } : {}), ...(d.providerId ? { providerId: d.providerId } : {}),
    release: d.release ?? {}, ...(d.premiere ? { premiere: d.premiere } : {}), meta: d.meta
  });
  return true;
}

export const removeFromList = (kind: DiscoverKind, rawId: string): void => removeTitle(`${kind}:${Number(rawId)}`);

export function undismiss(kind: DiscoverKind, rawId: string): void {
  run('DELETE FROM discover_dismissed WHERE user_id = ? AND media_key = ?', currentUserId(), `${kind}:${Number(rawId)}`);
}
