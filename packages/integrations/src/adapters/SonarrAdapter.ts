import { IntegrationAdapter } from '../adapter-interface.js';
import { Media, MediaStatus, Download } from '@virtuallyview/types';
import { runArrCommand, arrHealthCheck, lookupRequestCandidates, selectRequestCandidate, resolveAddTargets, listUnmappedFolders, listRootFolders, listQualityProfiles, changeQualityProfile, currentQualityProfileId, type QualityProfile, type RequestSelectionInput, type RequestAddResult, type SeasonMode } from '../request-identity.js';
import { getArrQueue, removeArrQueueItem, getArrHistory } from '../arr-common.js';
import { setMinimumSeeders, type MinimumSeedersResult } from '../indexer-seeders.js';
import { TtlCache } from '../ttl-cache.js';
import { sonarrRatings } from '../arr-ratings.js';
import { artProxyUrl } from '../art-proxy.js';

export interface SonarrEpisode {
  id: string;
  seriesId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate?: string;
  overview?: string;
  runtime?: number;
  hasFile: boolean;
  monitored?: boolean;
}

/** One episode file that was imported into the library (from Sonarr's history). */
export interface SonarrImport {
  at: string;
  seriesId: string;
  seriesTitle: string;
  season: number;
  episode: number;
  /** A better copy replacing an older one, not something new. */
  upgrade: boolean;
}

/** An episode on Sonarr's calendar, with the show it belongs to. */
export interface CalendarEpisode {
  seriesId: string;
  title: string;
  year?: number;
  genres: string[];
  network?: string;
  tvMazeId?: number;
  poster?: string;
  seasonNumber: number;
  episodeNumber: number;
  airDate: string;
}

export function parseSonarrCalendar(rows: unknown): CalendarEpisode[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((e: Record<string, any>) => {
    const s = e?.series;
    const airDate = e?.airDateUtc ?? e?.airDate;
    if (!s || typeof s.title !== 'string' || !Number.isInteger(e.seasonNumber) || !Number.isInteger(e.episodeNumber) || !airDate) return [];
    const poster = s.images?.find((i: { coverType?: string }) => i.coverType === 'poster')?.remoteUrl;
    return [{
      seriesId: `sonarr-${s.id}`, title: s.title, ...(s.year ? { year: s.year } : {}), genres: Array.isArray(s.genres) ? s.genres : [],
      ...(s.network ? { network: s.network } : {}), ...(Number.isInteger(s.tvMazeId) ? { tvMazeId: s.tvMazeId } : {}),
      ...(poster ? { poster: artProxyUrl(poster.replace('/original/', '/w500/')) } : {}), seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber, airDate
    }];
  });
}

export class SonarrAdapter implements IntegrationAdapter<{ url: string; apiKey: string }> {
  id = 'sonarr';
  name = 'Sonarr';
  private config: { url: string; apiKey: string } | null = null;
  // A byte-range video player asks "is this episode within the viewer's age limit" again for every range
  // of a file and every HLS segment: tens or hundreds of times over one playback, each one otherwise two
  // fresh Sonarr calls (the episode, then its series). The certification genuinely cannot change in 15s.
  private certificationCache = new TtlCache<string | undefined>(15_000);
  // resolveStreamable (stream.ts) calls getItem for every byte range and every HLS segment of a TV
  // playback: without this, that is a full-library /api/v3/series fetch on every single one. Radarr
  // already has this; Sonarr was missed in that pass even though TV generates more of this traffic
  // than movies ever did.
  private libraryCache = new TtlCache<Media[]>(10_000, 1, 5 * 60_000);
  // getEpisodeFile is two sequential, uncached fetches (episode, then episode-file); every episode
  // stream route calls it (stream, subtitles, trickplay, HLS playlist, every HLS segment). A file's
  // path for a given episode cannot change in 10s. Served stale while refreshing for up to 5 min, like the
  // library caches: a moved or deleted file still fails the route's own existsSync check, never serves wrong bytes.
  private episodeFileCache = new TtlCache<{ path: string; size?: number } | null>(10_000, 500, 5 * 60_000);

