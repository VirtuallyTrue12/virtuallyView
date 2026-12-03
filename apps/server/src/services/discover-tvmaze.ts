import { all, get, run, transaction } from '../db/app-db.js';
import { outboundFetch } from './outbound.js';
import { artProxyUrl } from '@virtuallyview/integrations';

// TV candidates for Discover. TVmaze's show index has about 340 pages of 250 shows; one page is read every 30 seconds in the
// background and only shows worth suggesting are kept, so a request never waits on it. Until the crawl has finished, what is
// stored plus the shows airing now (the full schedule) are enough for Discover to work on day one.

const API = 'https://api.tvmaze.com';
const UA = { 'User-Agent': 'virtuallyView/1.0 (self-hosted media manager)' };

/** A show is kept when TVmaze's popularity weight is at least this and viewers rate it at least RATING_FLOOR. */
export const WEIGHT_FLOOR = 80;
export const RATING_FLOOR = 7;
const CRAWL_EVERY_MS = 30_000;
const RECRAWL_AFTER_MS = 30 * 86_400_000;
const SCHEDULE_EVERY_MS = 7 * 86_400_000;

export interface TvRow {
  id: number;
  name: string;
  year?: number;
  genres: string[];
  language?: string;
  network?: string;
  type?: string;
  rating?: number;
  weight: number;
  poster?: string;
  tvdb?: number;
  imdb?: string;
}

