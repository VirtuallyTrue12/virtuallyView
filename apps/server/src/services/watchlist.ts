import type { RadarrAdapter } from '@virtuallyview/integrations';
import { all, get, run } from '../db/app-db.js';
import { getAdapter } from './registry.js';
import { listUsers } from './auth.js';
import { notify } from './notifications.js';
import { createRequest, getRequests } from './requests.js';
import { isStillInCinemas, type ReleaseDates } from './release-check.js';
import { getServerSettings } from './server-settings.js';
import { tvPremieres } from './discover-tvmaze.js';
import type { discoverFeatures } from './discover-rank.js';
import { currentUserId, runAsActor } from './user-context.js';

// My list: films and shows a profile saved before they are out. When the release date has passed, a request is made for that
// profile with its default quality (or sent for approval, as any request from that profile would be), the title leaves the list
// and a notification says so. The check rides on the request sync timer.

export type SavedMeta = Parameters<typeof discoverFeatures>[0];

export interface SavedTitle {
  /** "movie:603" (TMDB) or "series:82" (TVmaze), the same ids Discover uses. */
  key: string;
  kind: 'movie' | 'series';
  title: string;
  year?: number;
  poster?: string;
  /** The id a request is made by: TMDB for films, TheTVDB for shows. */
  providerId?: string;
  /** What the source knows about a film's dates. */
  release: ReleaseDates;
  /** The day a show (or its next season) premieres. */
  premiere?: string;
  meta: SavedMeta;
}

interface Row { user_id: string; media_key: string; kind: 'movie' | 'series'; title: string; year: number | null; poster: string | null; provider_id: string | null; release: string; premiere: string | null; meta: string }

const toTitle = (r: Row): SavedTitle => ({
  key: r.media_key, kind: r.kind, title: r.title, ...(r.year ? { year: r.year } : {}), ...(r.poster ? { poster: r.poster } : {}),
  ...(r.provider_id ? { providerId: r.provider_id } : {}), release: JSON.parse(r.release) as ReleaseDates, ...(r.premiere ? { premiere: r.premiere } : {}), meta: JSON.parse(r.meta) as SavedMeta
});

/** This profile's saved titles, newest save first. */
export const savedTitles = (kind?: 'movie' | 'series'): SavedTitle[] =>
  all<Row>('SELECT * FROM watchlist WHERE user_id = ? ORDER BY created_at DESC', currentUserId()).filter(r => !kind || r.kind === kind).map(toTitle);

export const isSaved = (key: string): boolean => !!get('SELECT 1 FROM watchlist WHERE user_id = ? AND media_key = ?', currentUserId(), key);

export function saveTitle(t: SavedTitle): void {
  run(
    'INSERT OR REPLACE INTO watchlist (user_id, media_key, kind, title, year, poster, provider_id, release, premiere, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    currentUserId(), t.key, t.kind, t.title, t.year ?? null, t.poster ?? null, t.providerId ?? null, JSON.stringify(t.release), t.premiere ?? null, JSON.stringify(t.meta), new Date().toISOString()
  );
}

export const removeTitle = (key: string): void => { run('DELETE FROM watchlist WHERE user_id = ? AND media_key = ?', currentUserId(), key); };

/** Out: a film with a home release behind it (never one that is only in cinemas), or a show whose premiere has aired. */
export function isOut(t: Pick<SavedTitle, 'kind' | 'release' | 'premiere'>, now = Date.now()): boolean {
  if (t.kind === 'series') return !!t.premiere && Date.parse(t.premiere) <= now;
  const known = Object.values(t.release).some(Boolean);
  return known && !isStillInCinemas(t.release, now);
}

/** "Mar 12" for a release date (dates are calendar days, so no time zone shift). */
export const day = (iso: string): string => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The line under a My list card. */
export function outLabel(t: SavedTitle, now = Date.now()): string {
  if (isOut(t, now)) return 'Out now';
  if (t.kind === 'series') return t.premiere ? `Premieres ${day(t.premiere)}` : 'Date not announced';
  const home = t.release.digitalRelease ?? t.release.physicalRelease;
  if (home) return `At home ${day(home)}`;
  return t.release.inCinemas ? `In cinemas ${day(t.release.inCinemas)}` : 'Date not announced';
}