  async connect(config: { url: string; apiKey: string }) {
    this.config = config;
    this.certificationCache.clear();
    this.libraryCache.clear();
    return { connected: true, message: 'Connected to Sonarr' };
  }

  async disconnect() {
    this.config = null;
    this.certificationCache.clear();
    this.libraryCache.clear();
  }

  async healthCheck() {
    return arrHealthCheck(this.config, 'v3');
  }

  async setMinimumSeeders(minimum: number): Promise<MinimumSeedersResult> {
    if (!this.config) return { success: false, message: 'Sonarr is not connected.', updated: 0, skipped: 0 };
    return setMinimumSeeders(this.config, minimum, '/api/v3');
  }

  async getStatus() {
    const health = await this.healthCheck();
    return {
      name: 'Sonarr',
      adapter: 'sonarr',
      enabled: true,
      healthStatus: health.status,
      url: this.config?.url ?? 'http://localhost:8989',
      lastSync: new Date()
    };
  }

  private requireConfig(): { url: string; apiKey: string } {
    if (!this.config) throw new Error('Sonarr is not connected. Add its URL and API key in Settings.');
    return this.config;
  }

  private async fetchRemote(query: string): Promise<Media[]> {
    const all = await this.libraryCache.get('all', () => this.fetchAllRemote());
    const q = query.trim().toLowerCase();
    return q ? all.filter(s => s.title?.toLowerCase().includes(q)) : all;
  }

