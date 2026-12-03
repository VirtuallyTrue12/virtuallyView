import { completenessOf, isPartial, isQueueNote, isStalled, leadRow, partlyMessage, STALLED_HELP } from './queue-state.js';
import { getServerSettings } from './server-settings.js';
import { notify } from './notifications.js';
import { currentActor } from './user-context.js';
import { cinemaNotice, isStillInCinemas, type ReleaseDates } from './release-check.js';
import { retryTitle } from './retry.js';
import { checkWatchlist } from './watchlist.js';
import { checkNextSeasons } from './next-season.js';
import type { ProwlarrAdapter, SeasonMode } from '@virtuallyview/integrations';
import type { RadarrAdapter, SonarrAdapter, LidarrAdapter } from '@virtuallyview/integrations';
type RequestCandidate = Awaited<ReturnType<RadarrAdapter['lookupCandidates']>>[number];
import { getAdapter } from './registry.js';
import { createDownload, updateDownload } from './downloads.js';
import { actOnDownload, getDownloads } from './real-downloads.js';
import { all as dbAll, run as dbRun, transaction as dbTransaction } from '../db/app-db.js';
import { downloadsFree, spaceCheck } from './storage-planner.js';

export type RequestStatus =
  | 'pending'
  | 'searching'
  | 'downloading'
  | 'importing'
  | 'available'
  | 'failed'
  | 'cancelled';

export type MediaKind = 'movie' | 'series' | 'artist';

