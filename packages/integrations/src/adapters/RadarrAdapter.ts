import { IntegrationAdapter } from '../adapter-interface.js';
import { Media, MediaStatus, Download } from '@virtuallyview/types';
import { joinApiUrl, lookupRequestCandidates, selectRequestCandidate, resolveAddTargets, listUnmappedFolders, listRootFolders, listQualityProfiles, changeQualityProfile, currentQualityProfileId, runArrCommand, arrHealthCheck, type QualityProfile, type RequestSelectionInput, type RequestAddResult } from '../request-identity.js';
import { getArrQueue, removeArrQueueItem, getArrHistory } from '../arr-common.js';
import { setMinimumSeeders, type MinimumSeedersResult } from '../indexer-seeders.js';
import { TtlCache } from '../ttl-cache.js';
import { radarrRatings } from '../arr-ratings.js';
import { artProxyUrl } from '../art-proxy.js';


export interface ReleaseInfo { status?: string | undefined; inCinemas?: string | undefined; digitalRelease?: string | undefined; physicalRelease?: string | undefined }

/** One film from Radarr's discover list: what a person could request, with its own metadata. */
export interface DiscoverMovie {
  tmdbId: number;
  title: string;
  year?: number;
  overview?: string;
  poster?: string;
  backdrop?: string;
  genres: string[];
  runtime?: number;
  certification?: string;
  studio?: string;
  collection?: string;
  language?: string;
  youtubeTrailerId?: string;
  /** Best of the IMDb / TMDB scores, 0 to 10. */
  rating?: number;
  popularity: number;
  isTrending: boolean;
  isPopular: boolean;
  isRecommendation: boolean;
  isExcluded: boolean;
  /** What Radarr knows about when it comes out. */
  status?: string;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
}

/** Radarr's discover list rows, reduced to what Discover uses (artwork goes through the art proxy at a card-friendly size). */
export function parseDiscoverMovies(rows: unknown): DiscoverMovie[] {
  if (!Array.isArray(rows)) return [];
  const image = (row: { images?: Array<{ coverType?: string; remoteUrl?: string }> }, type: string, size: string) => {
    const url = row.images?.find(i => i.coverType === type)?.remoteUrl;
    return url ? artProxyUrl(url.replace('/original/', `/${size}/`)) : undefined;
  };
  return rows.flatMap((raw: Record<string, any>) => {
    if (!raw || typeof raw.title !== 'string' || !Number.isInteger(raw.tmdbId) || raw.tmdbId <= 0) return [];
    const scores = [raw.ratings?.imdb?.value, raw.ratings?.tmdb?.value].filter((v): v is number => typeof v === 'number' && v > 0);
    const poster = image(raw, 'poster', 'w500');
    const backdrop = image(raw, 'fanart', 'w1280');
    return [{
      tmdbId: raw.tmdbId, title: raw.title,
      ...(raw.year ? { year: raw.year } : {}),
      ...(raw.overview ? { overview: raw.overview } : {}),
      ...(poster ? { poster } : {}), ...(backdrop ? { backdrop } : {}),
      genres: Array.isArray(raw.genres) ? raw.genres.filter((g: unknown) => typeof g === 'string') : [],
      ...(raw.runtime ? { runtime: raw.runtime } : {}),
      ...(raw.certification ? { certification: raw.certification } : {}),
      ...(raw.studio ? { studio: raw.studio } : {}),
      ...(typeof raw.collection?.title === 'string' && raw.collection.title ? { collection: raw.collection.title } : {}),
      ...(raw.originalLanguage?.name ? { language: raw.originalLanguage.name } : {}),
      ...(raw.youTubeTrailerId ? { youtubeTrailerId: raw.youTubeTrailerId } : {}),
      ...(scores.length ? { rating: Math.max(...scores) } : {}),
      ...(raw.status ? { status: raw.status } : {}),
      ...(raw.inCinemas ? { inCinemas: raw.inCinemas } : {}), ...(raw.digitalRelease ? { digitalRelease: raw.digitalRelease } : {}),
      ...(raw.physicalRelease ? { physicalRelease: raw.physicalRelease } : {}),
      popularity: Number(raw.popularity) || 0,
      isTrending: !!raw.isTrending, isPopular: !!raw.isPopular, isRecommendation: !!raw.isRecommendation, isExcluded: !!raw.isExcluded
    }];
  });
}