const CHECK_EVERY_MS = 30 * 60_000;
let lastCheck = 0;
let checking = false;

/** Dates can move after a save: take the newest ones Radarr and TVmaze have (kept lists, so no extra work when they are warm). */
async function refreshed(rows: Row[], now: number): Promise<Row[]> {
  const films = rows.some(r => r.kind === 'movie') ? await getAdapter<RadarrAdapter>('radarr').discoverMovies().catch(() => []) : [];
  const premieres = tvPremieres();
  return rows.map(r => {
    if (r.kind === 'movie') {
      const m = films.find(f => `movie:${f.tmdbId}` === r.media_key);
      if (!m) return r;
      const release = JSON.stringify({ status: m.status, inCinemas: m.inCinemas, digitalRelease: m.digitalRelease, physicalRelease: m.physicalRelease });
      if (release !== r.release) run('UPDATE watchlist SET release = ? WHERE user_id = ? AND media_key = ?', release, r.user_id, r.media_key);
      return { ...r, release };
    }
    const next = premieres.filter(p => `series:${p.show.id}` === r.media_key && Date.parse(p.airdate) > now - 86_400_000).sort((a, b) => a.airdate.localeCompare(b.airdate))[0];
    if (!next || next.airdate === r.premiere) return r;
    run('UPDATE watchlist SET premiere = ? WHERE user_id = ? AND media_key = ?', next.airdate, r.user_id, r.media_key);
    return { ...r, premiere: next.airdate };
  });
}

/**
 * Requests everything saved that is now out, for the person who saved it. A title leaves the list once it has been
 * asked for, so it is requested once. One that cannot be requested yet (Radarr still says cinemas only) or a service that
 * is down stays and is tried again at the next check.
 */
export async function checkWatchlist(now = Date.now()): Promise<number> {
  if (checking || now - lastCheck < CHECK_EVERY_MS) return 0;
  checking = true;
  lastCheck = now;
  let made = 0;
  try {
    const saved = all<Row>('SELECT * FROM watchlist');
    if (!saved.length) return 0;
    const users = listUsers();
    for (const row of await refreshed(saved, now)) {
      const t = toTitle(row);
      if (!isOut(t, now)) continue;
      const user = users.find(u => u.id === row.user_id);
      if (!user || user.isKid) { run('DELETE FROM watchlist WHERE user_id = ? AND media_key = ?', row.user_id, row.media_key); continue; }
      // Already requested by hand since it was saved: nothing more to do.
      if (getRequests().some(r => r.mediaType === t.kind && r.status !== 'cancelled' && r.status !== 'failed' && (t.providerId ? r.selectedProviderId === t.providerId : r.title === t.title))) {
        run('DELETE FROM watchlist WHERE user_id = ? AND media_key = ?', row.user_id, row.media_key);
        continue;
      }
      const actor = { userId: user.id, username: user.username, role: user.role };
      const result = await runAsActor(actor, () => createRequest({
        title: t.title, mediaType: t.kind, ...(t.year ? { year: t.year } : {}), ...(t.poster ? { poster: t.poster } : {}), ...(t.providerId ? { selectedProviderId: t.providerId } : {})
      })).catch(() => null);
      if (!result || result.code === 'unreleased') continue;
      run('DELETE FROM watchlist WHERE user_id = ? AND media_key = ?', row.user_id, row.media_key);
      if (!result.ok) {
        // It leaves the list either way, so say why and where to finish it by hand (several matches, a service refusing).
        notify({
          type: 'watchlist.released', userId: user.id, link: `/discover/${row.media_key.replace(':', '/')}`,
          title: `${t.title} is out, but could not be requested by itself`, body: result.message ?? 'Open it to request it by hand.'
        });
        continue;
      }
      made++;
      const approval = actor.role === 'user' && getServerSettings().requests.approval === 'users';
      notify({
        type: 'watchlist.released', userId: user.id, link: '/requests',
        title: `${t.title} ${t.kind === 'movie' ? 'is out at home' : 'has premiered'}: ${approval ? 'sent for approval' : 'requested for you'}`
      });
    }
  } finally { checking = false; }
  return made;
}