export interface RequestItem {
  id: string;
  title: string;
  year?: number;
  overview?: string;
  /** Artwork chosen when the request was made, so the list can show what it is about. */
  poster?: string;
  status: RequestStatus;
  service: string;
  mediaType: MediaKind;
  progress?: number;
  qualityProfile?: string;
  rootFolder?: string;
  requester?: string;
  requesterId?: string;
  message?: string;
  providerId?: string;
  /** Metadata identity retained in memory across retries; providerId above is the local library ID. */
  selectedProviderId?: string;
  metadataProvider?: RequestCandidate['provider'];
  /** Shows: whether every season was fetched at once or one season at a time. */
  seasonMode?: SeasonMode;
  /** A request for more of a show that is already in the library: one season, or every missing one. */
  season?: number | 'all';
  /** Added without a search; a proper release is downloaded when one appears. */
  waitForRelease?: boolean;
  /** When the media service was last asked to look for it, and how many times. */
  searchedAt?: string;
  searches?: number;
  events?: RequestEvent[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Rolling activity feed for a request (Perplexity-style "what is happening
 * right now"). Entries are real pipeline events only: they are appended when
 * the pipeline actually does something, never on a timer.
 */
export interface RequestEvent {
  at: string;
  text: string;
}

const MAX_EVENTS_PER_REQUEST = 30;

/** Append a real pipeline event to a request's rolling feed. */
export function logEvent(id: string, text: string): void {
  const request = requests.find(r => r.id === id);
  if (!request) return;
  const events = request.events ?? [];
  const last = events[events.length - 1];
  if (last?.text === text) return; // no duplicate consecutive lines
  events.push({ at: now(), text });
  request.events = events.slice(-MAX_EVENTS_PER_REQUEST);
  request.updatedAt = now();
}

const SERVICE_BY_TYPE: Record<MediaKind, { key: string; rootFolder: string }> = {
  movie: { key: 'radarr', rootFolder: '/media/movies' },
  series: { key: 'sonarr', rootFolder: '/media/tv' },
  artist: { key: 'lidarr', rootFolder: '/media/music' }
};

function adapterFor(mediaType: MediaKind): RadarrAdapter | SonarrAdapter | LidarrAdapter {
  return getAdapter<RadarrAdapter | SonarrAdapter | LidarrAdapter>(SERVICE_BY_TYPE[mediaType].key);
}

export async function lookupCandidates(title: string, mediaType: MediaKind = 'movie'): Promise<RequestCandidate[]> {
  return adapterFor(mediaType).lookupCandidates(title);
}

type LibraryItem = {
  id: string; title: string; year?: number; status?: string;
  provider?: { metadata?: Record<string, unknown> };
};

type RequestSelection = Awaited<ReturnType<RadarrAdapter['resolveCandidate']>>;

function matchesMetadata(item: LibraryItem, provider: RequestCandidate['provider'], id: string): boolean {
  const key = provider === 'tmdb' ? 'tmdbId' : provider === 'tvdb' ? 'tvdbId' : 'foreignArtistId';
  return String(item.provider?.metadata?.[key] ?? '') === id;
}

/**
 * What a download-queue row means for the request behind it. Every status the
 * queue can report is handled on purpose; nothing unknown is called "downloading".
 */
export function requestStateForQueue(queueStatus: string | undefined, queueMessage?: string, progress = 0): { status: RequestStatus; message?: string } {
  if (isStalled(queueStatus, queueMessage, progress)) return { status: 'downloading', message: STALLED_HELP };
  switch (queueStatus) {
    case 'downloading':
    case undefined: return { status: 'downloading' };
    case 'queued': return { status: 'downloading', message: 'Waiting in the download queue.' };
    case 'paused': return { status: 'downloading', message: 'Paused in the download client. Resume it from Downloads.' };
    case 'importing':
    case 'completed': return { status: 'importing' };
    case 'failed': return { status: 'searching', message: `The last download failed${queueMessage ? `: ${queueMessage}` : ''}. Another release is searched for.` };
    // Anything else (warning, delay, ...): it is in the queue, so it is not searching, but say what the queue said.
    default: {
      // Finished downloading but stuck: the trouble is the import, not the download.
      const finished = progress >= 100 && (queueStatus === 'warning' || queueStatus === 'error');
      return { status: finished ? 'importing' : 'downloading', message: queueMessage ? `Needs attention: ${queueMessage}` : `The download queue reports "${queueStatus}".` };
    }
  }
}

const downloadByRequest = new Map<string, string>();
/** When a "downloading" request first had nothing in the queue, so a brief gap around an import is not mistaken for a lost download. */
const missingSince = new Map<string, number>();
// When each partly-available request last asked its media manager for the missing parts.
const lastPartialSearch = new Map<string, number>();
const PARTIAL_SEARCH_EVERY_MS = 6 * 3_600_000;
export const LOST_DOWNLOAD_GRACE_MS = 90_000;
const lastLoggedProgress = new Map<string, number>();

const SERVICE_LABELS: Record<string, string> = { radarr: 'Radarr', sonarr: 'Sonarr', lidarr: 'Lidarr' };

let requests: RequestItem[] = [];
let seq = 100;

function now(): string {
  return new Date().toISOString();
}

function persist(): void {
  try {
    // One transaction: an interruption (crash, full disk) leaves the previous
    // list intact instead of an empty or half-written one.
    dbTransaction(() => {
      dbRun('DELETE FROM requests');
      for (const r of requests) {
        dbRun('INSERT INTO requests (id, payload, updated_at) VALUES (?, ?, ?)', r.id, JSON.stringify(r), r.updatedAt);
      }
    });
  } catch {
    // Persistence is best-effort; the in-memory ledger still works.
  }
}

function loadRequests(): void {
  try {
    const rows = dbAll<{ id: string; payload: string }>('SELECT id, payload FROM requests');
    const restored = rows
      .map(row => {
        try { return JSON.parse(row.payload) as RequestItem; } catch { return null; }
      })
      .filter((r): r is RequestItem => Boolean(r));
    if (restored.length) {
      requests = restored;
      seq = restored.reduce((max, r) => {
        const m = /^request-(\d+)$/.exec(r.id);
        return m ? Math.max(max, Number(m[1])) : max;
      }, 100) + 1;
    }
  } catch {
    // Fresh or corrupt store: start empty.
  }
}

loadRequests();

export function normalizeTitle(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

function patch(id: string, changes: Partial<RequestItem>) {
  requests = requests.map(r =>
    r.id === id ? { ...r, ...changes, updatedAt: now() } : r
  );
  persist();
}

function providerIdFrom(result: { success: boolean; message: string } | { success: boolean; message: string; mediaId?: string }): string | undefined {
  return 'mediaId' in result && typeof result.mediaId === 'string' ? result.mediaId : undefined;
}

const STATUS_LABELS: Record<RequestStatus, string> = {
  pending: 'Queued',
  searching: 'Searching release sources',
  downloading: 'Downloading',
  importing: 'Importing to library',
  available: 'Available in library',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

/** Append a status-transition event with the real service name. */
function logStatusChange(id: string, from: RequestStatus, to: RequestStatus): void {
  if (from === to) return;
  const mediaType = getRequest(id)?.mediaType ?? 'movie';
  const service = SERVICE_LABELS[SERVICE_BY_TYPE[mediaType].key] ?? 'media service';
  logEvent(id, `${STATUS_LABELS[to]} · ${service} checked`);
  const req = getRequest(id);
  if (req && (to === 'available' || to === 'failed')) {
    const link = req.mediaType === 'movie' ? `/movies/${req.providerId ?? ''}` : req.mediaType === 'series' ? `/series/${req.providerId ?? ''}` : `/music/${req.providerId ?? ''}`;
    notify({
      type: to === 'available' ? 'request.available' : 'request.failed',
      title: to === 'available' ? `${req.title} is ready to watch` : `${req.title} could not be added`,
      ...(req.message && to === 'failed' ? { body: req.message } : {}),
      link: to === 'available' && req.providerId ? link : '/requests',
      ...(req.requesterId ? { userId: req.requesterId } : { role: 'admin' as const })
    });
  }
}

/** Log download progress at most every 5 percentage points. */
function logProgress(id: string, progress: number): void {
  const previous = lastLoggedProgress.get(id);
  if (previous !== undefined && Math.abs(progress - previous) < 5) return;
  lastLoggedProgress.set(id, progress);
  if (progress > 0) logEvent(id, `Download progress ${Math.round(progress)}%`);
}



export function getRequests(): RequestItem[] {
  return requests.map(r => ({ ...r }));
}

/**
 * A search started from a title's page ("Search for this episode"): it shows up in Requests like any other, on
 * the title's existing request when there is one, so it can be followed until the download lands.
 */
export function noteSearch(providerId: string, title: string, what: string, mediaType: MediaKind = 'series', requester?: string): RequestItem {
  let request = requests.find(r => r.providerId === providerId && r.status !== 'cancelled');
  if (!request) {
    request = {
      id: `request-${seq++}`, title, status: 'searching', service: SERVICE_BY_TYPE[mediaType].key, mediaType, providerId,
      ...(requester ? { requester } : {}), events: [], createdAt: now(), updatedAt: now()
    };
    requests.unshift(request);
  }
  request.status = 'searching';
  request.message = `Looking for ${what}.`;
  request.searchedAt = now();
  request.searches = (request.searches ?? 0) + 1;
  logEvent(request.id, `Searching for ${what}`);
  persist();
  return { ...request };
}

export function getRequest(id: string): RequestItem | undefined {
  return requests.find(r => r.id === id);
}

export interface CreateRequestInput {
  title: string;
  year?: number;
  overview?: string;
  poster?: string;
  requester?: string;
  mediaType?: MediaKind;
  selectedProviderId?: string;
  /** Quality profile name chosen by the user (e.g. "Ultra-HD"). */
  qualityProfile?: string;
  /** For a film with no home release yet: 'wait' for a proper copy, or 'now' to take a camera copy. */
  releaseChoice?: 'wait' | 'now';
  /** Shows: 'whole' or 'season-by-season'. Left out, a show with 3 or more seasons goes season by season. */
  seasonMode?: SeasonMode;
}

export interface CreateRequestResult {
  ok: boolean;
  release?: ReleaseDates;
  request?: RequestItem;
  message?: string;
  code?: string;
  candidates?: RequestCandidate[];
}

/**
 * Library-first match for a requested title. The metadata lookup (TMDB etc.)
 * can fail on title formatting ("Batman, The" vs "The Batman") or when the
 * metadata service is unreachable, which made hero requests fail even when the
 * title was already tracked in the local *arr library. When an existing
 * library entry matches by normalized title (and year, when given), we never
 * need the metadata hop: trigger a search for the local entry and move on.
 */
async function findInLibrary(adapter: { getItems: () => Promise<unknown[]> }, title: string, year?: number): Promise<LibraryItem | undefined> {
  let items: unknown[] = [];
  try {
    items = await adapter.getItems();
  } catch {
    return undefined;
  }
  const wanted = normalizeTitle(title);
  const candidates = (items as LibraryItem[]).filter((m): m is LibraryItem => Boolean(m && m.title));
  const exact = candidates.find(m => normalizeTitle(m.title) === wanted && (year === undefined || m.year === year));
  if (exact) return exact;
  return candidates.find(m => normalizeTitle(m.title) === wanted);
}

type LibraryFallbackAdapter = {
  getItems: () => Promise<unknown[]>;
  refreshMetadata: (mediaId: string) => Promise<{ success: boolean; message: string }>;
};

/**
 * Library-only request path, used when the metadata lookup cannot produce a
 * selection (unreachable service, or no confident match). If the title is
 * already tracked locally, a search is started for the local entry; if it is
 * already available, the request is rejected as a duplicate instead. Returns
 * null when the title is not in the local library, so the caller reports the
 * original lookup outcome.
 */
/** A title already in the library but with parts missing (episodes, tracks) is not a duplicate request: it
 * becomes a search for the missing parts, tracked like any request, instead of a flat "already available". */
function requestRemainder(request: RequestItem, local: LibraryItem, title: string): CreateRequestResult | null {
  const partial = completenessOf(local as Parameters<typeof completenessOf>[0]);
  if (!isPartial(partial)) return null;
  patch(request.id, { status: 'searching', providerId: local.id, message: `${partlyMessage(partial)} Searching for the rest.`, searchedAt: now(), searches: 1 });
  logStatusChange(request.id, 'pending', 'searching');
  void retryTitle(local.id).catch(() => undefined);
  return { ok: true, request: getRequest(request.id), message: `"${title}" is partly in your library; the missing parts are being searched for.` };
}

async function tryLibraryFallback(
  adapter: LibraryFallbackAdapter,
  request: RequestItem,
  title: string,
  year?: number
): Promise<CreateRequestResult | null> {
  const local = await findInLibrary(adapter, title, year);
  if (!local) return null;
  if (local.status === 'available') {
    const remainder = requestRemainder(request, local as unknown as LibraryItem, local.title);
    if (remainder) return remainder;
    const message = `"${local.title}" is already in your library and available.`;
    patch(request.id, { status: 'failed', message });
    logStatusChange(request.id, 'pending', 'failed');
    return { ok: false, request: getRequest(request.id), message };
  }
  if (getRequest(request.id)?.status === 'cancelled') {
    return { ok: false, request: getRequest(request.id), message: 'Request was cancelled.' };
  }
  logEvent(request.id, `Found "${local.title}" in the library; starting a search`);
  const addResult = await adapter.refreshMetadata(local.id);
  if (getRequest(request.id)?.status === 'cancelled') {
    return { ok: false, request: getRequest(request.id), message: 'Request was cancelled.' };
  }
  if (!addResult.success) {
    patch(request.id, { status: 'failed', message: addResult.message });
    logStatusChange(request.id, 'pending', 'failed');
    logEvent(request.id, addResult.message);
    return { ok: false, request: getRequest(request.id), ...addResult };
  }
  logStatusChange(request.id, 'pending', 'searching');
  patch(request.id, { status: 'searching', progress: 5, providerId: local.id });
  return { ok: true, request: getRequest(request.id) };
}

/** Turn low-level fetch/JSON failures into something a person can act on. */
function friendlyServiceError(error: unknown, service: string): string {
  const raw = error instanceof Error ? error.message : 'The media service request failed.';
  if (/Unexpected token '<'|is not valid JSON|<!doctype/i.test(raw)) {
    return `${service} answered with a web page instead of data, so it is most likely down, restarting, or its URL/API key is wrong. Check Settings > Services, then retry.`;
  }
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|timed out|aborted/i.test(raw)) {
    return `${service} could not be reached (${raw}). Check that it is running, then retry.`;
  }
  return raw;
}

export async function createRequest(input: CreateRequestInput): Promise<CreateRequestResult> {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) return { ok: false, message: 'A title is required to request media.' };
  const mediaType = input.mediaType ?? 'movie';
  if (!Object.hasOwn(SERVICE_BY_TYPE, mediaType)) return { ok: false, message: 'Choose movie, series or artist.' };
  if (input.year !== undefined && (!Number.isInteger(input.year) || input.year < 1)) return { ok: false, message: 'Year must be a positive integer.' };
  if (input.selectedProviderId !== undefined && (typeof input.selectedProviderId !== 'string' || !input.selectedProviderId.trim())) {
    return { ok: false, message: 'Selected provider ID must be a non-empty string.' };
  }
  // The size is not known yet, so only a disk that is nearly full stops a request.
  const room = spaceCheck(await downloadsFree(), 0);
  if (!room.ok) return { ok: false, code: 'no_space', message: room.message };
  const actor = currentActor();
  const rules = getServerSettings().requests;
  if (actor.role === 'user' && rules.limit > 0) {
    const since = Date.now() - (rules.window === 'day' ? 86_400_000 : 7 * 86_400_000);
    const used = requests.filter(r => r.requesterId === actor.userId && r.status !== 'cancelled' && Date.parse(r.createdAt) >= since).length;
    if (used >= rules.limit) {
      return { ok: false, code: 'limit', message: `You have used your ${rules.limit} request${rules.limit === 1 ? '' : 's'} for this ${rules.window}. Ask an administrator or try again later.` } as CreateRequestResult;
    }
  }
  const { key: service, rootFolder } = SERVICE_BY_TYPE[mediaType];
  const chosenQuality = typeof input.qualityProfile === 'string' ? input.qualityProfile.trim() : '';
  const quality = chosenQuality || getServerSettings().defaultQuality?.[mediaType]?.trim() || 'Standard';
  const request: RequestItem = {
    id: `request-${seq++}`, title, year: input.year, overview: input.overview,
    ...(typeof input.poster === 'string' && /^(https?:\/\/|\/)/.test(input.poster) && input.poster.length < 600 ? { poster: input.poster } : {}),
    selectedProviderId: input.selectedProviderId, status: 'pending', service, mediaType,
    qualityProfile: quality, rootFolder, requester: input.requester ?? (actor.role === 'system' ? 'you' : actor.username), ...(actor.role !== 'system' ? { requesterId: actor.userId } : {}),
    createdAt: now(), updatedAt: now()
  };
  // Memory-only history would vanish on restart; persist so every device and
  // every session sees the same ledger.
  requests = [request, ...requests];
  persist();
  logEvent(request.id, `Request created for "${title}"`);
  const adapter = adapterFor(mediaType);
  try {
    logEvent(request.id, `Looking up metadata identity`);
    // The metadata lookup runs first and keeps the request contract: a
    // working lookup posts the selected identity, and ambiguous candidate
    // sets are surfaced so the user chooses. The local library is only
    // consulted when the lookup cannot produce a selection.
    let selection: RequestSelection;
    try {
      selection = await adapter.resolveCandidate({
        title, type: mediaType, year: input.year, selectedProviderId: input.selectedProviderId
      });
    } catch (lookupError) {
      // Lookup unreachable (offline metadata service, HTTP error). A title
      // that is already tracked locally can still be searched directly, so
      // requests from the hero survive the metadata hop being down.
      const fallback = await tryLibraryFallback(adapter, request, title, input.year);
      if (fallback) return fallback;
      throw lookupError;
    }
    if ('failure' in selection) {
      // Ambiguity is a real fork in the road: never auto-pick one, show the
      // candidates so the user decides.
      if (selection.failure.code === 'ambiguous') {
        patch(request.id, { status: 'failed', message: selection.failure.message });
        logStatusChange(request.id, 'pending', 'failed');
        logEvent(request.id, selection.failure.message);
        return { ok: false, request: getRequest(request.id), ...selection.failure };
      }
      // No confident metadata match (formatting, typo, missing release):
      // check the local library before declaring the request failed.
      const fallback = await tryLibraryFallback(adapter, request, title, input.year);
      if (fallback) return fallback;
      patch(request.id, { status: 'failed', message: selection.failure.message });
      logStatusChange(request.id, 'pending', 'failed');
      logEvent(request.id, selection.failure.message);
      return { ok: false, request: getRequest(request.id), ...selection.failure };
    }
    if (getRequest(request.id)?.status === 'cancelled') return { ok: false, request: getRequest(request.id), message: 'Request was cancelled.' };
    const candidate = selection.candidate;
    patch(request.id, { title: candidate.title, year: candidate.year, selectedProviderId: candidate.providerId, metadataProvider: candidate.provider });
    logEvent(request.id, `Matched "${candidate.title}" (${candidate.year ?? 'year unknown'}) via ${candidate.provider}`);
    const existing = requests.find(other => other.id !== request.id && other.mediaType === mediaType &&
      other.metadataProvider === candidate.provider && other.selectedProviderId === candidate.providerId &&
      !['cancelled', 'failed'].includes(other.status));
    if (existing) {
      requests = requests.filter(r => r.id !== request.id);
      persist();
      return { ok: true, request: { ...existing }, message: `A request for "${candidate.title}" is already being tracked.` };
    }
    const library = await adapter.getItems() as unknown as LibraryItem[];
    const matches = library.filter(m => matchesMetadata(m, candidate.provider, candidate.providerId));
    if (matches.length > 1) throw new Error('Multiple library entries have this metadata identity. Resolve the duplicates in the media manager before requesting.');
    const inLibrary = matches[0];
    if (inLibrary?.status === 'available') {
      const remainder = requestRemainder(request, inLibrary, candidate.title);
      if (remainder) return remainder;
      const message = `"${candidate.title}" is already in your library and available.`;
      patch(request.id, { status: 'failed', message });
      return { ok: false, request: getRequest(request.id), message };
    }
    if (getRequest(request.id)?.status === 'cancelled') return { ok: false, request: getRequest(request.id), message: 'Request was cancelled.' };
    // A film still in cinemas: say so before anything is added, and let the person choose.
    let waitForRelease = false;
    if (mediaType === 'movie' && !inLibrary) {
      if (input.releaseChoice === 'wait') {
        waitForRelease = true;
      } else if (input.releaseChoice !== 'now') {
        // A failed date lookup must never block a request: no warning, request as usual.
        let release: Awaited<ReturnType<RadarrAdapter['releaseInfo']>> = null;
        try { release = await (adapter as unknown as RadarrAdapter).releaseInfo(candidate.providerId); } catch { /* proceed without the warning */ }
        if (release && isStillInCinemas(release)) {
          requests = requests.filter(r => r.id !== request.id);
          persist();
          return { ok: false, code: 'unreleased', message: cinemaNotice(release), release, candidates: [candidate] } as CreateRequestResult;
        }
      }
    }
    if (waitForRelease) patch(request.id, { waitForRelease: true });
    // People without administrator rights may need approval before anything is added.
    if (actor.role === 'user' && rules.approval === 'users') {
      patch(request.id, { status: 'pending', message: 'Waiting for an administrator to approve this request.' });
      logEvent(request.id, 'Sent for approval');
      notify({ type: 'request.pending', role: 'admin', title: `${actor.username} requested ${candidate.title}`, body: 'Waiting for your approval.', link: '/requests' });
      return { ok: true, request: getRequest(request.id), message: `"${candidate.title}" was sent to an administrator for approval.` };
    }
    // Post the resolved identity so the manager adds the exact title. When
    // the title is already tracked as missing, the manager rejects the add
    // with a conflict; the existing entry is then searched instead, which is
    // what requesting an already-monitored title really means.
    const addResult = await adapter.add({ title: candidate.title, year: candidate.year, type: mediaType,
      selectedProviderId: candidate.providerId, qualityProfile: request.qualityProfile, qualityStrict: chosenQuality !== '',
      ...(input.seasonMode === 'whole' || input.seasonMode === 'season-by-season' ? { seasonMode: input.seasonMode } : {}), ...(waitForRelease ? { wait: true } : {}) });
    // Cancellation during an in-flight call must not be overwritten.
    if (getRequest(request.id)?.status === 'cancelled') return { ok: false, request: getRequest(request.id), message: 'Request was cancelled.' };
    if (!addResult.success) {
      if (inLibrary) {
        logEvent(request.id, `Already tracked in the library; starting a search`);
        const refresh = await adapter.refreshMetadata(inLibrary.id);
        if (getRequest(request.id)?.status === 'cancelled') return { ok: false, request: getRequest(request.id), message: 'Request was cancelled.' };
        if (refresh.success) {
          logStatusChange(request.id, 'pending', 'searching');
          patch(request.id, { status: 'searching', progress: 5, providerId: inLibrary.id });
          return { ok: true, request: getRequest(request.id) };
        }
        patch(request.id, { status: 'failed', message: refresh.message });
        logStatusChange(request.id, 'pending', 'failed');
        logEvent(request.id, refresh.message);
        return { ok: false, request: getRequest(request.id), ...refresh };
      }
      patch(request.id, { status: 'failed', message: addResult.message });
      logStatusChange(request.id, 'pending', 'failed');
      logEvent(request.id, addResult.message);
      return { ok: false, request: getRequest(request.id), ...addResult };
    }
    logStatusChange(request.id, 'pending', 'searching');
    if (waitForRelease) logEvent(request.id, 'Waiting for a proper release; it will be downloaded automatically');
    patch(request.id, {
      status: 'searching', progress: 5, providerId: inLibrary?.id ?? providerIdFrom(addResult),
      ...(waitForRelease ? { message: 'Waiting for a proper release. It will be downloaded automatically once one appears.' } : {}),
      ...(addResult.qualityProfile ? { qualityProfile: addResult.qualityProfile } : {}),
      ...(addResult.rootFolder ? { rootFolder: addResult.rootFolder } : {}),
      ...(mediaType === 'series' && addResult.seasonMode ? { seasonMode: addResult.seasonMode } : {})
    });
    return { ok: true, request: getRequest(request.id) };
  } catch (error) {
    const message = friendlyServiceError(error, service);
    if (getRequest(request.id)?.status !== 'cancelled') patch(request.id, { status: 'failed', message });
    logEvent(request.id, message);
    return { ok: false, request: getRequest(request.id), message };
  }
}

export async function approveRequest(id: string): Promise<RequestItem | null> {
  const target = getRequest(id);
  if (!target) return null;
  if (target.status !== 'pending' && target.status !== 'failed') return target;
  logEvent(id, 'Retry approved from the requests page');
  if (target.season !== undefined) return approveSeason(target);
  try {
    const adapter = adapterFor(target.mediaType);
    const selection = await adapter.resolveCandidate({
      title: target.title, year: target.year, type: target.mediaType, selectedProviderId: target.selectedProviderId
    });
    if ('failure' in selection) throw new Error(selection.failure.message);
    const candidate = selection.candidate;
    patch(id, { selectedProviderId: candidate.providerId, metadataProvider: candidate.provider, year: candidate.year });
    const library = await adapter.getItems() as unknown as LibraryItem[];
    const matches = library.filter(m => matchesMetadata(m, candidate.provider, candidate.providerId));
    if (matches.length > 1) throw new Error('Multiple library entries have this metadata identity. Resolve duplicates before retrying.');
    const inLibrary = matches[0];
    if (getRequest(id)?.status === 'cancelled') return getRequest(id)!;
    if (inLibrary?.status === 'available') {
      patch(id, { status: 'available', progress: 100, providerId: inLibrary.id, message: undefined });
      return getRequest(id)!;
    }
    const addResult = inLibrary ? await adapter.refreshMetadata(inLibrary.id) : await adapter.add({
      title: candidate.title, year: candidate.year, type: target.mediaType,
      selectedProviderId: candidate.providerId, qualityProfile: target.qualityProfile,
      ...(target.seasonMode ? { seasonMode: target.seasonMode } : {}), ...(target.waitForRelease ? { wait: true } : {})
    });
    if (getRequest(id)?.status === 'cancelled') return getRequest(id)!;
    if (!addResult.success) throw new Error(addResult.message);
    patch(id, { status: 'searching', progress: 5, message: undefined, providerId: inLibrary?.id ?? providerIdFrom(addResult) });
    if (target.requesterId && target.requesterId !== currentActor().userId) notify({ type: 'request.approved', userId: target.requesterId, title: `${target.title} was approved`, body: 'It is being searched for now.', link: '/requests' });
  } catch (error) {
    if (getRequest(id)?.status !== 'cancelled') patch(id, { status: 'failed', message: friendlyServiceError(error, target.service) });
  }
  return getRequest(id) ?? null;
}

/** More of a show already in the library (the next season, or every missing one), waiting for an administrator. */
export function addSeasonRequest(input: { seriesId: string; title: string; poster?: string; year?: number; season: number | 'all'; userId: string; username: string }): RequestItem {
  const open = requests.find(r => r.providerId === input.seriesId && r.season === input.season && ['pending', 'searching', 'downloading', 'importing'].includes(r.status));
  if (open) return open;
  const request: RequestItem = {
    id: `request-${seq++}`, title: input.title, year: input.year, poster: input.poster, status: 'pending', service: 'sonarr', mediaType: 'series',
    providerId: input.seriesId, season: input.season, seasonMode: 'season-by-season', requester: input.username, requesterId: input.userId,
    message: 'Waiting for an administrator to approve this request.', createdAt: now(), updatedAt: now()
  };
  requests = [request, ...requests];
  persist();
  logEvent(request.id, input.season === 'all' ? 'Asked for every season' : `Asked for season ${input.season}`);
  notify({ type: 'request.pending', role: 'admin', title: `${input.username} requested ${input.season === 'all' ? 'the whole of' : `season ${input.season} of`} ${input.title}`, body: 'Waiting for your approval.', link: '/requests' });
  return request;
}

async function approveSeason(target: RequestItem): Promise<RequestItem | null> {
  try {
    if (!target.providerId) throw new Error('The show is no longer in the library.');
    const result = await getAdapter<SonarrAdapter>('sonarr').monitorSeasons(target.providerId, target.season === 'all' ? 'all' : [target.season!]);
    if (!result.success) throw new Error(result.message);
    patch(target.id, { status: 'searching', progress: 5, message: undefined });
    if (target.requesterId && target.requesterId !== currentActor().userId) notify({ type: 'request.approved', userId: target.requesterId, title: `${target.title} was approved`, body: 'It is being searched for now.', link: '/requests' });
  } catch (error) {
    patch(target.id, { status: 'failed', message: friendlyServiceError(error, target.service) });
  }
  return getRequest(target.id) ?? null;
}

/**
 * Cancel a request AND stop what is downloading for it. Cancelling used to
 * change only this list, so a transfer could keep running. Files that were
 * already downloaded are left alone; the title itself stays in the media
 * service (removing it is a separate, deliberate action).
 */
export async function stopRequest(id: string): Promise<{ request: RequestItem; stoppedDownloads: number } | null> {
  const target = getRequest(id);
  if (!target) return null;
  let stopped = 0;
  if (target.providerId && target.status !== 'available') {
    try {
      const rows = (await getDownloads()).filter(row => row.mediaId === target.providerId && row.actions.includes('remove'));
      for (const row of rows) if ((await actOnDownload(row.id, 'remove')).success) stopped++;
    } catch { /* the download client is unreachable: the request is still cancelled */ }
  }
  const request = cancelRequest(id);
  return request ? { request, stoppedDownloads: stopped } : null;
}

export function cancelRequest(id: string): RequestItem | null {
  const target = getRequest(id);
  if (!target) return null;
  if (target.status === 'available' || target.status === 'cancelled') return target;
  logStatusChange(id, target.status, 'cancelled');
  patch(id, { status: 'cancelled', progress: undefined });
  if (target.status === 'pending' && target.requesterId && target.requesterId !== currentActor().userId) notify({ type: 'request.declined', userId: target.requesterId, title: `${target.title} was declined`, link: '/requests' });
  return getRequest(id) ?? null;
}

/**
 * Remove a request line entirely from the ledger (used for failed or
 * completed entries the user wants cleaned up). The media service is left
 * untouched; only the tracking entry is dropped.
 */
export function deleteRequest(id: string): boolean {
  const before = requests.length;
  requests = requests.filter(r => r.id !== id);
  if (requests.length === before) return false;
  persist();
  return true;
}

async function syncDownload(req: RequestItem, completedMovieId?: string) {
  const linkedId = downloadByRequest.get(req.id);
  if (req.status === 'downloading' || req.status === 'importing') {
    if (linkedId) {
      updateDownload(linkedId, {
        progress: req.progress ?? 0,
        status: req.status === 'importing' ? 'importing' : 'downloading'
      });
      return;
    }
    const download = createDownload({
      title: req.title,
      year: req.year,
      progress: req.progress ?? 0,
      status: req.status === 'importing' ? 'importing' : 'downloading'
    });
    downloadByRequest.set(req.id, download.id);
  } else if (req.status === 'available') {
    if (linkedId) {
      updateDownload(linkedId, { status: 'completed', progress: 100, mediaId: completedMovieId, mediaType: req.mediaType });
    }
  }
}

/**
 * Reconciles in-flight requests against each service's real queue and
 * library state, instead of simulating progress on a timer. Requests are
 * grouped by media type so each connected service is only queried once.
 */
export async function syncRequestsWithServices(): Promise<void> {
  // Requests carrying a note (partly available, or an old queue message) are looked at again until it clears.
  // A season waiting for approval must not be read as "available" just because earlier seasons are in the library.
  const active = requests.filter(r => !(r.season !== undefined && r.status === 'pending') && ['pending', 'searching', 'downloading', 'importing'].includes(r.status) || (r.status === 'available' && !!r.message));
  if (!active.length) return;

  const byType = new Map<MediaKind, RequestItem[]>();
  for (const req of active) {
    const list = byType.get(req.mediaType) ?? [];
    list.push(req);
    byType.set(req.mediaType, list);
  }

  for (const [mediaType, reqs] of byType) {
    const adapter = adapterFor(mediaType);
    let library: Array<LibraryItem & Parameters<typeof completenessOf>[0]> = [];
    let queue: Array<{ title?: string; mediaId?: string; progress?: number; status?: string; message?: string }> = [];
    try {
      library = (await adapter.getItems()) as unknown as typeof library;
      // The services report the reason in statusMessage; keep it, so the request says why.
      queue = ((await adapter.getQueue()) as unknown as Array<typeof queue[number] & { statusMessage?: string }>).map(q => ({ ...q, message: q.message ?? q.statusMessage }));
    } catch {
      continue;
    }

    for (const req of reqs) {
      // The request may have been deleted while this sync waited on the service (removing the title deletes
      // its request): the old non-null assertion threw, and this runs un-awaited, so it took the server down.
      const current = getRequest(req.id);
      if (!current || current.status === 'cancelled') continue;
      const before = current.status;
      const libraryMatches = library.filter(m => req.providerId ? m.id === req.providerId :
        req.selectedProviderId && req.metadataProvider ? matchesMetadata(m, req.metadataProvider, req.selectedProviderId) :
        normalizeTitle(m.title) === normalizeTitle(req.title) && m.year === req.year);
      const inLibrary = libraryMatches.length === 1 ? libraryMatches[0] : undefined;
      if (inLibrary && !req.providerId) patch(req.id, { providerId: inLibrary.id });
      // Release titles are not identities. Never attach a homonym's progress.
      const localId = req.providerId ?? inLibrary?.id;
      const queuedRows = localId ? queue.filter(q => q.mediaId === localId) : [];
      const partial = inLibrary ? completenessOf(inLibrary) : null;
      // Some of it is here, but more is on the way: it is not "available" yet, and the page must not say so.
      const stillArriving = isPartial(partial) && queuedRows.length > 0;
      if (inLibrary?.status === 'available' && !stillArriving) {
        logStatusChange(req.id, before, 'available');
        logEvent(req.id, 'Imported into the library and ready to play');
        lastLoggedProgress.delete(req.id);
        // A show or artist with parts missing that nothing is fetching keeps saying so, instead of claiming all
        // of it - and asks for the missing parts again itself (at most every few hours), rather than leaving a
        // half-downloaded series marked done until someone notices and searches by hand.
        const kind = (inLibrary as { type?: string }).type;
        const note = isPartial(partial) && (kind === 'artist' || kind === 'series')
          ? `${partlyMessage(partial)} The rest is being searched for again automatically.` : undefined;
        if (note && localId && Date.now() - (lastPartialSearch.get(req.id) ?? 0) > PARTIAL_SEARCH_EVERY_MS) {
          lastPartialSearch.set(req.id, Date.now());
          void retryTitle(localId).catch(() => undefined);
        }
        patch(req.id, { status: 'available', progress: isPartial(partial) ? Math.round((partial.have / partial.total) * 100) : 100, message: note });
        const mediaId = (inLibrary as unknown as { id: string }).id;
        await syncDownload(getRequest(req.id)!, mediaId);
        continue;
      }
      const queued = leadRow(queuedRows);
      if (queued) {
        const mapped = requestStateForQueue(queued.status, queued.message, queued.progress ?? 0);
        logStatusChange(req.id, before, mapped.status);
        const active = queuedRows.filter(q => !['warning', 'failed', 'completed'].includes(q.status ?? ''));
        const measured = (active.length ? active : queuedRows).map(q => q.progress ?? 0);
        const progress = measured.length ? Math.round(measured.reduce((a, b) => a + b, 0) / measured.length) : (req.progress ?? 0);
        if (mapped.status === 'downloading') logProgress(req.id, progress);
        // A note the queue put there earlier goes once the queue stops saying it; other notes stay.
        const old = getRequest(req.id)?.message;
        const keepNothingFound = mapped.message === undefined && (old?.startsWith(NOTHING_FOUND_PREFIX) || isQueueNote(old));
        const message = stillArriving && partial.have > 0 ? `${partlyMessage(partial)} ${mapped.message ?? 'Still fetching the rest.'}` : mapped.message ?? (keepNothingFound ? undefined : getRequest(req.id)?.message);
        patch(req.id, { status: mapped.status, progress, message });
        missingSince.delete(req.id);
        await syncDownload(getRequest(req.id)!);
      } else if (getRequest(req.id)?.status === 'downloading' && localId) {
        // It says "downloading", but the queue has nothing for it: the download was removed or rejected.
        // Without this the request would say "downloading 0%" for ever.
        const first = missingSince.get(req.id) ?? Date.now();
        missingSince.set(req.id, first);
        if (Date.now() - first > LOST_DOWNLOAD_GRACE_MS) {
          missingSince.delete(req.id);
          logStatusChange(req.id, 'downloading', 'searching');
          logEvent(req.id, 'The download is no longer in the queue; searching for another');
          patch(req.id, { status: 'searching', progress: 0, message: 'The download went missing from the queue, so a new one is being searched for.', searchedAt: now(), searches: (getRequest(req.id)?.searches ?? 0) + 1 });
          void retryTitle(localId).catch(() => undefined);
        }
      }
    }
  }
}

// A request can sit in "searching" for ever when no source has the title: the
// media services search once when a title is added and afterwards only watch
// for new uploads. Say so after a while, and search again now and then, so a
// request succeeds by itself once a better source is added.
const NOTHING_YET_MS = 15 * 60 * 1000;
const FIRST_RETRY_MS = 30 * 60 * 1000;
const RETRY_MS = 6 * 60 * 60 * 1000;
export const NOTHING_FOUND_PREFIX = 'Nothing found yet';

const CATEGORY_FOR: Record<MediaKind, number> = { movie: 2000, series: 5000, artist: 3000 };
const KIND_WORD: Record<MediaKind, string> = { movie: 'movies', series: 'TV shows', artist: 'music' };

/** Working sources (enabled, not failing), and which of them carry each kind of media. Null when Prowlarr is unreachable. */
/** The narrow sources a fresh install starts with (provision-stack.mjs): public archives, not general trackers. */
const STARTER_SOURCES = new Set(['internetarchive', 'linuxtracker', 'btetree']);

async function workingSources(): Promise<{ count: number; covers: (kind: MediaKind) => boolean; onlyStarter: boolean } | null> {
  try {
    const list = (await getAdapter<ProwlarrAdapter>('prowlarr').listIndexers()).filter(i => i.enabled && !i.failingUntil);
    // A source that does not say what it carries is given the benefit of the doubt.
    return {
      count: list.length,
      covers: kind => list.some(i => !i.categories || i.categories.includes(CATEGORY_FOR[kind])),
      // Internet Archive does list film and TV categories (public-domain titles), so categories alone could not tell
      // that a fresh install has no general source at all - confirmed live.
      onlyStarter: list.length > 0 && list.every(i => STARTER_SOURCES.has(i.definitionName.toLowerCase()))
    };
  } catch {
    return null;
  }
}

/**
 * What to tell someone whose request has found nothing for a while. A fresh install only has three narrow
 * sources (an archive, a Linux tracker and live-concert recordings), so a film or a show can never be found
 * there - and the old message ("none of your places to search has it under that name") blamed the title.
 */
export function nothingFoundMessage(sources: Awaited<ReturnType<typeof workingSources>>, kind: MediaKind): string {
  if (sources && sources.count === 0) return `${NOTHING_FOUND_PREFIX}: none of your places to search is answering. Add one under Settings > Indexers. It is searched again automatically.`;
  if (sources && (!sources.covers(kind) || (sources.onlyStarter && kind !== 'artist'))) return `${NOTHING_FOUND_PREFIX}: none of your places to search carries ${KIND_WORD[kind]}${sources.onlyStarter ? ' (a new install starts with public archives only)' : ''}. Add sources under Settings > Indexers ("Add all working public sources" adds every public one that answers). It is searched again automatically.`;
  return `${NOTHING_FOUND_PREFIX}: none of your places to search has it under that name. It is searched again automatically every 6 hours. Administrators can also pick a release by hand: open this request and press "Find a release myself".`;
}

export async function reviewStuckSearches(now = Date.now()): Promise<void> {
  const stuck = requests.filter(r => r.status === 'searching' && r.providerId && !r.waitForRelease);
  if (!stuck.length) return;
  let sources: Awaited<ReturnType<typeof workingSources>> | undefined;
  for (const req of stuck) {
    const since = Date.parse(req.searchedAt ?? req.createdAt);
    if (!Number.isFinite(since)) continue;
    const waited = now - since;
    if (waited >= NOTHING_YET_MS && !req.message?.startsWith(NOTHING_FOUND_PREFIX)) {
      if (sources === undefined) sources = await workingSources();
      const message = nothingFoundMessage(sources, req.mediaType);
      patch(req.id, { message });
      logEvent(req.id, 'No source has it yet');
    }
    if (waited >= ((req.searches ?? 0) === 0 ? FIRST_RETRY_MS : RETRY_MS)) {
      const result = await retryTitle(req.providerId!).catch(() => ({ success: false, message: '' }));
      patch(req.id, { searchedAt: new Date(now).toISOString(), searches: (req.searches ?? 0) + 1 });
      if (result.success) logEvent(req.id, 'Searched again automatically');
    }
  }
}

export function startRequestSync(intervalMs = 15000): NodeJS.Timeout {
  let reviewing = false;
  return setInterval(() => {
    void syncRequestsWithServices().catch(() => undefined);
    void checkWatchlist().catch(() => undefined);
    void checkNextSeasons().catch(() => undefined);
    if (reviewing) return;
    reviewing = true;
    void reviewStuckSearches().catch(() => undefined).finally(() => { reviewing = false; });
  }, intervalMs);
}
