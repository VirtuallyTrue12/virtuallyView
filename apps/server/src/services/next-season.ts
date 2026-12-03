import type { SonarrAdapter } from '@virtuallyview/integrations';
import { all, get, run } from '../db/app-db.js';
import { listUsers } from './auth.js';
import { notify } from './notifications.js';
import { addSeasonRequest } from './requests.js';
import { getAdapter } from './registry.js';
import { getServerSettings } from './server-settings.js';

/**
 * Shows come season by season: when someone reaches the last two episodes of a season, the next one (if it has
 * aired and nothing fetches it yet) is monitored and searched, once. Someone who needs approval to request
 * gets a pending request for an administrator instead.
 */

type Episode = Awaited<ReturnType<SonarrAdapter['getEpisodes']>>[number];

/** ready: all here. coming: being fetched. later: aired, nothing here and nothing fetching it. unaired: not out yet. */
export type SeasonState = 'ready' | 'coming' | 'later' | 'unaired';
export interface SeasonPlanRow { number: number; state: SeasonState }

const airedBy = (e: Episode, now: number) => !!e.airDate && Date.parse(e.airDate) <= now;

export function seasonPlan(episodes: Episode[], now = Date.now()): SeasonPlanRow[] {
  const numbers = [...new Set(episodes.map(e => e.seasonNumber))].filter(n => n > 0).sort((a, b) => a - b);
  return numbers.map(number => {
    const aired = episodes.filter(e => e.seasonNumber === number && airedBy(e, now));
    const missing = aired.filter(e => !e.hasFile);
    const state: SeasonState = !aired.length ? 'unaired'
      : !missing.length ? 'ready'
        : missing.some(e => e.monitored) || aired.some(e => e.hasFile) ? 'coming' : 'later';
    return { number, state };
  });
}

/** The season to fetch for someone whose last episode was `episodeId`, or null. */
export function seasonToFetch(episodes: Episode[], episodeId: string, now = Date.now()): number | null {
  const seen = episodes.find(e => e.id === episodeId);
  if (!seen || seen.seasonNumber < 1) return null;
  const season = episodes.filter(e => e.seasonNumber === seen.seasonNumber);
  if (season.indexOf(seen) < season.length - 2) return null;
  const next = seasonPlan(episodes, now).find(r => r.number === seen.seasonNumber + 1);
  return next?.state === 'later' ? next.number : null;
}

const CHECK_EVERY_MS = 5 * 60_000;
let lastCheck = 0;
let checking = false;

export async function checkNextSeasons(now = Date.now()): Promise<number> {
  if (checking || now - lastCheck < CHECK_EVERY_MS) return 0;
  checking = true;
  lastCheck = now;
  let started = 0;
  try {
    const rows = all<{ user_id: string; series_id: string; episode_id: string }>('SELECT user_id, series_id, episode_id FROM series_last');
    if (!rows.length) return 0;
    const sonarr = getAdapter<SonarrAdapter>('sonarr');
    const users = listUsers();
    const episodesOf = new Map<string, Episode[] | null>();
    for (const row of rows) {
      if (!episodesOf.has(row.series_id)) episodesOf.set(row.series_id, await sonarr.getEpisodes(row.series_id).catch(() => null));
      const episodes = episodesOf.get(row.series_id);
      const user = users.find(u => u.id === row.user_id);
      const season = episodes && user ? seasonToFetch(episodes, row.episode_id, now) : null;
      if (!season || !user || get('SELECT 1 FROM next_season_done WHERE series_id = ? AND season = ?', row.series_id, season)) continue;
      const show = await sonarr.getItem(row.series_id).catch(() => null);
      const title = show?.title ?? 'your show';
      if (user.role === 'user' && getServerSettings().requests.approval === 'users') {
        addSeasonRequest({ seriesId: row.series_id, title, year: show?.year, poster: show?.artwork?.poster || undefined, season, userId: user.id, username: user.username });
      } else {
        const result = await sonarr.monitorSeasons(row.series_id, [season]).catch(() => null);
        if (!result?.success) continue;
        notify({ type: 'library.next-season', userId: user.id, link: `/series/${row.series_id}`, title: `Season ${season} of ${title} is on its way`, body: `You are near the end of season ${season - 1}.` });
      }
      run('INSERT INTO next_season_done (series_id, season, at) VALUES (?, ?, ?)', row.series_id, season, new Date(now).toISOString());
      started++;
    }
  } finally { checking = false; }
  return started;
}
