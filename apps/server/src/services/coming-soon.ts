import type { Media } from '@virtuallyview/types';
import type { RadarrAdapter, SonarrAdapter } from '@virtuallyview/integrations';
import { getAdapter } from './registry.js';
import { similarity } from './taste.js';
import { blend, discoverFeatures, MIN_SIMILARITY } from './discover-rank.js';
import { movieCandidate, showCandidate, tasteContext, videoCandidates, type DiscoverCard } from './discover.js';
import { tvPremieres } from './discover-tvmaze.js';
import { savedTitles } from './watchlist.js';

// The Coming soon tab: releases of the next 90 days this profile would probably like, as a dated list grouped by week.

const WINDOW_DAYS = 90;
const MAX_SUGGESTED = 40;
const DAY = 86_400_000;

export interface ComingItem extends DiscoverCard {
  /** The release day, YYYY-MM-DD. */
  date: string;
  /** What is coming: In cinemas, At home, Season 3, Series premiere. */
  what: string;
  /** Already in the library: it downloads on its own, so there is nothing to ask for. */
  inLibrary: boolean;
  saved: boolean;
  score: number;
}
export interface ComingGroup { id: string; title: string; items: ComingItem[] }

const dayStart = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
/** Monday of the week a day falls in. */
const weekOf = (ms: number) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); };

/** Groups by week ("This week", "Next week"), then by month name; groups run in date order, soonest first inside one (taste decides what is in the list and breaks same-day ties). */
export function groupComing(items: ComingItem[], now = Date.now()): ComingGroup[] {
  const today = dayStart(new Date(now).toISOString());
  const thisWeek = weekOf(today);
  const groups = new Map<string, { at: number; group: ComingGroup }>();
  for (const item of items) {
    const at = dayStart(item.date);
    if (at < today) continue;
    const week = weekOf(at);
    const d = new Date(at);
    const [id, title, order] = week === thisWeek ? ['this-week', 'This week', thisWeek]
      : week === thisWeek + 7 * DAY ? ['next-week', 'Next week', week]
        : [`month-${d.getUTCFullYear()}-${d.getUTCMonth()}`, d.toLocaleDateString('en-US', { month: 'long', ...(d.getUTCFullYear() === new Date(now).getUTCFullYear() ? {} : { year: 'numeric' }), timeZone: 'UTC' }), Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) + 14 * DAY];
    const entry = groups.get(id as string) ?? { at: order as number, group: { id: id as string, title: title as string, items: [] } };
    entry.group.items.push(item);
    groups.set(id as string, entry);
  }
  return [...groups.values()].sort((a, b) => a.at - b.at).map(({ group }) => ({ ...group, items: group.items.sort((a, b) => a.date.localeCompare(b.date) || b.score - a.score) }));
}

const within = (iso: string | undefined, from: number, to: number): iso is string => !!iso && dayStart(iso) >= from && dayStart(iso) <= to;