/** "1:26:03" to seconds. */
function clockToSeconds(clock: string | undefined): number | undefined {
  const parts = clock?.split(':').map(Number);
  if (!parts || parts.length < 2 || parts.some(n => !Number.isFinite(n))) return undefined;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export class RadarrAdapter implements IntegrationAdapter<{ url: string; apiKey: string }> {
  id = 'radarr';
  name = 'Radarr';
  private config: { url: string; apiKey: string } | null = null;
  // getItem(id) - "which movie is this stream request for" - fetched and re-parsed the entire library on
  // every call (there is no single-movie lookup here), which a byte-range player then does again for
  // every range of a file. A library of any real size made that tens to hundreds of full-catalogue Radarr
  // calls over one playback. The single key ('all') mirrors the single upstream endpoint used either way.
  private libraryCache = new TtlCache<Media[]>(10_000, 1, 5 * 60_000);
  // The discover list takes seconds to build and changes slowly: a few hours fresh, and an old copy still serves while Radarr is down.
  private discoverCache = new TtlCache<DiscoverMovie[]>(3 * 3_600_000, 1, 24 * 3_600_000);

  async connect(config: { url: string; apiKey: string }) {
    this.config = config;
    this.libraryCache.clear();
    this.discoverCache.clear();
    return { connected: true, message: 'Connected to Radarr' };
  }

  async disconnect() {
    this.config = null;
    this.libraryCache.clear();
  }

  async healthCheck() {
    return arrHealthCheck(this.config, 'v3');
  }

  /** Radarr's own discover list (recommendations, trending, popular), for the Discover page. */
  async discoverMovies(): Promise<DiscoverMovie[]> {
    return this.discoverCache.get('all', async () => {
      const { url, apiKey } = this.requireConfig();
      const res = await fetch(`${url}/api/v3/importlist/movie?includeRecommendations=true&includeTrending=true&includePopular=true`, {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(90_000)
      });
      if (!res.ok) throw new Error(`Radarr returned ${res.status} for its discover list.`);
      return parseDiscoverMovies(await res.json());
    });
  }

  /** Library films with a release date between the two days (Radarr's calendar). */
  async calendar(start: string, end: string): Promise<DiscoverMovie[]> {
    const { url, apiKey } = this.requireConfig();
    const res = await fetch(`${url}/api/v3/calendar?start=${start}&end=${end}&unmonitored=true`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Radarr returned ${res.status} for its calendar.`);
    return parseDiscoverMovies(await res.json());
  }

  async setMinimumSeeders(minimum: number): Promise<MinimumSeedersResult> {
    if (!this.config) return { success: false, message: 'Radarr is not connected.', updated: 0, skipped: 0 };
    return setMinimumSeeders(this.config, minimum, '/api/v3');
  }

  /**
   * Search for every missing movie across the whole library, not just one title. RSS only catches a
   * release as it is published; a movie added (or a search that failed) days or weeks ago otherwise
   * just sits missing forever with nothing retrying it.
   */
  async searchAllMissing(): Promise<{ success: boolean; message: string }> {
    return runArrCommand(this.requireConfig(), 'v3', { name: 'MissingMoviesSearch' }, 'a search for every missing movie');
  }

  async getStatus() {
    const health = await this.healthCheck();
    return {
      name: 'Radarr',
      adapter: 'radarr',
      enabled: true,
      healthStatus: health.status,
      url: this.config?.url ?? 'http://localhost:7878',
      lastSync: new Date()
    };
  }

  private requireConfig(): { url: string; apiKey: string } {
    if (!this.config) throw new Error('Radarr is not connected. Add its URL and API key in Settings.');
    return this.config;
  }

  private async fetchRemote(query: string): Promise<Media[]> {
    const all = await this.libraryCache.get('all', () => this.fetchAllRemote());
    const q = query.trim().toLowerCase();
    return q ? all.filter(m => m.title.toLowerCase().includes(q)) : all;
  }

  private async fetchAllRemote(): Promise<Media[]> {
    const { url, apiKey } = this.requireConfig();
    const res = await fetch(`${url}/api/v3/movie`, {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) throw new Error(`Radarr returned ${res.status} while listing movies.`);

    const data = (await res.json()) as Array<{
      id?: number;
      title?: string;
      originalTitle?: string;
      year?: number;
      tmdbId?: number;
      imdbId?: string;
      overview?: string;
      runtime?: number;
      ratings?: {
        value?: number;
        imdb?: { value?: number; votes?: number };
        tmdb?: { value?: number; votes?: number };
        rottenTomatoes?: { value?: number; votes?: number };
        metacritic?: { value?: number; votes?: number };
      };
      genres?: string[];
      hasFile?: boolean;
      images?: Array<{ coverType: string; url: string; remoteUrl?: string }>;
      studio?: string;
      certification?: string;
      collection?: { title?: string };
      inCinemas?: string;
      digitalRelease?: string;
      physicalRelease?: string;
      movieFile?: { id?: number; path?: string; size?: number; sceneName?: string; quality?: { quality?: { name?: string } }; mediaInfo?: { runTime?: string } };
      added?: string;
    }>;

    return data
      .filter(m => m.title)
      .map(m => {
        const images = m.images ?? [];
        const posterImage = images.find(i => i.coverType === 'poster');
        const backdropImage = images.find(i => i.coverType === 'fanart');
        const posterRaw = posterImage?.remoteUrl ?? posterImage?.url ?? '';
        const backdropRaw = backdropImage?.remoteUrl ?? backdropImage?.url ?? '';
        const baseUrl = url.replace(/\/api\/v3\/?$/, '').replace(/radarr:\d+/, 'localhost:7878');
        const poster = posterRaw.startsWith('http') ? posterRaw : posterRaw ? `${baseUrl}${posterRaw}` : '';
        const backdrop = backdropRaw.startsWith('http') ? backdropRaw : backdropRaw ? `${baseUrl}${backdropRaw}` : '';
        const hasFile = !!m.hasFile;
        return {
          id: `radarr-${m.id}`,
          title: m.title as string,
          originalTitle: m.originalTitle,
          type: 'movie' as const,
          year: m.year,
          status: (hasFile ? 'available' : 'missing') as MediaStatus,
          quality: m.movieFile?.quality?.quality?.name,
          provider: { name: 'Radarr', id: m.id as number, metadata: { tmdbId: m.tmdbId, imdbId: m.imdbId } },
          artwork: { poster, backdrop },
          genres: m.genres ?? [],
          // Radarr's own scores sit under tmdb and imdb (out of 10); a plain value is what older versions sent.
          rating: m.ratings?.tmdb?.value || m.ratings?.imdb?.value || m.ratings?.value,
          ratings: radarrRatings(m.ratings),
          overview: m.overview,
          fileInfo: m.movieFile ? {
            path: m.movieFile.path, size: m.movieFile.size,
            releaseName: m.movieFile.sceneName, runtimeSeconds: clockToSeconds(m.movieFile.mediaInfo?.runTime)
          } : undefined,
          release: { inCinemas: m.inCinemas, digitalRelease: m.digitalRelease, physicalRelease: m.physicalRelease },
          studio: m.studio,
          certification: m.certification,
          collection: m.collection?.title,
          runtime: m.runtime,
          createdAt: m.added ? new Date(m.added) : new Date(),
          updatedAt: m.added ? new Date(m.added) : new Date()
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
    try {
      if (this.config?.apiKey) {
        const all = await this.fetchRemote('');
        const found = all.find(m => m.id === id);
        if (found) return found;
      }
    } catch {
      // adapter disconnected: no fallback
    }
    return null;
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
    return lookupRequestCandidates(this.requireConfig(), 'radarr', title);
  }

  async resolveCandidate(req: RequestSelectionInput) {
    return selectRequestCandidate(await this.lookupCandidates(req.title), req);
  }

  async add(req: RequestSelectionInput): Promise<RequestAddResult> {
    const { url, apiKey } = this.requireConfig();
    const selection = await this.resolveCandidate(req).catch(error => ({ failure: {
      success: false, message: error instanceof Error ? error.message : 'Radarr metadata lookup failed.'
    } }));
    if ('failure' in selection) return selection.failure;
    const match = selection.candidate;

    // Never guess profile IDs or folder paths: ask the connected Radarr what
    // it actually has, using the request's preferred profile name when given.
    const targets = await resolveAddTargets({ url, apiKey }, 'radarr', req.qualityProfile, req.qualityStrict)
      .catch(error => ({ failure: {
        success: false, message: error instanceof Error ? error.message : 'Radarr could not read its add settings.'
      } }));
    if ('failure' in targets) return targets.failure;

    const addRes = await fetch(`${url}/api/v3/movie`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tmdbId: Number(match.providerId),
        title: match.title,
        qualityProfileId: targets.qualityProfileId,
        rootFolderPath: targets.rootFolderPath,
        monitored: true,
        ...(req.existingPath ? { path: req.existingPath } : {}),
        ...(req.wait ? { minimumAvailability: 'released' } : {}),
        addOptions: { searchForMovie: !req.wait && !req.existingPath }
      }),
      signal: AbortSignal.timeout(4000)
    });
    if (!addRes.ok) {
      const body = await addRes.text().catch(() => '');
      return { success: false, message: `Radarr rejected the add request (status ${addRes.status}). ${body}`.trim() };
    }
    const json = (addRes as unknown as { json?: () => Promise<unknown> }).json;
    const added = typeof json === 'function' ? await json.call(addRes) as { id?: number } : {};
    return {
      success: true, mediaId: added.id ? `radarr-${added.id}` : undefined,
      qualityProfile: targets.qualityProfileName, rootFolder: targets.rootFolderPath,
      message: `Queued "${match.title}" in Radarr`
    };
  }

  /** Release dates for a TMDB id, so a request can warn when only camera copies exist. */
  async releaseInfo(tmdbId: string): Promise<ReleaseInfo | null> {
    const { url, apiKey } = this.requireConfig();
    const res = await fetch(joinApiUrl(url, `/api/v3/movie/lookup/tmdb`) + `?tmdbId=${encodeURIComponent(tmdbId)}`, {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) return null;
    const row = (await res.json()) as { status?: string; inCinemas?: string; digitalRelease?: string; physicalRelease?: string };
    return { status: row.status, inCinemas: row.inCinemas, digitalRelease: row.digitalRelease, physicalRelease: row.physicalRelease };
  }

  /**
   * The imported file is wrong (mislabeled release, wrong film): mark the grab
   * as failed so that release is never picked again, delete the file, and
   * search for another.
   */
  async replaceFile(mediaId: string): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    const numeric = Number(mediaId.startsWith('radarr-') ? mediaId.slice(7) : mediaId);
    if (!Number.isInteger(numeric)) return { success: false, message: 'Unknown title id.' };
    const headers = { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' };
    const movieRes = await fetch(`${url}/api/v3/movie/${numeric}`, { headers, signal: AbortSignal.timeout(8000) });
    if (!movieRes.ok) return { success: false, message: `Radarr could not read that movie (status ${movieRes.status}).` };
    const movie = (await movieRes.json()) as { movieFile?: { id?: number } };
    const history = await fetch(`${url}/api/v3/history/movie?movieId=${numeric}`, { headers, signal: AbortSignal.timeout(8000) });
    if (history.ok) {
      const events = (await history.json()) as Array<{ id?: number; eventType?: string; date?: string }>;
      const grab = events.filter(e => e.eventType === 'grabbed').sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      if (grab?.id) await fetch(`${url}/api/v3/history/failed/${grab.id}`, { method: 'POST', headers, signal: AbortSignal.timeout(8000) }).catch(() => undefined);
    }
    if (movie.movieFile?.id) {
      await fetch(`${url}/api/v3/moviefile/${movie.movieFile.id}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(15000) }).catch(() => undefined);
    }
    const search = await fetch(`${url}/api/v3/command`, {
      method: 'POST', headers, body: JSON.stringify({ name: 'MoviesSearch', movieIds: [numeric] }), signal: AbortSignal.timeout(8000)
    });
    if (!search.ok) return { success: false, message: `The file was removed, but Radarr could not start a new search (status ${search.status}).` };
    return { success: true, message: 'The bad file was removed and a new search started.' };
  }

  async remove(mediaId: string, deleteFiles = false): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    const numericId = mediaId.startsWith('radarr-') ? mediaId.slice('radarr-'.length) : mediaId;
    const res = await fetch(`${url}/api/v3/movie/${numericId}?deleteFiles=${deleteFiles}`, {
      method: 'DELETE',
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) {
      return { success: false, message: `Radarr could not remove the movie (status ${res.status}).` };
    }
    return { success: true, message: 'Removed from Radarr.' };
  }

  async getQueue(): Promise<Download[]> {
    return getArrQueue(this.requireConfig(), { service: 'radarr', api: 'v3' }, 'movieId');
  }

  /** The film's cast in billing order, with portraits, from Radarr's own metadata. */
  async getCast(radarrId: string | number): Promise<Array<{ name: string; role: string; photo: string }>> {
    const { url, apiKey } = this.requireConfig();
    const numeric = String(radarrId).replace(/^radarr-/, '');
    const res = await fetch(`${url}/api/v3/credit?movieId=${encodeURIComponent(numeric)}`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const credits = (await res.json()) as Array<{ personName?: string; character?: string; type?: string; order?: number; images?: Array<{ coverType?: string; remoteUrl?: string }> }>;
    return credits.filter(c => c.type === 'cast' && c.personName)
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      .map(c => ({ name: c.personName!, role: c.character ?? '', photo: (c.images ?? []).find(i => i.coverType === 'headshot')?.remoteUrl?.replace('/original/', '/w185/') ?? '' }));
  }

  async removeQueueItem(queueId: string, blocklist = false): Promise<{ success: boolean; message: string }> {
    return removeArrQueueItem(this.requireConfig(), { service: 'radarr', api: 'v3' }, queueId, blocklist);
  }

  /** Rescan disk for new/changed files and refresh metadata ("Scan library"). */
  async scanLibrary(): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    for (const command of ['RescanMovie', 'RefreshMovie']) {
      const res = await fetch(`${url}/api/v3/command`, {
        method: 'POST',
        headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: command }),
        signal: AbortSignal.timeout(6000)
      });
      if (!res.ok) return { success: false, message: `Radarr rejected the scan (status ${res.status}).` };
    }
    return { success: true, message: 'Radarr is scanning for new files.' };
  }

  async listQualityProfiles(): Promise<QualityProfile[]> {
    return listQualityProfiles(this.requireConfig(), 'radarr');
  }

  async getQualityProfileId(mediaId: string): Promise<number | null> {
    const numeric = Number(mediaId.startsWith('radarr-') ? mediaId.slice(7) : mediaId);
    return Number.isInteger(numeric) ? currentQualityProfileId(this.requireConfig(), 'radarr', numeric) : null;
  }

  /** Change a title's quality profile, optionally searching for that quality now. */
  async setQualityProfile(mediaId: string, profileId: number, search: boolean): Promise<{ success: boolean; message: string }> {
    const numeric = Number(mediaId.startsWith('radarr-') ? mediaId.slice(7) : mediaId);
    if (!Number.isInteger(numeric)) return { success: false, message: 'Unknown title id.' };
    return changeQualityProfile(this.requireConfig(), 'radarr', numeric, profileId, search);
  }

  async refreshMetadata(mediaId: string): Promise<{ success: boolean; message: string }> {
    const { url, apiKey } = this.requireConfig();
    const numericId = mediaId.startsWith('radarr-') ? mediaId.slice('radarr-'.length) : mediaId;
    const res = await fetch(`${url}/api/v3/command`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'MoviesSearch', movieIds: [Number(numericId)] }),
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return { success: false, message: `Radarr could not search for that movie (status ${res.status}).` };
    return { success: true, message: 'Radarr search started.' };
  }

  async getHistory(): Promise<{ events: { timestamp: Date; service: string; message: string }[] }> {
    return getArrHistory(this.requireConfig(), { service: 'radarr', api: 'v3' });
  }
}