  private async fetchAllRemote(): Promise<Media[]> {
    const { url, apiKey } = this.requireConfig();
    const res = await fetch(`${url}/api/v3/series`, {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) throw new Error(`Sonarr returned ${res.status} while listing series.`);

    const data = (await res.json()) as Array<{
      id?: number;
      title?: string;
      year?: number;
      tvdbId?: number;
      tmdbId?: number;
      tvMazeId?: number;
      imdbId?: string;
      overview?: string;
      runtime?: number;
      ratings?: { value?: number };
      genres?: string[];
      network?: string;
      certification?: string;
      images?: Array<{ coverType: string; url: string; remoteUrl?: string }>;
      statistics?: { episodeFileCount?: number; seasonCount?: number; sizeOnDisk?: number };
      seasons?: Array<{ seasonNumber?: number; statistics?: { totalEpisodeCount?: number; episodeFileCount?: number } }>;
      added?: string;
    }>;

    return data
      .filter(s => s.title)
      .map(s => {
        const images = s.images ?? [];
        const baseUrl = url.replace(/\/api\/v3\/?$/, '').replace(/sonarr:\d+/, 'localhost:8989');
        const imageUrl = (raw: string | undefined) =>
          raw?.startsWith('http') ? raw : raw ? `${baseUrl}${raw}` : '';
        const poster = imageUrl(images.find(i => i.coverType === 'poster')?.remoteUrl ?? images.find(i => i.coverType === 'poster')?.url);
        const backdrop = imageUrl(images.find(i => i.coverType === 'fanart')?.remoteUrl ?? images.find(i => i.coverType === 'fanart')?.url);
        const episodeFiles = s.statistics?.episodeFileCount ?? 0;
        return {
          id: `sonarr-${s.id}`,
          title: s.title as string,
          type: 'series' as const,
          year: s.year,
          status: (episodeFiles > 0 ? 'available' : 'missing') as MediaStatus,
          provider: { name: 'Sonarr', id: s.id as number, metadata: { tvdbId: s.tvdbId, imdbId: s.imdbId, tmdbId: s.tmdbId, tvMazeId: s.tvMazeId } },
          artwork: { poster, backdrop },
          genres: s.genres ?? [],
          rating: s.ratings?.value,
          ratings: sonarrRatings(s.ratings),
          overview: s.overview,
          studio: s.network,
          certification: s.certification,
          runtime: s.runtime,
          seasons: (s.seasons ?? [])
            .filter(season => typeof season.seasonNumber === 'number' && season.seasonNumber >= 0)
            .map(season => ({
              number: season.seasonNumber!,
              episodes: season.statistics?.totalEpisodeCount ?? 0,
              availableEpisodes: season.statistics?.episodeFileCount ?? 0
            })),
          seasonCount: s.statistics?.seasonCount,
          episodeFileCount: s.statistics?.episodeFileCount,
          sizeOnDisk: s.statistics?.sizeOnDisk ?? 0,
          createdAt: s.added ? new Date(s.added) : new Date(),
          updatedAt: s.added ? new Date(s.added) : new Date()
        };
      }) as unknown as Media[];
  }

  async search(query: string): Promise<Media[]> {
    return this.fetchRemote(query);
  }

  async getItems(): Promise<Media[]> {
    return this.fetchRemote('');
  }

  async getItem(id: string): Promise<Media | null> {
    const all = await this.fetchRemote('');
    return all.find(s => s.id === id) ?? null;
  }

  /**
   * Episodes for one series, including whether each has a file. The dashboard
   * streams TV at the episode level because a series has no single file path.
   */
  /** Episodes airing between the two days, for the shows in the library. */
  async calendar(start: string, end: string): Promise<CalendarEpisode[]> {
    const { url, apiKey } = this.requireConfig();
    const res = await fetch(`${url}/api/v3/calendar?start=${start}&end=${end}&includeSeries=true&unmonitored=true`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Sonarr returned ${res.status} for its calendar.`);
    return parseSonarrCalendar(await res.json());
  }

  async getEpisodes(seriesId: string): Promise<SonarrEpisode[]> {
    const { url, apiKey } = this.requireConfig();
    const numeric = seriesId.startsWith('sonarr-') ? seriesId.slice('sonarr-'.length) : seriesId;
    const res = await fetch(`${url}/api/v3/episode?seriesId=${encodeURIComponent(numeric)}`, {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) throw new Error(`Sonarr returned ${res.status} while listing episodes.`);
    const data = (await res.json()) as Array<{
      id?: number;
      seriesId?: number;
      seasonNumber?: number;
      episodeNumber?: number;
      title?: string;
      airDate?: string;
      overview?: string;
      runtime?: number;
      hasFile?: boolean;
      monitored?: boolean;
    }>;
    return data
      .filter(e => typeof e.seasonNumber === 'number' && typeof e.episodeNumber === 'number')
      .map(e => ({
        id: `episode-${e.id}`,
        seriesId: `sonarr-${e.seriesId ?? numeric}`,
        seasonNumber: e.seasonNumber as number,
        episodeNumber: e.episodeNumber as number,
        title: e.title ?? `Episode ${e.episodeNumber}`,
        airDate: e.airDate,
        overview: e.overview,
        runtime: e.runtime,
        hasFile: e.hasFile === true,
        monitored: e.monitored !== false
      }))
      .sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
  }

  /** The show's folder and title in Sonarr (where a special fetched from a video site is saved). */
  async getSeriesFolder(seriesId: string): Promise<{ path: string; title: string } | null> {
    const { url, apiKey } = this.requireConfig();
    const numeric = seriesId.replace(/^sonarr-/, '');
    const res = await fetch(`${url}/api/v3/series/${encodeURIComponent(numeric)}`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const s = (await res.json()) as { path?: string; title?: string };
    return s.path && s.title ? { path: s.path, title: s.title } : null;
  }

  /** Look at the show's folder again, so a file placed there by hand (or by the video fetcher) is imported. */
  async rescanSeries(seriesId: string): Promise<{ success: boolean; message: string }> {
    return runArrCommand(this.requireConfig(), 'v3', { name: 'RescanSeries', seriesId: Number(seriesId.replace(/^sonarr-/, '')) }, 'a rescan of the show folder');
  }

  /** Resolve the on-disk path for one episode via its episode file. */
  async getEpisodeFile(episodeId: string): Promise<{ path: string; size?: number } | null> {
    return this.episodeFileCache.get(episodeId, async () => {
      const { url, apiKey } = this.requireConfig();
      const numeric = episodeId.startsWith('episode-') ? episodeId.slice('episode-'.length) : episodeId;
      const epRes = await fetch(`${url}/api/v3/episode/${encodeURIComponent(numeric)}`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(4000)
      });
      if (!epRes.ok) return null;
      const ep = (await epRes.json()) as { episodeFileId?: number };
      if (!ep.episodeFileId) return null;
      const fileRes = await fetch(`${url}/api/v3/episodefile/${ep.episodeFileId}`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(4000)
      });
      if (!fileRes.ok) return null;
      const file = (await fileRes.json()) as { path?: string; size?: number };
      if (!file.path) return null;
      return { path: file.path, size: file.size };
    });
  }

  /** The age rating of an episode's parent series. Throws when it cannot be determined. */
  async getEpisodeCertification(episodeId: string): Promise<string | undefined> {
    return this.certificationCache.get(episodeId, async () => {
      const { url, apiKey } = this.requireConfig();
      const numeric = episodeId.startsWith('episode-') ? episodeId.slice('episode-'.length) : episodeId;
      const epRes = await fetch(`${url}/api/v3/episode/${encodeURIComponent(numeric)}`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(4000) });
      if (!epRes.ok) throw new Error('episode not found');
      const { seriesId } = (await epRes.json()) as { seriesId?: number };
      if (!seriesId) throw new Error('episode has no series');
      const seriesRes = await fetch(`${url}/api/v3/series/${seriesId}`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(4000) });
      if (!seriesRes.ok) throw new Error('series not found');
      const { certification } = (await seriesRes.json()) as { certification?: string };
      return certification;
    });
  }

  /** Folders in this app's root folders that hold files it does not track yet. */
  async unmappedFolders(): Promise<Array<{ name: string; path: string }>> {
    return listUnmappedFolders(this.requireConfig(), 'v3');
  }

  /** This app's own configured root folders (it can have more than one). */
  async rootFolders(): Promise<string[]> {
    return listRootFolders(this.requireConfig(), 'v3');
  }

  async lookupCandidates(title: string) {
    return lookupRequestCandidates(this.requireConfig(), 'sonarr', title);
  }

  async resolveCandidate(req: RequestSelectionInput) {
    return selectRequestCandidate(await this.lookupCandidates(req.title), req);
  }

  async add(req: RequestSelectionInput): Promise<RequestAddResult> {
    const { url, apiKey } = this.requireConfig();
    const selection = await this.resolveCandidate(req).catch(error => ({ failure: {
      success: false, message: error instanceof Error ? error.message : 'Sonarr metadata lookup failed.'
    } }));
    if ('failure' in selection) return selection.failure;
    const match = selection.candidate;
    const seasonMode = req.existingPath ? undefined : req.seasonMode ?? ((match.seasonCount ?? 0) >= 3 ? 'season-by-season' : 'whole');

    // Read the real quality profile + root folder from the connected Sonarr
    // instead of hardcoding IDs/paths that may not exist on this instance.
    const targets = await resolveAddTargets({ url, apiKey }, 'sonarr', req.qualityProfile, req.qualityStrict)
      .catch(error => ({ failure: {
        success: false, message: error instanceof Error ? error.message : 'Sonarr could not read its add settings.'
      } }));
    if ('failure' in targets) return targets.failure;

    const addRes = await fetch(`${url}/api/v3/series`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tvdbId: Number(match.providerId),
        title: match.title,
        qualityProfileId: targets.qualityProfileId,
        rootFolderPath: targets.rootFolderPath,
        monitored: true,
        ...(req.existingPath ? { path: req.existingPath } : {}),
        // Seasons that air later are still picked up when they appear.
        ...(seasonMode === 'season-by-season' ? { monitorNewItems: 'all' } : {}),
        addOptions: req.existingPath
          ? { monitor: 'existing', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false }
          : { ...(seasonMode === 'season-by-season' ? { monitor: 'firstSeason' } : {}), searchForMissingEpisodes: true }
      }),
      signal: AbortSignal.timeout(4000)
    });
    if (!addRes.ok) {
      const body = await addRes.text().catch(() => '');
      return { success: false, message: `Sonarr rejected the add request (status ${addRes.status}). ${body}`.trim() };
    }
    const json = (addRes as unknown as { json?: () => Promise<unknown> }).json;
    const added = typeof json === 'function' ? await json.call(addRes) as { id?: number } : {};
    return {
      success: true, mediaId: added.id ? `sonarr-${added.id}` : undefined,
      qualityProfile: targets.qualityProfileName, rootFolder: targets.rootFolderPath, seasonMode,
      message: `Queued "${match.title}" in Sonarr`
    };
  }

  /**
   * Monitor whole seasons of a show that is already in Sonarr and search for them ('all' = every season
   * that still has aired episodes without a file). Returns the seasons it started on.
   */
  async monitorSeasons(seriesId: string, which: number[] | 'all'): Promise<{ success: boolean; message: string; seasons: number[] }> {
    const { url, apiKey } = this.requireConfig();
    const numeric = Number(seriesId.replace(/^sonarr-/, ''));
    const headers = { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' };
    const now = Date.now();
    const episodes = await this.getEpisodes(seriesId);
    const wanted = (n: number) => which === 'all' ? episodes.some(e => e.seasonNumber === n && !e.hasFile && (!e.airDate || Date.parse(e.airDate) <= now)) : which.includes(n);
    const seasons = [...new Set(episodes.map(e => e.seasonNumber))].filter(n => n > 0 && wanted(n));
    if (!seasons.length) return { success: true, message: 'Nothing is missing.', seasons };
    const seriesRes = await fetch(`${url}/api/v3/series/${numeric}`, { headers, signal: AbortSignal.timeout(8000) });
    if (!seriesRes.ok) return { success: false, message: `Sonarr could not open the show (status ${seriesRes.status}).`, seasons: [] };
    const series = await seriesRes.json() as { seasons?: Array<{ seasonNumber: number; monitored?: boolean }>; monitored?: boolean };
    for (const season of series.seasons ?? []) if (seasons.includes(season.seasonNumber)) season.monitored = true;
    series.monitored = true;
    const put = await fetch(`${url}/api/v3/series/${numeric}`, { method: 'PUT', headers, body: JSON.stringify(series), signal: AbortSignal.timeout(8000) });
    if (!put.ok) return { success: false, message: `Sonarr could not change the show (status ${put.status}).`, seasons: [] };
    const ids = episodes.filter(e => seasons.includes(e.seasonNumber) && !e.monitored).map(e => Number(e.id.replace(/^episode-/, '')));
    if (ids.length) {
      const mon = await fetch(`${url}/api/v3/episode/monitor`, { method: 'PUT', headers, body: JSON.stringify({ episodeIds: ids, monitored: true }), signal: AbortSignal.timeout(8000) });
      if (!mon.ok) return { success: false, message: `Sonarr could not monitor the episodes (status ${mon.status}).`, seasons: [] };
    }
    for (const seasonNumber of seasons) {
      await runArrCommand({ url, apiKey }, 'v3', { name: 'SeasonSearch', seriesId: numeric, seasonNumber }, `a search for season ${seasonNumber}`);
    }
    return { success: true, message: `Searching for ${seasons.length === 1 ? `season ${seasons[0]}` : `${seasons.length} seasons`}.`, seasons };
  }

  async remove(mediaId: string, deleteFiles = false): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    const numericId = mediaId.startsWith('sonarr-') ? mediaId.slice('sonarr-'.length) : mediaId;
    const res = await fetch(`${url}/api/v3/series/${numericId}?deleteFiles=${deleteFiles}`, {
      method: 'DELETE',
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) {
      return { success: false, message: `Sonarr could not remove the series (status ${res.status}).` };
    }
    return { success: true, message: 'Removed from Sonarr.' };
  }

  async getQueue(): Promise<Download[]> {
    return getArrQueue(this.requireConfig(), { service: 'sonarr', api: 'v3' }, 'seriesId', 'episodeId');
  }

  async removeQueueItem(queueId: string, blocklist = false): Promise<{ success: boolean; message: string }> {
    return removeArrQueueItem(this.requireConfig(), { service: 'sonarr', api: 'v3' }, queueId, blocklist);
  }

  /** Search for specific episodes (numeric ids or `episode-N`). */
  async searchEpisodes(ids: string[]): Promise<{ success: boolean; message: string }> {
    const episodeIds = ids.map(id => Number(id.replace(/^episode-/, ''))).filter(n => Number.isInteger(n) && n > 0);
    if (!episodeIds.length) return { success: false, message: 'No valid episode to search for.' };
    return runArrCommand(this.requireConfig(), 'v3', { name: 'EpisodeSearch', episodeIds }, `a search for ${episodeIds.length === 1 ? 'that episode' : `${episodeIds.length} episodes`}`);
  }

  /** Search for every monitored episode of a show that has aired and has no file. */
  async searchMissing(seriesId: string): Promise<{ success: boolean; message: string; count: number }> {
    const now = Date.now();
    const missing = (await this.getEpisodes(seriesId)).filter(e => e.monitored !== false && !e.hasFile && e.seasonNumber > 0 && (!e.airDate || Date.parse(e.airDate) <= now));
    if (!missing.length) return { success: true, message: 'Nothing is missing.', count: 0 };
    // Seasons that are still mostly missing get a whole-season search first: Sonarr only tries season packs on
    // its own when every episode of a season is missing, so a season that started one episode at a time
    // would otherwise never be offered a pack again.
    const packs = await this.searchPatchySeasons(seriesId);
    const rest = missing.filter(e => !packs.includes(e.seasonNumber));
    if (!rest.length) return { success: true, message: `Searching for ${packs.length === 1 ? 'that season' : `${packs.length} seasons`} as a whole.`, count: missing.length };
    // A few missing episodes: search those. Many: one show-wide search, which
    // tries whole-season packs first instead of hundreds of single searches.
    if (rest.length <= 10) {
      const result = await this.searchEpisodes(rest.map(e => e.id));
      return { ...result, count: missing.length };
    }
    const numeric = Number(seriesId.replace(/^sonarr-/, ''));
    const result = await runArrCommand(this.requireConfig(), 'v3', { name: 'SeriesSearch', seriesId: numeric }, `a search for ${missing.length} missing episodes`);
    return { ...result, count: missing.length };
  }

  /**
   * A whole-season search for every season of a show that is at least half missing (and missing four or more
   * episodes). Returns the seasons searched.
   */
  async searchPatchySeasons(seriesId: string): Promise<number[]> {
    const now = Date.now();
    const aired = (await this.getEpisodes(seriesId)).filter(e => e.monitored !== false && e.seasonNumber > 0 && (!e.airDate || Date.parse(e.airDate) <= now));
    const bySeason = new Map<number, { total: number; missing: number }>();
    for (const e of aired) {
      const row = bySeason.get(e.seasonNumber) ?? { total: 0, missing: 0 };
      row.total++; if (!e.hasFile) row.missing++;
      bySeason.set(e.seasonNumber, row);
    }
    const seasons = [...bySeason].filter(([, r]) => r.missing >= 4 && r.missing * 2 >= r.total).map(([n]) => n);
    const numeric = Number(seriesId.replace(/^sonarr-/, ''));
    for (const seasonNumber of seasons) {
      await runArrCommand(this.requireConfig(), 'v3', { name: 'SeasonSearch', seriesId: numeric, seasonNumber }, `a search for season ${seasonNumber}`);
    }
    return seasons;
  }

  /**
   * Search for every missing episode across the whole library, not just one show. RSS only catches a
   * release as it is published; a show added (or a search that failed) days or weeks ago otherwise just
   * sits missing forever with nothing retrying it.
   */
  async searchAllMissing(): Promise<{ success: boolean; message: string }> {
    return runArrCommand(this.requireConfig(), 'v3', { name: 'MissingEpisodeSearch' }, 'a search for every missing episode');
  }

  /** Rescan disk for new/changed files and refresh metadata ("Scan library"). */
  async scanLibrary(): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    for (const command of ['RescanSeries', 'RefreshSeries']) {
      const res = await fetch(`${url}/api/v3/command`, {
        method: 'POST',
        headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: command }),
        signal: AbortSignal.timeout(6000)
      });
      if (!res.ok) return { success: false, message: `Sonarr rejected the scan (status ${res.status}).` };
    }
    return { success: true, message: 'Sonarr is scanning for new files.' };
  }

  async listQualityProfiles(): Promise<QualityProfile[]> {
    return listQualityProfiles(this.requireConfig(), 'sonarr');
  }

  async getQualityProfileId(mediaId: string): Promise<number | null> {
    const numeric = Number(mediaId.startsWith('sonarr-') ? mediaId.slice(7) : mediaId);
    return Number.isInteger(numeric) ? currentQualityProfileId(this.requireConfig(), 'sonarr', numeric) : null;
  }

  /** Change a title's quality profile, optionally searching for that quality now. */
  async setQualityProfile(mediaId: string, profileId: number, search: boolean): Promise<{ success: boolean; message: string }> {
    const numeric = Number(mediaId.startsWith('sonarr-') ? mediaId.slice(7) : mediaId);
    if (!Number.isInteger(numeric)) return { success: false, message: 'Unknown title id.' };
    return changeQualityProfile(this.requireConfig(), 'sonarr', numeric, profileId, search);
  }

  async refreshMetadata(mediaId: string): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    const numericId = mediaId.startsWith('sonarr-') ? mediaId.slice('sonarr-'.length) : mediaId;
    const res = await fetch(`${url}/api/v3/command`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'SeriesSearch', seriesId: Number(numericId) }),
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return { success: false, message: `Sonarr could not search for that series (status ${res.status}).` };
    return { success: true, message: 'Sonarr search started.' };
  }

  /**
   * Episodes imported since a time, newest first, for the new-episode check. Pages stop at the first
   * record older than `since`, so a normal check reads one short page.
   */
  async getRecentImports(since: Date): Promise<SonarrImport[]> {
    const { url, apiKey } = this.requireConfig();
    const out: SonarrImport[] = [];
    for (let page = 1; page <= 5; page++) {
      const res = await fetch(`${url}/api/v3/history?page=${page}&pageSize=250&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) throw new Error(`Sonarr returned ${res.status} while listing history.`);
      const records = ((await res.json()) as { records?: Array<Record<string, unknown>> }).records ?? [];
      let reachedOld = false;
      for (const r of records) {
        const at = Date.parse(String(r.date ?? ''));
        if (!Number.isFinite(at)) continue;
        if (at <= since.getTime()) { reachedOld = true; break; }
        if (r.eventType !== 'downloadFolderImported') continue;
        const episode = (r.episode ?? {}) as { seasonNumber?: number; episodeNumber?: number };
        const series = (r.series ?? {}) as { id?: number; title?: string };
        const seriesNumber = r.seriesId ?? series.id;
        if (seriesNumber === undefined || seriesNumber === null) continue;
        const data = (r.data ?? {}) as { isUpgrade?: unknown };
        out.push({
          at: new Date(at).toISOString(),
          seriesId: `sonarr-${seriesNumber}`,
          seriesTitle: series.title ?? String(r.sourceTitle ?? 'Unknown show'),
          season: Number(episode.seasonNumber ?? 0),
          episode: Number(episode.episodeNumber ?? 0),
          upgrade: data.isUpgrade === true || String(data.isUpgrade).toLowerCase() === 'true'
        });
      }
      if (reachedOld || records.length < 250) break;
    }
    return out;
  }

  async getHistory(): Promise<{ events: { timestamp: Date; service: string; message: string }[] }> {
    return getArrHistory(this.requireConfig(), { service: 'sonarr', api: 'v3' });
  }
}