/** Plain text from TVmaze's HTML summaries. */
export const stripHtml = (html: string | null | undefined): string =>
  (html ?? '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** One TVmaze show as a compact row. Missing fields are fine; a show with no id or name is skipped. */
export function parseTvmazeShow(raw: any): TvRow | null {
  if (!raw || !Number.isInteger(raw.id) || typeof raw.name !== 'string' || !raw.name) return null;
  const year = Number(String(raw.premiered ?? '').slice(0, 4)) || undefined;
  const image: string | undefined = raw.image?.medium ?? raw.image?.original;
  const network = raw.network?.name ?? raw.webChannel?.name;
  return {
    id: raw.id, name: raw.name,
    ...(year ? { year } : {}),
    genres: Array.isArray(raw.genres) ? raw.genres.filter((g: unknown) => typeof g === 'string') : [],
    ...(raw.language ? { language: raw.language } : {}),
    ...(network ? { network } : {}),
    ...(raw.type ? { type: raw.type } : {}),
    ...(typeof raw.rating?.average === 'number' ? { rating: raw.rating.average } : {}),
    weight: Number(raw.weight) || 0,
    ...(image ? { poster: image.replace(/^http:/, 'https:') } : {}),
    ...(Number.isInteger(raw.externals?.thetvdb) ? { tvdb: raw.externals.thetvdb } : {}),
    ...(raw.externals?.imdb ? { imdb: raw.externals.imdb } : {})
  };
}

export const worthSuggesting = (r: TvRow): boolean => r.weight >= WEIGHT_FLOOR && (r.rating ?? 0) >= RATING_FLOOR;

function store(rows: TvRow[]): void {
  transaction(() => {
    for (const r of rows.filter(worthSuggesting)) {
      run(
        `INSERT OR REPLACE INTO discover_tv_pool (id, name, year, genres, language, network, type, rating, weight, poster, tvdb, imdb)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.id, r.name, r.year ?? null, JSON.stringify(r.genres), r.language ?? null, r.network ?? null, r.type ?? null,
        r.rating ?? null, r.weight, r.poster ?? null, r.tvdb ?? null, r.imdb ?? null
      );
    }
  });
}

interface PoolRow { id: number; name: string; year: number | null; genres: string; language: string | null; network: string | null; type: string | null; rating: number | null; weight: number; poster: string | null; tvdb: number | null; imdb: string | null }

/** Everything stored so far. */
export function tvPool(): TvRow[] {
  return all<PoolRow>('SELECT * FROM discover_tv_pool').map(r => ({
    id: r.id, name: r.name, genres: JSON.parse(r.genres) as string[], weight: r.weight,
    ...(r.year ? { year: r.year } : {}), ...(r.language ? { language: r.language } : {}), ...(r.network ? { network: r.network } : {}),
    ...(r.type ? { type: r.type } : {}), ...(r.rating != null ? { rating: r.rating } : {}), ...(r.poster ? { poster: r.poster } : {}),
    ...(r.tvdb ? { tvdb: r.tvdb } : {}), ...(r.imdb ? { imdb: r.imdb } : {})
  }));
}

export const tvPoster = (row: Pick<TvRow, 'poster'>): string | undefined => (row.poster ? artProxyUrl(row.poster) : undefined);

const stateGet = (key: string): number => Number(get<{ value: string }>('SELECT value FROM discover_state WHERE key = ?', key)?.value ?? 0);
const stateSet = (key: string, value: number): void => { run('INSERT OR REPLACE INTO discover_state (key, value) VALUES (?, ?)', key, String(value)); };

async function getJson(path: string, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  const res = await outboundFetch(`${API}${path}`, { headers: UA, timeoutMs });
  return { status: res.status, body: res.ok ? await res.json() : null };
}

/** Reads the next index page. A 404 means the end: the crawl is done and starts again after a month. */
export async function crawlStep(now = Date.now()): Promise<'page' | 'done' | 'waiting' | 'error'> {
  const finishedAt = stateGet('tv_crawled_at');
  if (finishedAt && now - finishedAt < RECRAWL_AFTER_MS) return 'waiting';
  const page = stateGet('tv_next_page');
  try {
    const { status, body } = await getJson(`/shows?page=${page}`, 20_000);
    if (status === 404) { stateSet('tv_next_page', 0); stateSet('tv_crawled_at', now); return 'done'; }
    if (!Array.isArray(body)) return 'error';
    store(body.map(parseTvmazeShow).filter((r): r is TvRow => !!r));
    stateSet('tv_next_page', page + 1);
    return 'page';
  } catch { return 'error'; }
}

export interface TvPremiere { show: TvRow; season: number; airdate: string }

/** Episode 1 of a season airing between today and `days` from now, from TVmaze's schedule entries. A show with a low rating is kept: a new show has none yet. */
export function parsePremieres(entries: unknown[], now = Date.now(), days = 90): TvPremiere[] {
  const from = new Date(now).toISOString().slice(0, 10);
  const to = new Date(now + days * 86_400_000).toISOString().slice(0, 10);
  const found = new Map<string, TvPremiere>();
  for (const e of entries as any[]) {
    const show = parseTvmazeShow(e?._embedded?.show);
    if (!show || e.number !== 1 || !Number.isInteger(e.season) || typeof e.airdate !== 'string' || e.airdate < from || e.airdate > to) continue;
    if (show.weight < WEIGHT_FLOOR || (show.rating !== undefined && show.rating < RATING_FLOOR)) continue;
    found.set(`${show.id}:${e.season}`, { show, season: e.season, airdate: e.airdate });
  }
  return [...found.values()];
}

/** Premieres kept from the last schedule read. */
export function tvPremieres(): TvPremiere[] {
  return all<{ season: number; airdate: string; show: string }>('SELECT season, airdate, show FROM discover_tv_upcoming').map(r => ({ show: JSON.parse(r.show) as TvRow, season: r.season, airdate: r.airdate }));
}

/** The shows airing now, from the full schedule (one big answer, so only about weekly). */
export async function loadSchedule(now = Date.now()): Promise<boolean> {
  if (now - stateGet('tv_schedule_v2_at') < SCHEDULE_EVERY_MS) return false;
  try {
    const { body } = await getJson('/schedule/full', 60_000);
    if (!Array.isArray(body)) return false;
    const shows = new Map<number, TvRow>();
    for (const e of body) { const s = parseTvmazeShow(e?._embedded?.show); if (s) shows.set(s.id, s); }
    store([...shows.values()]);
    transaction(() => {
      run('DELETE FROM discover_tv_upcoming');
      for (const p of parsePremieres(body)) run('INSERT INTO discover_tv_upcoming (show_id, season, airdate, show) VALUES (?, ?, ?, ?)', p.show.id, p.season, p.airdate, JSON.stringify(p.show));
    });
    stateSet('tv_schedule_v2_at', now);
    return true;
  } catch { return false; }
}

/** Background crawl, starting a minute after the server does. */
export function startTvCrawl(): void {
  setTimeout(() => void loadSchedule(), 60_000).unref();
  setInterval(() => void crawlStep(), CRAWL_EVERY_MS).unref();
}

export interface TvDetails extends TvRow { overview: string; status?: string; runtime?: number; premiered?: string; seasons?: number; backdrop?: string }

/** One show in full (summary without HTML, season count). */
export async function tvDetails(id: number): Promise<TvDetails | null> {
  const { status, body } = await getJson(`/shows/${id}?embed=seasons`, 15_000);
  const raw = body as any;
  const row = status === 200 ? parseTvmazeShow(raw) : null;
  if (!row || !raw) return null;
  return {
    ...row, overview: stripHtml(raw.summary),
    ...(raw.status ? { status: raw.status } : {}),
    ...(raw.averageRuntime ?? raw.runtime ? { runtime: raw.averageRuntime ?? raw.runtime } : {}),
    ...(raw.premiered ? { premiered: raw.premiered } : {}),
    ...(Array.isArray(raw._embedded?.seasons) ? { seasons: raw._embedded.seasons.length } : {})
  };
}