export async function comingSoon(now = Date.now()): Promise<{ groups: ComingGroup[]; notice?: string }> {
  const from = dayStart(new Date(now).toISOString());
  const to = from + WINDOW_DAYS * DAY;
  const range: [string, string] = [new Date(from).toISOString().slice(0, 10), new Date(to).toISOString().slice(0, 10)];
  const saved = new Set(savedTitles().map(t => t.key));
  const mine = (key: string) => saved.has(key);
  const suggested: ComingItem[] = [];
  const known: ComingItem[] = [];

  // Films: Radarr's discover list, ranked with this profile's taste, then library films whose home release is still ahead.
  const movies = await videoCandidates('movie');
  const film = await tasteContext('movie', movies.candidates);
  if (movies.candidates.length) {
    for (const m of await getAdapter<RadarrAdapter>('radarr').discoverMovies().catch(() => [])) {
      if (m.isExcluded) continue;
      const c = movieCandidate(m);
      if ([c.key, ...(c.alt ?? [])].some(k => film.exclude.has(k) && !mine(c.key))) continue;
      const cinema = within(m.inCinemas, from, to) ? m.inCinemas : undefined;
      const home = within(m.digitalRelease ?? m.physicalRelease, from, to) ? (m.digitalRelease ?? m.physicalRelease) : undefined;
      const next = [cinema && { date: cinema, what: 'In cinemas' }, home && { date: home, what: 'At home' }].filter((x): x is { date: string; what: string } => !!x).sort((a, b) => a.date.localeCompare(b.date))[0];
      if (!next) continue;
      const sim = similarity(film.taste, discoverFeatures(c));
      if (film.taste.size && sim <= MIN_SIMILARITY) continue;
      suggested.push({ id: c.key, type: 'movie', title: c.title, ...(c.year ? { year: c.year } : {}), artwork: { ...(c.poster ? { poster: c.poster } : {}) }, reason: next.what, href: `/discover/movie/${m.tmdbId}`,
        date: next.date.slice(0, 10), what: next.what, inLibrary: false, saved: mine(c.key), score: blend(sim, c) });
    }
  }
  const byTmdb = new Map(film.library.map(i => [Number(i.provider?.metadata?.tmdbId), i]));
  for (const m of await getAdapter<RadarrAdapter>('radarr').calendar(...range).catch(() => [])) {
    const own = byTmdb.get(m.tmdbId);
    if (!own || !within(m.digitalRelease, from, to)) continue;
    known.push({ id: `movie:${m.tmdbId}`, type: 'movie', title: m.title, ...(m.year ? { year: m.year } : {}), artwork: { ...(own.artwork?.poster ? { poster: own.artwork.poster } : {}) }, reason: 'At home',
      href: `/movies/${own.id}`, date: m.digitalRelease!.slice(0, 10), what: 'At home', inLibrary: true, saved: false, score: 1 });
  }

  // Shows: new seasons of shows in the library that this profile watches, and premieres from the TVmaze pool that fit its taste.
  const shows = await videoCandidates('series');
  const tv = await tasteContext('series', shows.candidates);
  const watching = new Map(tv.engaged.filter(x => x.w > 0).map(x => [x.i.id, x.i as Media]));
  // TVmaze numbers some yearly shows by year (Season 2026): that is just a new season.
  const label = (season: number) => (season === 1 ? 'Series premiere' : season > 100 ? 'New season' : `Season ${season}`);
  const seen = new Set<number>();
  for (const e of await getAdapter<SonarrAdapter>('sonarr').calendar(...range).catch(() => [])) {
    const own = watching.get(e.seriesId);
    if (!own || e.episodeNumber !== 1 || e.seasonNumber < 1 || !within(e.airDate, from, to)) continue;
    if (e.tvMazeId) seen.add(e.tvMazeId);
    known.push({ id: e.tvMazeId ? `series:${e.tvMazeId}` : e.seriesId, type: 'series', title: e.title, ...(e.year ? { year: e.year } : {}), artwork: { ...((e.poster ?? own.artwork?.poster) ? { poster: (e.poster ?? own.artwork?.poster)! } : {}) },
      reason: label(e.seasonNumber), href: `/series/${own.id}`, date: e.airDate.slice(0, 10), what: label(e.seasonNumber), inLibrary: true, saved: false, score: 1 });
  }
  for (const p of tvPremieres()) {
    const c = showCandidate(p.show);
    if (seen.has(p.show.id) || [c.key, ...(c.alt ?? [])].some(k => tv.exclude.has(k) && !mine(c.key)) || !within(p.airdate, from, to)) continue;
    const sim = similarity(tv.taste, discoverFeatures(c));
    if (tv.taste.size && sim <= MIN_SIMILARITY) continue;
    suggested.push({ id: c.key, type: 'series', title: c.title, ...(c.year ? { year: c.year } : {}), artwork: { ...(c.poster ? { poster: c.poster } : {}) }, reason: label(p.season), href: `/discover/series/${p.show.id}`,
      date: p.airdate, what: label(p.season), inLibrary: false, saved: mine(c.key), score: blend(sim, c) });
  }

  const best = suggested.sort((a, b) => b.score - a.score).slice(0, MAX_SUGGESTED);
  const notice = !movies.candidates.length && movies.notice ? movies.notice : undefined;
  return { groups: groupComing([...best, ...known], now), ...(notice ? { notice } : {}) };
}
