import { softwareRendering } from './perf';

export interface MediaItem {
  id: string;
  title: string;
  type?: string;
  year?: number;
  status?: string;
  quality?: string;
  rating?: number;
  runtime?: number;
  genres?: string[];
  overview?: string;
  tagline?: string;
  releaseDate?: string;
  language?: string;
  streamUrl?: string;
  cast?: { name: string; role: string; photo?: string }[];
  director?: { name: string }[];
  artwork?: { poster?: string; backdrop?: string };
  albumCount?: number;
  trackFileCount?: number;
  totalTrackCount?: number;
  sizeOnDisk?: number;
  watchProgress?: number;
  /** Why a "For you" card is shown. */
  reason?: string;
  createdAt?: string;
  favorite?: boolean;
  watched?: boolean;
  /** This viewer's thumb: 1 up, -1 down, 0 none. */
  myThumb?: 1 | -1 | 0;
  /** Critic and audience scores (movies from Radarr, shows from Sonarr). */
  ratings?: Partial<Record<'imdb' | 'tmdb' | 'rottenTomatoes' | 'metacritic' | 'tvdb', { value: number; votes?: number }>>;
  /** Position on the "Top 10 in Your Home" rail, 1 to 10. */
  rank?: number;
  certification?: string;
  collection?: string;
  studio?: string;
  /** Set on Next Up tiles, such as "S2 E4". */
  nextEpisode?: string;
  warnings?: Array<{ code: 'in-cinemas' | 'camera-copy' | 'suspect-file'; message: string }>;
}

export interface DownloadItem {
  id: string;
  sourceClient?: string;
  reportedBy?: string[];
  actions?: Array<'pause' | 'resume' | 'remove' | 'delete-files'>;
  title: string;
  year?: number;
  progress: number;
  status: string;
  speed?: string;
  eta?: string;
  size?: string;
  savePath?: string;
  mediaId?: string;
  mediaType?: string;
  requestId?: string;
  artwork?: { poster?: string; backdrop?: string };
  rawTitle?: string;
  qualityLabel?: string;
  message?: string;
}

export interface HeroCandidate extends MediaItem {
  tagline: string;
  inLibrary: boolean;
}

export type RequestStatus =
  | 'pending'
  | 'searching'
  | 'downloading'
  | 'importing'
  | 'available'
  | 'failed'
  | 'cancelled';

export type MediaKind = 'movie' | 'series' | 'artist';

/** Shows: every season at once, or one season at a time. */
export type SeasonMode = 'whole' | 'season-by-season';

export interface RequestItem {
  id: string;
  title: string;
  year?: number;
  overview?: string;
  poster?: string;
  status: RequestStatus;
  service: string;
  mediaType: MediaKind;
  progress?: number;
  qualityProfile?: string;
  rootFolder?: string;
  requester?: string;
  seasonMode?: SeasonMode;
  /** A request for more of a show already in the library. */
  season?: number | 'all';
  events?: Array<{ at: string; text: string }>;
  selectedProviderId?: string;
  providerId?: string;
  metadataProvider?: string;
  message?: string;
  download?: { count: number; progress: number; status: string; speed?: string; eta?: string; size?: string; sourceClient?: string };
  createdAt: string;
  updatedAt: string;
}

/** This computer's addresses on the home network and Tailscale, for opening the dashboard on another device. */
export interface HostAddresses { addresses: Array<{ interface: string; address: string; kind: 'lan' | 'tailscale' }>; updatedAt: string | null }

export interface SeriesSeason {
  number: number;
  episodes: number;
  availableEpisodes?: number;
  year?: number;
  overview?: string;
}

export interface SeriesItem extends MediaItem {
  seasons?: SeriesSeason[];
}

/** What is arriving for one episode, track or album right now. */
export interface ItemDownload { progress: number; status: string; message?: string; timeleft?: string }

export interface FixStep { id: string; label: string; status: 'pending' | 'running' | 'fixed' | 'ok' | 'failed' | 'needs-host'; message?: string }
export interface FixJob { id: string; startedAt: string; finishedAt?: string; steps: FixStep[]; before?: number; after?: number; hostCommand?: string }

export interface RadioStation {
  id: string; name: string; country: string; countryCode: string; state?: string; language?: string; tags: string[];
  codec?: string; bitrate?: number; homepage?: string; votes: number; logo: boolean; hls?: boolean;
  /** "live": a broadcaster's on-air stream; "playlist": a fan-made automatic playlist. */
  kind?: 'live' | 'playlist';
  /** The first one is the main topic ("News · Hindi" = topics[0] + language). */
  topics?: Array<'news' | 'talk' | 'sports' | 'devotional' | 'music'>;
  /** The server's background check; 'dead' only comes with all=1. */
  health?: 'ok' | 'dead' | 'unknown';
}
export interface RadioHome { featured: RadioStation[]; rows: Array<{ id: string; title: string; stations: RadioStation[] }>; hidden: number }
export interface RadioNow { title: string | null; artist?: string; song?: string; art?: string }
export interface RadioRecording {
  id: string; stationId: string; station: string; title: string; startedAt: string; endsAt: string;
  state: 'recording' | 'done' | 'failed' | 'stopped'; message?: string; sizeBytes: number;
}
export interface RadioPlace { name: string; code: string; stations: number }

export interface VideoResult {
  id: string; title: string; channel: string; channelId?: string; durationSeconds: number; views: number;
  published?: string; thumbnail?: string; description?: string; channelThumb?: string;
  /** Where it was left (Continue watching and History). */
  position?: number; duration?: number;
  /** Only on the Saved list. */
  saved?: SavedState;
}
export interface SavedState { status: 'ready' | 'queued' | 'downloading' | 'merging' | 'error' | 'cancelled' | 'missing'; percent: number; error?: string; sizeBytes?: number }
export interface VideoChannel { id: string; name: string; avatar?: string; banner?: string; subscribers: number; description?: string; videoCount?: number; verified?: boolean }
export interface VideoDetails extends VideoResult {
  publishedText?: string; likes: number; subscribersText?: string; hasStream: boolean; hdHeights?: number[]; live?: boolean;
  captions: Array<{ label: string; code: string }>; chapters: Array<{ start: number; title: string }>; related: VideoResult[];
}
export interface VideoState { position: number; later: boolean; saved: SavedState | null; video: VideoResult | null; subscribed: boolean }

export interface EpisodeItem {
  download?: ItemDownload;
  id: string;
  seriesId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate?: string;
  overview?: string;
  runtime?: number;
  hasFile: boolean;
  streamUrl?: string;
  watchProgress?: number;
  watched?: boolean;
}

export interface SubtitleTrack {
  src: string;
  label: string;
  srclang: string;
  default?: boolean;
}

export interface IntegrationStatus {
  name: string;
  adapter: string;
  enabled: boolean;
  healthStatus: string;
  url: string;
  lastSync: string | null;
  setupRequired?: boolean;
}

export interface ProfileAvatar { color: string; emoji: string }

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
  createdAt: string;
  avatar?: string;
  maxRating?: string;
  /** Listed in the "Who's watching?" picker. */
  shown?: boolean;
  /** A Kids profile. */
  isKid?: boolean;
  /** Whether a PIN is set (the PIN itself is never sent). */
  hasPin?: boolean;
  profileAvatar?: ProfileAvatar;
}

/** One entry in the "Who's watching?" picker. */
export interface ProfileSummary { id: string; name: string; avatar: ProfileAvatar; hasPin: boolean; isKid: boolean }

export interface Lyrics {
  plain: string | null;
  synced: Array<{ time: number; text: string }> | null;
}

export interface AuthStatus {
  enabled: boolean;
  setupRequired: boolean;
  signupOpen?: boolean;
  authenticated: boolean;
  user: AuthUser | null;
}

export interface AuthBackdrop {
  title: string;
  poster?: string;
  backdrop?: string;
}

export interface StorageReport {
  roots: Array<{ name: string; path: string; exists: boolean; bytes: number; files: number }>;
  mediaBytes: number;
  mediaFiles: number;
  disk: { totalBytes: number; freeBytes: number; usedBytes: number } | null;
  truncated: boolean;
  computedAt: string;
}

export interface StoragePlanTitle { id: string; title: string; kind: 'movie' | 'series'; year?: number; bytes: number; quality: string }
export interface StoragePlan {
  disks: Array<{ name: string; path: string; totalBytes: number; freeBytes: number; usedBytes: number }>;
  categories: Array<{ id: string; label: string; bytes: number }>;
  biggest: Array<StoragePlanTitle & { watched: boolean }>;
  suggestions: Array<StoragePlanTitle & { lastWatched: string | null }>;
  days: number;
  scannedAt: string | null;
  scanning: boolean;
}

export interface MediaPlaybackInfo {
  playable: boolean;
  container: string;
  videoCodec: string | null;
  audioCodec: string | null;
  durationSeconds: number | null;
  reason: string | null;
  transcodingAvailable: boolean;
  width?: number | null;
  height?: number | null;
  bitrate?: number | null;
  sizeBytes?: number | null;
  audioTracks?: Array<{ index: number; codec: string; language: string; title: string; channels: number | null }>;
  subtitleStreams?: Array<{ index: number; codec: string; language: string; title: string; text: boolean }>;
  chapters?: Array<{ start: number; end: number; title: string }>;
  /** Intro and credits found by the server's background detector. */
  segments?: { intro?: { start: number; end: number }; credits?: { start: number } };
}

/** A personal shelf on Movies, TV shows or Music. */
export interface MediaShelf { id: string; title: string; kind: string; items: MediaItem[] }

/** Sent after "Not interested" is undone, so an open Discover page puts the title back. */
export const DISCOVER_CHANGED = 'vv-discover-changed';
export type DiscoverKind = 'movie' | 'series' | 'artist';
/** "Why this?": the reason, what matched, the titles it came from, and how much was taste against popularity. */
export interface WhyThis { reason: string; matched: string[]; from: string[]; tastePct: number; popularityPct: number }
export interface MovieNight { library: Array<MediaItem & { href: string }>; request: Array<MediaItem & { href: string }>; notice?: string }
/** Tune my suggestions: each slider from -1 to 1, 0 being the default. */
export interface TasteTuning { era: number; region: number; gems: number }
export interface DiscoverRows { rows: Array<{ id: string; title: string; kind: string; items: Array<MediaItem & { href: string }> }>; notice?: string }
export interface DiscoverDetails {
  id: string; kind: DiscoverKind; title: string; year?: number; overview?: string; genres: string[]; poster?: string; backdrop?: string;
  rating?: number; runtime?: number; certification?: string; studio?: string; network?: string; language?: string; seasons?: number; status?: string;
  /** The id a request is made by: TMDB for films, TheTVDB for shows. */
  providerId?: string; youtubeId?: string; fans?: number;
  tracks?: Array<{ title: string; album?: string; cover?: string; preview: string }>;
  albums?: Array<{ title: string; year?: number; date?: string; cover?: string }>;
  request?: { id: string; status: string };
  /** Not out yet, so it can be saved to My list; and whether this profile saved it. */
  upcoming?: boolean;
  saved?: boolean;
  hidden: boolean;
}
export interface ComingItem {
  id: string; type: DiscoverKind; title: string; year?: number; artwork: { poster?: string }; href: string;
  /** The release day, YYYY-MM-DD. */
  date: string;
  /** In cinemas, At home, Season 3, Series premiere. */
  what: string;
  inLibrary: boolean; saved: boolean;
}
export interface ComingSoon { groups: Array<{ id: string; title: string; items: ComingItem[] }>; notice?: string }

export type Rail = {
  id: string;
  title: string;
  kind?: 'media' | 'download' | 'ranked' | 'foryou' | 'shelf';
  href?: string;
  /** Set by the server when the viewer has hidden this rail (the home editor still lists it). */
  hidden?: boolean;
  items: (MediaItem & Partial<DownloadItem>)[];
};

/** One rail's place in the viewer's saved home layout. */
export interface HomeLayoutRail { id: string; hidden: boolean; position: number }

export interface Dashboard {
  hero: HeroCandidate;
  heroCandidates: HeroCandidate[];
  rails: Rail[];
  /** Set for a Kids profile: a shorter, family-only home. */
  kids?: boolean;
}

export interface SearchResults {
  query: string;
  total: number;
  items: MediaItem[];
}

export interface SearchDetection {
  kind: 'movie' | 'series' | 'artist' | 'track' | 'ambiguous';
  query: string;
  source: 'library' | 'metadata' | 'musicbrainz' | 'ambiguous';
  title?: string;
  year?: number;
  artist?: string;
  track?: { title: string; artist: string; year?: number; owned?: boolean };
  candidates: Array<{
    provider: 'tmdb' | 'tvdb' | 'musicbrainz';
    providerId: string;
    title: string;
    year?: number;
    type: 'movie' | 'series' | 'artist';
    overview?: string;
  }>;
}

export interface AiHealth {
  configured: boolean;
  provider: string;
  model: string | null;
  healthy: boolean;
}

export interface AiTool {
  name: string;
  description: string;
  permission: 'read' | 'request' | 'manage' | 'destructive';
  requiresConfirmation: boolean;
}

export interface AiModel {
  id: string;
  name: string;
}

export type SearchSuggestion =
  | { title: string; year?: number; type?: string; id: string; source: 'library'; poster?: string | null }
  | { title: string; description: string; source: 'web' };

export interface BulkIndexers { state: 'idle' | 'running' | 'done' | 'failed'; total: number; checked: number; added: number; message?: string }

export interface PullStatus {
  model: string;
  status: 'running' | 'done' | 'error' | 'unknown';
  message?: string;
  percent?: number;
}

export interface CatalogModel {
  tag: string;
  family: string;
  title: string;
  params: string;
  diskGB: number;
  ramGB: number;
  use: string;
  fit: 'fits' | 'tight' | 'too-big';
}

export interface ModelCatalogResponse {
  models: CatalogModel[];
  system: { totalMemGB: number; freeMemGB: number; cpuCount: number };
}

export interface SourceCheck {
  name: string;
  kind: string;
  ok: boolean;
  detail: string;
}

export interface VerifyResult {
  id: string;
  title: string;
  type?: string;
  verified: boolean;
  checks: SourceCheck[];
}

export interface MediaDescription {
  id: string;
  title: string;
  description: string;
  source: string;
}

export interface WatchProgress {
  mediaType: string;
  mediaId: string;
  positionSeconds: number;
  durationSeconds: number;
  percent: number;
  updatedAt?: string;
}

export interface AlbumItem {
  download?: ItemDownload;
  id: number;
  title: string;
  artistId: number;
  albumType?: string;
  releaseDate?: string;
  duration?: number;
  mediumCount?: number;
  ratings?: { votes: number; value: number };
  artwork?: { cover?: string };
}

export interface TrackItem {
  download?: ItemDownload;
  id: number;
  title: string;
  albumId: number;
  trackNumber?: string;
  durationMs?: number;
  hasFile: boolean;
  trackFileId?: number;
  channels?: number;
  audioLabel?: string;
  path?: string;
  size?: number;
  quality?: string;
}

export interface CoverCandidate {
  url: string;
  source: string;
  label?: string;
  /** How to load it in the page (through this server). */
  preview?: string;
  kind?: 'artist' | 'logo' | 'group' | 'live' | 'banner' | 'album';
}

/** One track saved inside a playlist. Snapshot kept so the playlist renders
 *  without a live Music service call, and plays via /api/music/stream/:id. */
export interface PlaylistTrack {
  trackId: string;
  title: string;
  artistTitle?: string;
  albumTitle?: string;
  albumId?: string;
  cover?: string;
  quality?: string;
  durationMs?: number;
}

export interface PlaylistItem {
  id: string;
  name: string;
  tracks: PlaylistTrack[];
  createdAt: string;
  updatedAt: string;
}

/** A playable library track as the music discovery routes describe it. */
export interface LibraryTrack {
  trackId: string;
  title: string;
  artistId: string;
  artistTitle: string;
  albumId?: string;
  albumTitle?: string;
  genre?: string;
  year?: number;
  cover?: string;
  durationMs?: number;
  quality?: string;
}

export interface MusicMix {
  id: 'favourites' | 'rediscover' | 'deep-cuts';
  name: string;
  blurb: string;
  week: string;
  tracks: LibraryTrack[];
  covers: string[];
}

export interface PromptedPlaylist {
  source: 'assistant' | 'keywords' | 'none';
  assistant: 'on' | 'off';
  name: string;
  message?: string;
  tracks: LibraryTrack[];
}

export interface ReviewMoment { kind: 'song' | 'film' | 'episode' | 'video'; title: string; at: string }
export interface YearReview {
  year: number;
  empty: boolean;
  totals: { plays: number; films: number; episodes: number; videos: number };
  hours: { listened: number; watched: number; videos: number; total: number };
  topArtists: Array<{ name: string; plays: number; image: string | null }>;
  topSongs: Array<{ title: string; artist: string; plays: number }>;
  musicGenres: Array<{ name: string; plays: number }>;
  topFilms: Array<{ title: string; poster: string | null; finishedAt: string }>;
  topShows: Array<{ title: string; poster: string | null; episodes: number }>;
  topChannels: Array<{ name: string; image: string | null; videos: number }>;
  watchGenres: Array<{ name: string; count: number }>;
  busiest: { weekday: number; hour: number; weekdays: number[]; hours: number[] } | null;
  binge: { title: string; episodes: number; day: string } | null;
  first: ReviewMoment | null;
  last: ReviewMoment | null;
  previous: { year: number; hours: number } | null;
}

export interface CreditList { writers: string[]; producers: string[]; performers: string[] }

export interface AlbumCredits {
  status: 'found' | 'none' | 'unavailable';
  message?: string;
  album?: CreditList;
  tracks?: Array<CreditList & { position: number; title: string }>;
}

export interface ServerSettings {
  serverName: string;
  mediaRoots: { movies: string; tv: string; music: string; staging: string };
  logLevel: 'error' | 'warn' | 'info' | 'debug';
  bindAddress: string;
  port: number;
  folderChangeRequiresConfirmation: boolean;
  coverSource: 'tmdb' | 'duckduckgo' | 'wikipedia';
  outboundProxy: { enabled: boolean; kind: 'tor' | 'socks5' | 'http'; host: string; port: number };
  allowSignup?: boolean;
  trustLocalNetwork?: boolean;
  publicUrl?: string;
  defaultQuality?: { movie: string; series: string; artist: string };
  requests?: { approval: 'off' | 'users'; limit: number; window: 'day' | 'week' };
  notifications?: { channels: NotificationChannel[] };
  autoBackup?: boolean;
  autoFixDownloads?: boolean;
  autoRepair?: boolean;
  updatedAt?: string;
}

export type AgentReply =
  | { kind: 'message'; text: string }
  | { kind: 'tool-result'; tool: string; text: string; summary?: unknown }
  | { kind: 'confirmation'; tool: string; arguments: Record<string, unknown>; description: string; confirmationId?: string }
  | { kind: 'error'; message: string };

/** Carries the HTTP status and parsed body so callers can tell a real "not
 *  found" (404) apart from a service outage or a 409 with request candidates. */
export interface AuthSession {
  id: string;
  userId: string;
  username: string;
  device: string;
  ip: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

export interface SearchCandidate {
  provider: 'tmdb' | 'tvdb' | 'musicbrainz';
  providerId: string;
  title: string;
  year?: number;
  type: 'movie' | 'series' | 'artist';
  overview?: string;
  poster?: string;
  /** Set when this title already has a request: its id and where it stands. */
  requestId?: string;
  requestStatus?: string;
}

export interface SearchAll {
  query: string;
  library: Array<{ id: string; title: string; year?: number; type: string; status?: string; poster?: string; rating?: number }>;
  movies: SearchCandidate[];
  series: SearchCandidate[];
  artists: SearchCandidate[];
  tracks: Array<{ title: string; artist: string; year?: number }>;
}

export type SearchSourceName = 'library' | 'people' | 'live' | 'radio' | 'videos' | 'channels' | 'request';
export interface SearchPerson { name: string; photo?: string; titles: Array<{ id: string; title: string; year?: number; type: string; status?: string; poster?: string }> }
/** What each source of the one search box returns; a source that failed or timed out has no entry. */
export interface SearchSources {
  library: { library: SearchAll['library'] };
  people: { people: SearchPerson[] };
  live: { channels: Array<{ id: string; name: string; logo?: string; group?: string }>; total: number };
  radio: { stations: RadioStation[] };
  videos: { videos: VideoResult[] };
  channels: { channels: VideoChannel[] };
  request: Pick<SearchAll, 'movies' | 'series' | 'artists' | 'tracks'>;
}

export interface Indexer { id: number; name: string; protocol: string; privacy: string; enabled: boolean; definitionName: string; failingUntil?: string }
export interface IndexerDefinition { definitionName: string; name: string; protocol: string; privacy: string; language: string; description: string; adult?: boolean }
export interface SetupStatus { items: Array<{ id: string; label: string; ok: boolean; detail: string; href: string }>; complete: boolean }
export interface AppNotification { id: number; type: string; title: string; body: string; link: string; createdAt: string; read: boolean }
export interface NotificationList { unread: number; items: AppNotification[]; events?: Array<{ key: string; label: string }> }
export interface NotificationChannel { id: string; name: string; kind: 'discord' | 'slack' | 'telegram' | 'ntfy' | 'gotify' | 'webhook' | 'email'; enabled: boolean; events: string[]; config: Record<string, string> }
export interface BackupInfo { name: string; size: number; createdAt: string; kind: string }

export type BookSourceId = 'gutenberg' | 'archive' | 'openlibrary' | 'arxiv' | 'librivox' | 'indexers';
export interface BookFile { index: number; name: string; size: number; format: string; mime: string }
export interface BookItem {
  id: string; kind: 'ebook' | 'audiobook'; title: string; authors: string[]; year?: number; language?: string; subjects: string[]; description?: string;
  hasCover: boolean; addedAt: number; files: BookFile[]; source?: string; sourceId?: string; path: string;
}
export interface BookCard extends BookItem { favorite: boolean; percent: number; finished: boolean; lastOpenedAt: number }
export interface BookState { position: string; percent: number; finished: boolean; openedAt: number; updatedAt: number }
export interface BookShelf { id: string; title: string; kind: string; items: BookCard[] }
export interface BookFormat { kind: 'epub' | 'pdf' | 'txt' | 'audio' | 'torrent'; size?: number; label?: string }
export interface BookResult {
  source: BookSourceId; id: string; title: string; authors: string[]; year?: number; language?: string; subjects?: string[]; description?: string;
  cover?: string; formats: BookFormat[]; media: 'ebook' | 'audiobook' | 'paper'; seeders?: number; durationSec?: number; inLibrary?: string;
}
export interface BookJob {
  id: string; source: BookSourceId; sourceId: string; format: BookFormat['kind']; title: string; authors: string[];
  status: 'queued' | 'downloading' | 'processing' | 'done' | 'failed' | 'canceled'; percent: number; message: string; bytes: number; total: number; bookId?: string; createdAt: number; updatedAt: number;
}
export interface BooksConfig {
  writable: boolean; limits: { perUser: number; server: number; ebookMB: number; audioMB: number };
  sources: { id: BookSourceId; label: string; what: string; available: boolean }[];
  kavita: { connected: boolean; healthy: boolean; url: string | null; port: number; canScan: boolean };
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function requestJSON<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Another account or profile must never see the last one's pages.
  if (method !== 'GET' && /^\/api\/(auth\/|profiles\/switch)/.test(path)) lastGet.clear();
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const parsed = await res.json().catch(() => null);
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      window.dispatchEvent(new CustomEvent('virtuallyview:auth-required'));
    }
    throw new ApiError(parsed?.message ?? `Request failed (${res.status})`, res.status, parsed ?? {});
  }
  return res.json();
}

// What this browser can decode beyond the baseline, so the server can direct-play HEVC here instead of
// converting it (Chromium on a Mac, Safari, Edge with the HEVC extension all decode it in hardware).
let codecCache: string | null = null;
function codecQuery(): string {
  if (codecCache !== null) return codecCache;
  try {
    const v = document.createElement('video');
    // A browser without graphics acceleration "can" play HEVC but only in software, which stutters: let the
    // server convert to H.264 instead (cheap with a GPU there).
    const hevc = !softwareRendering() && v.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') !== '';
    const hevc10 = !softwareRendering() && v.canPlayType('video/mp4; codecs="hvc1.2.4.L120.90"') !== '';
    codecCache = hevc ? `?hevc=1${hevc10 ? '&hevc10=1' : ''}` : '';
  } catch {
    codecCache = '';
  }
  return codecCache;
}

// The last answer per GET path, so a page you go back to paints at once (no blank screen) while it refreshes.
const lastGet = new Map<string, unknown>();
function getJSON<T>(path: string): Promise<T> {
  return requestJSON<T>('GET', path).then(value => {
    lastGet.delete(path);
    lastGet.set(path, value);
    if (lastGet.size > 80) lastGet.delete(lastGet.keys().next().value as string);
    return value;
  });
}
const peek = <T,>(path: string) => lastGet.get(path) as T | undefined;

function postJSON<T>(path: string, body?: unknown): Promise<T> {
  return requestJSON<T>('POST', path, body);
}

function patchJSON<T>(path: string, body?: unknown): Promise<T> {
  return requestJSON<T>('PATCH', path, body);
}

function putJSON<T>(path: string, body?: unknown): Promise<T> {
  return requestJSON<T>('PUT', path, body);
}

function deleteJSON<T>(path: string): Promise<T> {
  return requestJSON<T>('DELETE', path);
}

export interface MusicVideoItem { id: string; title: string; kind: 'Concerts' | 'Videos'; sizeBytes: number; folder: string; href?: string; status?: string }
export interface MusicVideoJob { hash: string; name: string; status: string; kind: 'Concerts' | 'Videos'; artistId: number | null; artistName: string | null; message: string; updatedAt: string }

export interface ReleaseChoice { id: string; title: string; cleanTitle: string; indexer: string; sizeBytes: number; seeders: number; ageDays: number; quality: string; filesUnder: 'Concerts' | 'Videos' | null }

export interface YoutubeResult { id: string; title: string; channel: string; durationSeconds: number; views: number; thumbnail: string; artistGuess: string; kind: 'Concerts' | 'Videos' }
export interface YoutubeJob { id: string; videoId: string; title: string; dir: string; status: 'queued' | 'downloading' | 'merging' | 'done' | 'error' | 'cancelled'; percent: number; eta?: string; speed?: string; error?: string }

export interface PersonInfo { edited?: boolean; name: string; role?: string; photo?: string; years?: string; current?: boolean; group?: 'main' | 'supporting'; episodes?: number }

/** A spoiler-safe recap of what happened before the viewer's point, or why there is none. */
export type RecapResult = { available: true; bullets: string[] } | { available: false; message: string };

export interface PhotoEntry { path: string; name: string; size: number; modified: number }
export interface PhotoAlbum { id: string; name: string; count: number; cover: string | null; updatedAt: string }
export interface PhotoFolder { path: string; folders: string[]; files: Array<{ name: string; size: number; modified?: number }> }
export interface LiveChannel { id: string; name: string; logo?: string; group?: string; playlist: string; guide?: boolean; country?: string; lists?: string[]; working?: boolean }
export interface LiveHighlight {
  id: string; title: string; sport: string; league: string; start: number; end: number; live: boolean; thumb?: string;
  channels: Array<{ id: string; name: string; logo?: string }>; elsewhere: string[]; score: number;
}
export interface LiveProgramme { start: number; stop: number; title: string; sub?: string; desc?: string }
export interface ScheduledRecording { id: string; channel_id: string; channel: string; title: string; sub: string | null; prog_start: number; prog_stop: number; series_id: string | null; state: 'scheduled' | 'recording' | 'done' | 'failed' | 'missed' | 'conflict'; message: string | null; conflict: boolean }
export interface RecordingRule { id: string; title: string; channel_id: string | null; channel: string | null }
export interface LivePlaylist { id: string; name: string; url: string; epgUrl?: string; only?: string }
export interface DoctorEntry { id: string; title: string; kind: 'stalled' | 'metadata' | 'import' | 'other'; since: string; fixAt: string | null; gaveUp: boolean; needsYou: string | null }
export interface ImportCandidate { provider: string; providerId: string; title: string; year?: number; overview?: string; poster?: string }
export interface UnmappedFolder { folder: string; path: string; term: string; year?: number; best: ImportCandidate | null; options: ImportCandidate[] }
export interface SettingsChange { id: number; at: string; actor: string; area: string; summary: string }
export interface SettingsOverview {
  serverName: string;
  areas: Array<{ id: string; tone: 'ok' | 'warn' | 'bad' | 'off'; line: string }>;
  suggestions: Array<{ id: string; title: string; detail: string; section: string; tone: 'warn' | 'info' }>;
  changes: SettingsChange[];
}
export interface TroubleCheck { id: string; area: string; label: string; status: 'ok' | 'warn' | 'fail' | 'skipped'; detail: string; fixes: string[]; restart?: string }

export const api = {
  /** What a page showed last time, for an instant first paint; undefined until loaded once. */
  cached: {
    dashboard: () => peek<Dashboard>('/api/dashboard'),
    movies: () => peek<MediaItem[]>('/api/movies'),
    movie: (id: string) => peek<MediaItem>(`/api/movies/${encodeURIComponent(id)}`),
    series: () => peek<SeriesItem[]>('/api/series'),
    serie: (id: string) => peek<SeriesItem>(`/api/series/${encodeURIComponent(id)}`),
    artists: () => peek<MediaItem[]>('/api/artists'),
    playlists: () => peek<PlaylistItem[]>('/api/playlists')
  },
  troubleshoot: () => getJSON<{ checkedAt: string; checks: TroubleCheck[]; summary: { ok: number; warn: number; fail: number } }>('/api/troubleshoot'),
  photosAll: () => getJSON<{ items: PhotoEntry[]; truncated: boolean }>('/api/photos/all'),
  photosFolder: (dir: string) => getJSON<PhotoFolder>(`/api/photos?dir=${encodeURIComponent(dir)}`),
  photoFavorites: () => getJSON<{ paths: string[] }>('/api/photos/favorites'),
  setPhotoFavorite: (path: string, favorite: boolean) => postJSON<{ ok: boolean }>('/api/photos/favorite', { path, favorite }),
  photoAlbums: () => getJSON<{ albums: PhotoAlbum[] }>('/api/photo-albums'),
  createPhotoAlbum: (name: string, paths: string[] = []) => postJSON<PhotoAlbum>('/api/photo-albums', { name, paths }),
  photoAlbum: (id: string) => getJSON<{ id: string; name: string; photos: PhotoEntry[] }>(`/api/photo-albums/${encodeURIComponent(id)}`),
  changePhotoAlbum: (id: string, body: { name?: string; add?: string[]; remove?: string[] }) => postJSON<{ ok: boolean }>(`/api/photo-albums/${encodeURIComponent(id)}`, body),
  deletePhotoAlbum: (id: string) => requestJSON<{ ok: boolean }>('DELETE', `/api/photo-albums/${encodeURIComponent(id)}`),
  videosStatus: () => getJSON<{ available: boolean }>('/api/videos/status'),
  videosSearch: (q: string, page = 1) => getJSON<{ videos: VideoResult[] }>(`/api/videos/search?q=${encodeURIComponent(q)}&page=${page}`),
  video: (id: string) => getJSON<{ video: VideoDetails; embed: string | null; stream: string | null; subscribed: boolean; library: { id: string; title: string; year?: number; href: string } | null }>(`/api/videos/${encodeURIComponent(id)}`),
  videoState: (id: string) => getJSON<VideoState>(`/api/videos/${encodeURIComponent(id)}/state`),
  videoChannelsSearch: (q: string) => getJSON<{ channels: VideoChannel[] }>(`/api/videos/search?type=channel&q=${encodeURIComponent(q)}`),
  videosTrending: () => getJSON<{ videos: VideoResult[] }>('/api/videos/trending'),
  videosPopular: () => getJSON<{ videos: VideoResult[] }>('/api/videos/popular'),
  videosAbout: (title: string, year?: number, kind: 'movie' | 'series' = 'movie') => getJSON<{ videos: VideoResult[] }>(`/api/videos/about?title=${encodeURIComponent(title)}&kind=${kind}${year ? `&year=${year}` : ''}`),
  videoChannel: (id: string, continuation?: string) => getJSON<{ channel?: VideoChannel; subscribed: boolean; videos: VideoResult[]; continuation?: string }>(`/api/videos/channels/${encodeURIComponent(id)}${continuation ? `?continuation=${encodeURIComponent(continuation)}` : ''}`),
  videoSubscriptions: () => getJSON<{ channels: VideoChannel[] }>('/api/videos/subscriptions'),
  videoSubscribe: (id: string) => postJSON<{ ok: boolean; channel: VideoChannel }>('/api/videos/subscriptions', { id }),
  videoUnsubscribe: (id: string) => requestJSON<{ ok: boolean }>('DELETE', `/api/videos/subscriptions/${encodeURIComponent(id)}`),
  videoFeed: () => getJSON<{ videos: VideoResult[]; failed: number; channels: number }>('/api/videos/feed'),
  videoLater: () => getJSON<{ videos: VideoResult[] }>('/api/videos/later'),
  videoAddLater: (id: string) => postJSON<{ ok: boolean }>('/api/videos/later', { id }),
  videoRemoveLater: (id: string) => requestJSON<{ ok: boolean }>('DELETE', `/api/videos/later/${encodeURIComponent(id)}`),
  videoContinue: () => getJSON<{ videos: VideoResult[] }>('/api/videos/continue'),
  videoProgress: (id: string, position: number, duration: number) => postJSON<{ ok: boolean }>('/api/videos/progress', { id, position, duration }),
  videoSaved: () => getJSON<{ videos: VideoResult[] }>('/api/videos/saved'),
  videoSave: (id: string) => postJSON<{ ok: boolean; saved: SavedState }>('/api/videos/saved', { id }),
  videoUnsave: (id: string) => requestJSON<{ ok: boolean; removedFile: boolean }>('DELETE', `/api/videos/saved/${encodeURIComponent(id)}`),
  videoHistory: () => getJSON<{ history: VideoResult[] }>('/api/videos/history/me'),
  videoWatched: (id: string) => postJSON<{ ok: boolean }>('/api/videos/history/watched', { id }),
  removeVideoHistory: (id: string) => requestJSON<{ ok: boolean }>('DELETE', `/api/videos/history/${encodeURIComponent(id)}`),
  clearVideoHistory: () => requestJSON<{ ok: boolean }>('DELETE', '/api/videos/history'),
  radioCountries: () => getJSON<{ countries: RadioPlace[] }>('/api/radio/countries'),
  radioRegions: (country: string) => getJSON<{ regions: RadioPlace[] }>(`/api/radio/regions?country=${encodeURIComponent(country)}`),
  radioTags: () => getJSON<{ tags: Array<{ name: string; stations: number }> }>('/api/radio/tags'),
  radioStations: (p: { country?: string; region?: string; tag?: string; q?: string; offset?: number; live?: '1'; all?: '1' }) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '') qs.set(k, String(v));
    return getJSON<{ stations: RadioStation[]; more: boolean }>(`/api/radio/stations?${qs}`);
  },
  radioMe: () => getJSON<{ favorites: RadioStation[]; recent: RadioStation[] }>('/api/radio/me'),
  radioFavorite: (id: string, favorite: boolean) => postJSON<{ ok: boolean }>('/api/radio/favorite', { id, favorite }),
  radioPlayed: (id: string) => postJSON<{ ok: boolean }>('/api/radio/played', { id }),
  radioNow: (id: string) => getJSON<RadioNow>(`/api/radio/now/${id}`),
  radioHome: (country: string, region: string, all: boolean) => {
    const qs = new URLSearchParams({ country });
    if (region) qs.set('region', region);
    if (all) qs.set('all', '1');
    return getJSON<RadioHome>(`/api/radio/home?${qs}`);
  },
  radioRecord: (id: string, minutes: number) => postJSON<RadioRecording>('/api/radio/record', { id, minutes }),
  radioRecordings: () => getJSON<{ recordings: RadioRecording[] }>('/api/radio/recordings'),
  radioStopRecording: (id: string) => postJSON<{ ok: boolean }>(`/api/radio/record/${id}/stop`),
  radioDeleteRecording: (id: string) => requestJSON<{ ok: boolean }>('DELETE', `/api/radio/recordings/${id}`),
  livePlaylists: () => getJSON<{ playlists: LivePlaylist[] }>('/api/live/playlists'),
  liveChannels: () => getJSON<{ channels: LiveChannel[]; problems: string[] }>('/api/live/channels'),
  liveGuide: (ids: string[], hours = 3) => getJSON<{ ready: boolean; now: number; programmes: Record<string, LiveProgramme[]> }>(`/api/live/guide?channels=${ids.join(',')}&hours=${hours}`),
  liveHighlights: (country?: string) => getJSON<{ highlights: LiveHighlight[]; now: number }>(`/api/live/highlights${country ? `?country=${encodeURIComponent(country)}` : ''}`),
  liveSchedule: () => getJSON<{ items: ScheduledRecording[]; series: RecordingRule[]; max: number }>('/api/live/schedule'),
  liveScheduleAdd: (p: { channelId: string; start: number; stop: number; title: string; sub?: string | undefined; series?: boolean | 'any' }) => postJSON<{ ok: boolean }>('/api/live/schedule', p),
  liveScheduleCancel: (id: string) => deleteJSON<{ ok: boolean }>(`/api/live/schedule/${id}`),
  liveSeriesDelete: (id: string) => deleteJSON<{ ok: boolean }>(`/api/live/series/${id}`),
  liveMe: () => getJSON<{ favorites: string[]; recent: string[]; dead: string[] }>('/api/live/me'),
  liveFavorite: (channelId: string, favorite: boolean) => postJSON<{ ok: boolean }>('/api/live/favorite', { channelId, favorite }),
  liveWatched: (channelId: string) => postJSON<{ ok: boolean }>('/api/live/watched', { channelId }),
  liveHealth: (channelIds: string[]) => postJSON<{ checked: number; dead: string[]; alive: string[] }>('/api/live/health', { channelIds }),
  addLivePlaylist: (name: string, url: string, epgUrl = '', only = '') => postJSON<LivePlaylist>('/api/live/playlists', { name, url, ...(epgUrl ? { epgUrl } : {}), ...(only ? { only } : {}) }),
  removeLivePlaylist: (id: string) => requestJSON<{ ok: boolean }>('DELETE', `/api/live/playlists/${encodeURIComponent(id)}`),
  booksConfig: () => getJSON<BooksConfig>('/api/books/config'),
  booksLibrary: () => getJSON<{ items: BookCard[]; total: number }>('/api/books/library'),
  booksShelves: () => getJSON<{ shelves: BookShelf[] }>('/api/books/shelves'),
  booksDiscover: () => getJSON<{ rows: { id: string; title: string; results: BookResult[] }[] }>('/api/books/discover'),
  book: (id: string) => getJSON<{ book: BookCard; state: BookState | null; moreByAuthor: BookCard[]; similar: BookCard[] }>(`/api/books/library/${encodeURIComponent(id)}`),
  bookState: (id: string) => getJSON<{ state: BookState | null }>(`/api/books/library/${encodeURIComponent(id)}/state`),
  saveBookState: (id: string, body: { position?: string; percent?: number; finished?: boolean; opened?: true }) => putJSON<{ state: BookState }>(`/api/books/library/${encodeURIComponent(id)}/state`, body),
  bookFavorite: (id: string, favorite: boolean) => postJSON<{ ok: boolean; favorite: boolean }>(`/api/books/library/${encodeURIComponent(id)}/favorite`, { favorite }),
  bookSearch: (source: BookSourceId, q: string) => getJSON<{ source: BookSourceId; q: string; results: BookResult[]; ms: number }>(`/api/books/search?source=${source}&q=${encodeURIComponent(q)}`),
  bookPull: (body: { source: BookSourceId; id: string; format?: BookFormat['kind']; title?: string; authors?: string[] }) => postJSON<{ job: BookJob; existing?: boolean }>('/api/books/pull', body),
  bookJobs: () => getJSON<{ jobs: BookJob[] }>('/api/books/jobs'),
  cancelBookJob: (id: string) => deleteJSON<{ ok: boolean }>(`/api/books/jobs/${encodeURIComponent(id)}`),
  downloadDoctor: () => getJSON<{ entries: DoctorEntry[] }>('/api/downloads/doctor'),
  repairDownloads: () => postJSON<{ fixed: string[]; message: string; skippedBecauseOffline: boolean }>('/api/downloads/repair', {}),
  searchAllMissing: () => postJSON<{ ok: boolean; message: string }>('/api/library/search-missing', {}),
  unmappedFolders: (kind: 'movies' | 'series' | 'artists') => getJSON<{ items: UnmappedFolder[] }>(`/api/library/unmapped?kind=${kind}`),
  mediaFolder: (kind: 'movies' | 'tv' | 'music' | 'photos' | 'books') => getJSON<{ kind: string; hostPath: string | null; extraFolders: string[] }>(`/api/library/folders?kind=${kind}`),
  importFolders: (kind: 'movies' | 'series' | 'artists', items: Array<{ path: string; providerId: string; title: string; year?: number }>) => postJSON<{ results: Array<{ path: string; success: boolean; message: string }> }>('/api/library/import', { kind, items }),
  settingsOverview: () => getJSON<SettingsOverview>('/api/settings/overview'),
  settingsHistory: () => getJSON<{ changes: SettingsChange[] }>('/api/settings/history?limit=40'),
  startFix: () => postJSON<FixJob>('/api/troubleshoot/fix'),
  currentFix: () => getJSON<{ job: FixJob | null }>('/api/troubleshoot/fix'),
  restartService: (service: string) => postJSON<{ ok: boolean; message: string }>('/api/troubleshoot/restart', { service }),
  seriesCast: (id: string) => getJSON<{ cast: PersonInfo[] }>(`/api/series/${encodeURIComponent(id)}/cast`).then(r => r.cast),
  editMember: (artistId: string, body: { name: string; action: 'set' | 'remove' | 'add'; role?: string; years?: string; current?: boolean }) => postJSON<{ ok: boolean }>(`/api/member-edits/${encodeURIComponent(artistId)}`, body),
  undoMemberEdit: (artistId: string, name: string) => deleteJSON<{ ok: boolean }>(`/api/member-edits/${encodeURIComponent(artistId)}/${encodeURIComponent(name)}`),
  artistMembers: (id: string) => getJSON<{ kind: 'band' | 'solo' | 'unknown'; members: PersonInfo[]; removed?: string[] }>(`/api/artists/${encodeURIComponent(id)}/members`),
  youtubeVideo: (id: string) => getJSON<{ video: YoutubeResult & { description?: string; uploadDate?: string; isLive?: boolean } }>(`/api/youtube/video?id=${encodeURIComponent(id)}`).then(r => r.video),
  youtubeStatus: () => getJSON<{ available: boolean }>('/api/youtube/status'),
  youtubeSearch: (q: string) => getJSON<{ query: string; results: YoutubeResult[] }>(`/api/youtube/search?q=${encodeURIComponent(q)}`),
  youtubeDownload: (r: { id: string; title: string; artist?: string; kind?: 'Concerts' | 'Videos' }) => postJSON<{ ok: boolean; message: string; artistId: number; artistName: string; kind: string }>('/api/youtube/download', r),
  youtubeJobs: () => getJSON<{ jobs: YoutubeJob[] }>('/api/youtube/jobs'),
  youtubeCancel: (id: string) => postJSON<{ ok: boolean }>(`/api/youtube/jobs/${encodeURIComponent(id)}/cancel`),
  searchReleases: (q: string) => getJSON<{ query: string; releases: ReleaseChoice[]; skipped: string[] }>(`/api/releases/search?q=${encodeURIComponent(q)}`),
  grabRelease: (id: string, fileAs: 'auto' | 'concert' | 'video' | 'none' = 'auto') => postJSON<{ ok: boolean; message: string; filesUnder: 'Concerts' | 'Videos' | null }>('/api/releases/grab', { id, fileAs }),
  artistVideos: (id: string) => getJSON<{ concerts: MusicVideoItem[]; videos: MusicVideoItem[] }>(`/api/artists/${encodeURIComponent(id)}/videos`),
  pendingMusicVideos: () => getJSON<{ jobs: MusicVideoJob[] }>('/api/music-videos/pending'),
  fileMusicVideo: (hash: string, artist: string, kind?: 'Concerts' | 'Videos') => postJSON<{ ok: boolean; message: string; artistId?: number }>('/api/music-videos/file', { hash, artist, kind }),
  sweepMusicVideos: () => postJSON<{ outcomes: Array<{ status: string; message: string }> }>('/api/music-videos/sweep'),
  authStatus: () => getJSON<AuthStatus>('/api/auth/status'),
  login: (username: string, password: string, stayLoggedIn?: boolean) => postJSON<AuthStatus>('/api/auth/login', { username, password, stayLoggedIn }),
  signup: (username: string, password: string, stayLoggedIn?: boolean) => postJSON<AuthStatus>('/api/auth/signup', { username, password, stayLoggedIn }),
  setupRepair: () => postJSON<{ ok: boolean; partial: boolean; log: string[] }>('/api/setup/repair'),
  searchMovie: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/movies/${encodeURIComponent(id)}/search`),
  detectIntros: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/series/${encodeURIComponent(id)}/detect-intros`, {}),
  findSpecials: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/series/${encodeURIComponent(id)}/specials`, {}),
  searchSeries: (id: string, episodeId?: string, label?: string) => postJSON<{ success: boolean; message: string }>(`/api/series/${encodeURIComponent(id)}/search`, episodeId ? { episodeId, label } : {}),
  searchArtist: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/artists/${encodeURIComponent(id)}/search`),
  retryDownload: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/downloads/${encodeURIComponent(id)}/retry`),
  person: (name: string) => getJSON<{ name: string; photo?: string; bio?: string; url?: string; titles: Array<MediaItem & { role: string }> }>(`/api/people/${encodeURIComponent(name)}`),
  replaceMovieFile: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/movies/${encodeURIComponent(id)}/replace-file`),
  logout: () => postJSON<{ authenticated: boolean }>('/api/auth/logout'),
  quickConnectStart: () => postJSON<{ code: string; secret: string; expiresInSeconds: number }>('/api/auth/quickconnect/start'),
  quickConnectPoll: (secret: string) =>
    getJSON<{ status: 'pending' | 'expired' | 'approved'; user?: AuthUser }>(`/api/auth/quickconnect/poll?secret=${encodeURIComponent(secret)}`),
  quickConnectApprove: (code: string) => postJSON<{ ok: boolean; device: string }>('/api/auth/quickconnect/approve', { code }),
  setAvatar: (avatar: string) => postJSON<{ user: AuthUser }>('/api/auth/profile/avatar', { avatar }),
  setUserLimit: (id: string, maxRating: string) =>
    postJSON<{ users: AuthUser[] }>(`/api/auth/users/${encodeURIComponent(id)}/limit`, { maxRating }),
  profiles: () => getJSON<{ profiles: ProfileSummary[]; currentId: string | null }>('/api/profiles'),
  switchProfile: (id: string, secret?: { pin?: string; password?: string }) => postJSON<AuthStatus>('/api/profiles/switch', { id, ...secret }),
  setMyProfile: (body: { avatar?: ProfileAvatar; pin?: string | null }) => putJSON<{ user: AuthUser }>('/api/profiles/me', body),
  setProfile: (id: string, body: { shown?: boolean; isKid?: boolean; avatar?: ProfileAvatar }) => putJSON<{ users: AuthUser[] }>(`/api/profiles/${encodeURIComponent(id)}`, body),
  lyrics: (artist: string, title: string, album?: string, durationSeconds?: number) =>
    getJSON<Lyrics>(`/api/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}${album ? `&album=${encodeURIComponent(album)}` : ''}${durationSeconds ? `&duration=${Math.round(durationSeconds)}` : ''}`),
  authBackdrop: () => getJSON<{ backdrop: AuthBackdrop | null }>('/api/auth/backdrop'),
  users: () => getJSON<{ users: AuthUser[] }>('/api/auth/users'),
  resetUserPassword: (id: string, password: string) => postJSON<{ ok: boolean }>(`/api/auth/users/${encodeURIComponent(id)}/password`, { password }),
  changePassword: (current: string, next: string) => postJSON<{ ok: boolean }>('/api/auth/password', { current, next }),
  sessions: () => getJSON<{ sessions: AuthSession[] }>('/api/auth/sessions'),
  revokeOtherSessions: () => postJSON<{ ok: boolean; signedOut: number }>('/api/auth/sessions/revoke-others'),
  revokeSession: async (id: string) => {
    const res = await fetch(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message ?? 'Could not sign that device out.');
  },
  createUser: (username: string, password: string, role: 'admin' | 'user') =>
    postJSON<{ users: AuthUser[] }>('/api/auth/users', { username, password, role }),
  setUserRole: (id: string, role: 'admin' | 'user') =>
    postJSON<{ users: AuthUser[] }>(`/api/auth/users/${encodeURIComponent(id)}/role`, { role }),
  deleteUserAccount: (id: string) => {
    const res = fetch(`/api/auth/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return res.then(async r => {
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        throw new Error(body?.message ?? `Could not remove user (${r.status})`);
      }
      return r.json() as Promise<{ users: AuthUser[] }>;
    });
  },
  storagePlan: (days: number) => getJSON<StoragePlan>(`/api/system/storage/plan?days=${days}`),
  storageDelete: (id: string) => postJSON<{ success: boolean; message: string }>('/api/system/storage/delete', { id }),
  systemStorage: () => getJSON<StorageReport>('/api/system/storage'),
  hostAddresses: () => getJSON<HostAddresses>('/api/system/addresses'),
  videoHardware: () => getJSON<{ converter: string; tonemap: 'gpu' | 'cpu' | null }>('/api/system/video'),
  mediaInfo: (id: string) => getJSON<MediaPlaybackInfo>(`/api/stream/${encodeURIComponent(id)}/info${codecQuery()}`),
  episodeInfo: (id: string) => getJSON<MediaPlaybackInfo>(`/api/stream/episode/${encodeURIComponent(id)}/info${codecQuery()}`),
  dashboard: () => getJSON<Dashboard>('/api/dashboard'),
  movies: () => getJSON<MediaItem[]>('/api/movies'),
  movie: (id: string) => getJSON<MediaItem>(`/api/movies/${encodeURIComponent(id)}`),
  getTrailer: (id: string) => getJSON<{ youtubeId: string | null }>(`/api/media/${encodeURIComponent(id)}/trailer`),
  series: () => getJSON<SeriesItem[]>('/api/series'),
  artists: () => getJSON<MediaItem[]>('/api/artists'),
  discover: (kind: DiscoverKind) => getJSON<DiscoverRows>(`/api/discover/${kind}`),
  discoverDetails: (kind: DiscoverKind, id: string) => getJSON<DiscoverDetails>(`/api/discover/${kind}/${encodeURIComponent(id)}`),
  discoverWhy: (kind: DiscoverKind, id: string) => getJSON<WhyThis>(`/api/discover/${kind}/${encodeURIComponent(id)}/why`),
  libraryWhy: (kind: 'movies' | 'series' | 'artists', id: string) => getJSON<WhyThis>(`/api/${kind}/${encodeURIComponent(id)}/why`),
  movieNight: (kind: 'movie' | 'series', profiles: string[]) => getJSON<MovieNight>(`/api/discover/movie-night?kind=${kind}&profiles=${profiles.map(encodeURIComponent).join(',')}`),
  tasteTuning: () => getJSON<TasteTuning>('/api/taste-tuning'),
  saveTasteTuning: (t: TasteTuning) => putJSON<TasteTuning>('/api/taste-tuning', t),
  resetTasteTuning: () => deleteJSON<TasteTuning>('/api/taste-tuning'),
  discoverTrailer: (kind: DiscoverKind, id: string) => getJSON<{ youtubeId: string | null }>(`/api/discover/${kind}/${encodeURIComponent(id)}/trailer`),
  discoverDismiss: (kind: DiscoverKind, id: string) => postJSON<{ ok: boolean }>(`/api/discover/${kind}/${encodeURIComponent(id)}/dismiss`),
  comingSoon: () => getJSON<ComingSoon>('/api/discover/coming-soon'),
  discoverSave: (kind: DiscoverKind, id: string) => postJSON<{ ok: boolean }>(`/api/discover/${kind}/${encodeURIComponent(id)}/save`),
  discoverUnsave: (kind: DiscoverKind, id: string) => deleteJSON<{ ok: boolean }>(`/api/discover/${kind}/${encodeURIComponent(id)}/save`),
  discoverUndismiss: (kind: DiscoverKind, id: string) => deleteJSON<{ ok: boolean }>(`/api/discover/${kind}/${encodeURIComponent(id)}/dismiss`),
  movieShelves: () => getJSON<{ shelves: MediaShelf[] }>('/api/movies/shelves'),
  seriesShelves: () => getJSON<{ shelves: MediaShelf[] }>('/api/series/shelves'),
  artistShelves: () => getJSON<{ shelves: MediaShelf[] }>('/api/artists/shelves'),
  artist: (id: string) => getJSON<MediaItem>(`/api/artists/${encodeURIComponent(id)}`),
  artistAlbums: (id: string) => getJSON<{ artistId: string; albums: AlbumItem[] }>(`/api/artists/${encodeURIComponent(id)}/albums`),
  artistTracks: (id: string) => getJSON<{ artistId: string; tracks: TrackItem[] }>(`/api/artists/${encodeURIComponent(id)}/tracks`),
  searchAlbum: (id: string) => postJSON<{ success: boolean; message: string }>(`/api/albums/${encodeURIComponent(id)}/search`),
  album: (id: string) => getJSON<{ album: AlbumItem & { artistTitle?: string }; tracks: TrackItem[] }>(`/api/albums/${encodeURIComponent(id)}`),
  artistCovers: (id: string) => getJSON<{ artistId: string; title: string; candidates: CoverCandidate[]; chosen: string | null }>(`/api/artists/${encodeURIComponent(id)}/covers`),
  moreArtistCovers: (id: string) => postJSON<{ artistId: string; added: number; candidates: CoverCandidate[]; chosen: string | null }>(`/api/artists/${encodeURIComponent(id)}/covers/more`),
  chooseArtistCover: (id: string, url: string) =>
    postJSON<{ artistId: string; chosen: string; candidates: CoverCandidate[] }>(`/api/artists/${encodeURIComponent(id)}/covers`, { url }),
  serie: (id: string) => getJSON<SeriesItem>(`/api/series/${encodeURIComponent(id)}`),
  serieEpisodes: (id: string) =>
    getJSON<{ seriesId: string; episodes: EpisodeItem[]; seasons?: Array<{ number: number; state: 'ready' | 'coming' | 'later' | 'unaired' }> }>(`/api/series/${encodeURIComponent(id)}/episodes`),
  getWholeShow: (id: string) => postJSON<{ ok: boolean; message: string }>(`/api/series/${encodeURIComponent(id)}/get-all`),
  subtitles: (streamUrl: string) => getJSON<{ subtitles: SubtitleTrack[] }>(`${streamUrl}/subtitles`),
  pullSubtitles: async (path: string, language = 'en'): Promise<{ success: boolean; message: string }> => {
    // Not found/unavailable (422/503) is an expected, displayable outcome here, not an exception - but
    // still routed through postJSON so a 401 triggers the same session-expired flow every other
    // mutating call gets, instead of silently showing a generic failure.
    try {
      const data = await postJSON<{ success?: boolean; message?: string }>(path, { language });
      return { success: data.success !== false, message: data.message ?? 'Done.' };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Request failed.' };
    }
  },
  playlists: () => getJSON<PlaylistItem[]>('/api/playlists'),
  playlist: (id: string) => getJSON<PlaylistItem>(`/api/playlists/${encodeURIComponent(id)}`),
  createPlaylist: (name: string) => postJSON<PlaylistItem>('/api/playlists', { name }),
  renamePlaylist: (id: string, name: string) => patchJSON<PlaylistItem>(`/api/playlists/${encodeURIComponent(id)}`, { name }),
  deletePlaylist: (id: string) => deleteJSON<{ success: boolean; id: string }>(`/api/playlists/${encodeURIComponent(id)}`),
  addPlaylistTrack: (id: string, track: PlaylistTrack) =>
    postJSON<PlaylistItem>(`/api/playlists/${encodeURIComponent(id)}/tracks`, { track }),
  removePlaylistTrack: (id: string, trackId: string) =>
    deleteJSON<PlaylistItem>(`/api/playlists/${encodeURIComponent(id)}/tracks/${encodeURIComponent(trackId)}`),
  // Music discovery: plays, weekly mixes, prompted playlists, credits, lyrics translation and the year in review.
  recordMusicPlay: (play: { trackId: string; title: string; artistId?: string; artist?: string; albumId?: string; genre?: string; durationMs?: number }) =>
    postJSON<{ ok: boolean }>('/api/music/plays', play),
  musicMixes: () => getJSON<{ week: string; mixes: MusicMix[]; message?: string }>('/api/music/mixes'),
  promptPlaylist: (prompt: string) => postJSON<PromptedPlaylist>('/api/music/playlist-prompt', { prompt }),
  yearReview: (year: number) => getJSON<{ review: YearReview; years: number[] }>(`/api/review/${year}?tz=${-new Date().getTimezoneOffset()}`),
  albumCredits: (id: string) => getJSON<AlbumCredits>(`/api/albums/${encodeURIComponent(id)}/credits`),
  translateLyrics: (body: { artist: string; title: string; album?: string; language: string; lines: string[] }) =>
    postJSON<{ language: string; lines: string[]; cached: boolean }>('/api/lyrics/translate', body),
  search: (q: string) => getJSON<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`),
  searchDetect: (q: string) => getJSON<SearchDetection>(`/api/search/detect?q=${encodeURIComponent(q)}`),
  searchAll: (q: string) => getJSON<SearchAll>(`/api/search/all?q=${encodeURIComponent(q)}`),
  /** Streams the one search box: calls onSource as each source answers, fast ones first. */
  searchEverything: async (q: string, signal: AbortSignal, onSource: (source: SearchSourceName, data: unknown | null) => void) => {
    const res = await fetch(`/api/search/everything?q=${encodeURIComponent(q)}`, { signal });
    if (!res.ok || !res.body) throw new Error(`Search failed (${res.status})`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const line = (text: string) => { if (!text.trim()) return; const r = JSON.parse(text) as { source: SearchSourceName; ok: boolean; data?: unknown }; onSource(r.source, r.ok ? r.data ?? null : null); };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(line);
    }
    line(buffer);
  },
  searchCover: (q: string) => getJSON<{ query: string; cover: string }>(`/api/search/cover?q=${encodeURIComponent(q)}`),
  suggestions: (q: string) => getJSON<{ suggestions: SearchSuggestion[] }>(`/api/search/suggestions?q=${encodeURIComponent(q)}`),
  downloads: () => getJSON<DownloadItem[]>('/api/downloads'),
  pauseDownload: (id: string) => postJSON<{ id: string; success: boolean; message: string }>(`/api/downloads/${encodeURIComponent(id)}/pause`),
  resumeDownload: (id: string) => postJSON<{ id: string; success: boolean; message: string }>(`/api/downloads/${encodeURIComponent(id)}/resume`),
  removeDownload: (id: string) => postJSON<{ success: boolean; id: string }>(`/api/downloads/${encodeURIComponent(id)}/remove`),
  deleteDownloadFiles: (id: string) => postJSON<{ success: boolean; id: string; message: string }>(`/api/downloads/${encodeURIComponent(id)}/delete-files`),
  requests: async () => {
    // Every page, not just the first 100: past that, older requests were invisible and could not be acted on.
    const items: RequestItem[] = [];
    for (let page = 1; page <= 50; page++) {
      const result = await getJSON<{ items: RequestItem[]; hasMore?: boolean }>(`/api/requests?limit=100&page=${page}`);
      items.push(...result.items);
      if (!result.hasMore) break;
    }
    return items;
  },
  request: (id: string) => getJSON<RequestItem>(`/api/requests/${encodeURIComponent(id)}`),
  indexers: () => getJSON<{ indexers: Indexer[] }>('/api/indexers'),
  indexerCatalog: (q: string, adult = false) => getJSON<{ indexers: IndexerDefinition[]; totalPublic: number; totalAdult: number }>(`/api/indexers/catalog?q=${encodeURIComponent(q)}${adult ? '&adult=1' : ''}`),
  enableAllPublicIndexers: () => postJSON<BulkIndexers>('/api/indexers/enable-public', {}),
  bulkIndexerStatus: () => getJSON<BulkIndexers>('/api/indexers/enable-public/status'),
  addIndexer: (definitionName: string) => postJSON<{ success: boolean; message: string }>('/api/indexers', { definitionName }),
  testIndexer: (id: number) => postJSON<{ success: boolean; message: string }>(`/api/indexers/${id}/test`),
  removeIndexer: (id: number) => requestJSON<{ success: boolean; message: string }>('DELETE', `/api/indexers/${id}`),
  setupStatus: () => getJSON<SetupStatus>('/api/setup/status'),
  notifications: () => getJSON<NotificationList>('/api/notifications'),
  markNotificationsRead: (body: { ids?: number[]; all?: boolean }) => postJSON<NotificationList>('/api/notifications/read', body),
  testChannel: (channel: NotificationChannel) => postJSON<{ ok: boolean }>('/api/notifications/test', { channel }),
  backups: () => getJSON<{ backups: BackupInfo[] }>('/api/backup'),
  createBackup: () => postJSON<{ backup: BackupInfo; backups: BackupInfo[] }>('/api/backup'),
  deleteBackup: (name: string) => requestJSON<{ backups: BackupInfo[] }>('DELETE', `/api/backup/${encodeURIComponent(name)}`),
  restoreBackup: (name: string) => postJSON<{ ok: boolean; message: string }>(`/api/backup/${encodeURIComponent(name)}/restore`),
  uploadRestore: async (file: File) => {
    const res = await fetch('/api/backup/restore', { method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: file });
    const body = await res.json().catch(() => ({})) as { message?: string };
    if (!res.ok) throw new Error(body.message ?? `Restore failed (${res.status})`);
    return body as { ok: boolean; message: string };
  },
  qualityProfiles: (mediaType: string) => getJSON<{ profiles: Array<{ id: number; name: string }>; defaultName: string }>(`/api/quality-profiles?mediaType=${encodeURIComponent(mediaType)}`),
  titleQuality: (mediaType: string, id: string) => getJSON<{ profiles: Array<{ id: number; name: string }>; current: number | null }>(`/api/quality/${encodeURIComponent(mediaType)}/${encodeURIComponent(id)}`),
  setTitleQuality: (mediaType: string, id: string, profileId: number, search = true) => postJSON<{ success: boolean; message: string }>(`/api/quality/${encodeURIComponent(mediaType)}/${encodeURIComponent(id)}`, { profileId, search }),
  createRequest: (body: { title: string; year?: number; overview?: string; mediaType?: MediaKind; selectedProviderId?: string; qualityProfile?: string; seasonMode?: SeasonMode }) =>
    postJSON<{ ok: boolean; request?: RequestItem; message?: string; code?: string }>('/api/requests', body),
  approveRequest: (id: string) => postJSON<RequestItem>(`/api/requests/${encodeURIComponent(id)}/approve`),
  cancelRequest: (id: string) => postJSON<RequestItem>(`/api/requests/${encodeURIComponent(id)}/cancel`),
  integrations: () => getJSON<IntegrationStatus[]>('/api/integrations'),
  integrationsDetect: () => getJSON<Array<{ adapter: string; url: string; reachable: boolean }>>('/api/integrations/detect'),
  onboardingStatus: () => getJSON<{ required: boolean }>('/api/onboarding'),
  completeOnboarding: () => postJSON<{ required: boolean }>('/api/onboarding', { complete: true }),
  aiHealth: () => getJSON<AiHealth>('/api/ai/health'),
  aiTools: () => getJSON<{ tools: AiTool[] }>('/api/ai/tools'),
  aiModels: () => getJSON<{ models: AiModel[] }>('/api/ai/models'),
  aiPullModel: (model: string) => postJSON<{ success: boolean; model: string; status: string }>('/api/ai/pull', { model }),
  aiPullStatus: (model: string) => getJSON<PullStatus>(`/api/ai/pull/${encodeURIComponent(model)}/status`),
  refresh: () => postJSON<{ refreshedAt: string; cleared: string[]; requestsChecked: boolean; queuesNudged: string[] }>('/api/refresh'),
  aiPullActive: () => getJSON<{ jobs: PullStatus[] }>('/api/ai/pull/active'),
  aiModelCatalog: (q: string) => getJSON<ModelCatalogResponse>(`/api/ai/models/catalog?q=${encodeURIComponent(q)}`),
  themes: () => getJSON<ThemeSummary[]>('/api/themes'),
  importTheme: (theme: unknown, tokens: unknown) => postJSON<{ success: boolean; id: string; name: string }>('/api/themes/import', { theme, tokens }),
  deleteTheme: async (id: string) => { const r = await fetch(`/api/themes/${encodeURIComponent(id)}`, { method: 'DELETE' }); if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { message?: string }).message ?? 'Could not remove theme.'); },
  serviceStatus: () => getJSON<{ running: number; services: string[]; error?: string }>('/api/services/status'),
  serviceConfig: () => getJSON<Record<string, { url: string; apiKey: string; hasCredentials?: boolean; enabled?: boolean }>>('/api/services/config'),
  launchServices: () => postJSON<{ launched: boolean; message: string }>('/api/services/launch'),
  checkUpdate: () => getJSON<{ available: boolean; currentVersion?: string; latestVersion?: string; releaseName?: string; publishedAt?: string; url?: string; notes?: string; message?: string }>('/api/services/check-update'),
  stopService: (service: string) => postJSON<{ stopped: boolean; message: string }>(`/api/services/stop/${encodeURIComponent(service)}`),
  startService: (service: string) => postJSON<{ started: boolean; message: string }>(`/api/services/start/${encodeURIComponent(service)}`),
  theme: (id: string) => getJSON<ThemeDetail>(`/api/themes/${encodeURIComponent(id)}`),
  activeTheme: () => getJSON<ThemeDetail & { id: string }>(`/api/themes/active`),
  activateTheme: (id: string) => postJSON<{ success: boolean; activeTheme: string; cssVars: Record<string, string> }>(`/api/themes/${encodeURIComponent(id)}/activate`),
  aiChat: (body: {
    message: string;
    history?: { role: 'user' | 'assistant'; content: string }[];
    confirm?: { id: string };
  }) => postJSON<AgentReply>('/api/ai/chat', body),
  aiChatStream: async (
    body: { message: string; history?: { role: 'user' | 'assistant'; content: string }[]; confirm?: { id: string } },
    onDelta: (text: string) => void
  ): Promise<AgentReply> => {
    const res = await fetch('/api/ai/chat/stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok || !res.body) throw new Error(`Request failed (${res.status}).`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let final: AgentReply | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const evt = JSON.parse(line) as { delta?: string; done?: boolean; reply?: AgentReply };
        if (evt.delta) onDelta(evt.delta);
        if (evt.done && evt.reply) final = evt.reply;
      }
    }
    if (!final) throw new Error('The assistant stopped answering before finishing.');
    return final;
  },
  verifyMedia: (id: string) => getJSON<VerifyResult>(`/api/media/${encodeURIComponent(id)}/verify`),
  mediaDescription: (id: string) => getJSON<MediaDescription>(`/api/media/${encodeURIComponent(id)}/description`),
  /** "Previously on" (an episode, with its show id) or "Catch me up" (a film), up to `at` seconds. */
  recap: (kind: 'episode' | 'movie', id: string, at: number, seriesId?: string) =>
    getJSON<RecapResult>(`/api/recap/${kind}/${encodeURIComponent(id)}?at=${Math.max(0, Math.floor(at))}${seriesId ? `&series=${encodeURIComponent(seriesId)}` : ''}`),
  movieCast: (id: string) => getJSON<{ mediaId: string; title: string; cast: { name: string; role: string; photo?: string }[]; source: string }>(`/api/movies/${encodeURIComponent(id)}/cast`).then(r => r.cast),
  toggleIntegration: (adapter: string) =>
    postJSON<IntegrationStatus>(`/api/integrations/${encodeURIComponent(adapter)}/toggle`),
  saveIntegrationConfig: (adapter: string, body: { url: string; apiKey: string }) =>
    postJSON<IntegrationStatus & { message?: string }>(`/api/integrations/${encodeURIComponent(adapter)}/config`, body),
  aiPermissions: () => getJSON<{ level: string; levels: string[] }>('/api/ai/permissions'),
  setAiPermissions: (level: string) => postJSON<{ level: string }>('/api/ai/permissions', { level }),
  aiHistory: () => getJSON<{ history: AiActionRecord[] }>('/api/ai/history'),
  activity: () => getJSON<ActivityEvent[]>('/api/activity'),
  /** Thumbs up (1), down (-1) or clear (0) for a movie or show. */
  setThumb: (mediaType: 'movie' | 'series', mediaId: string, thumb: 1 | -1 | 0) =>
    postJSON<{ mediaType: string; mediaId: string; thumb: 1 | -1 | 0 }>(`/api/ratings/${encodeURIComponent(mediaType)}/${encodeURIComponent(mediaId)}`, { thumb }),
  homeLayout: () => getJSON<{ rails: HomeLayoutRail[] }>('/api/home-layout'),
  /** Replace this viewer's home layout. An empty list resets it to the default. */
  saveHomeLayout: (rails: HomeLayoutRail[]) => requestJSON<{ rails: HomeLayoutRail[] }>('PUT', '/api/home-layout', { rails }),
  progress: (mediaType: string, mediaId: string) => getJSON<WatchProgress>(`/api/progress/${encodeURIComponent(mediaType)}/${encodeURIComponent(mediaId)}`),
  saveProgress: (mediaType: string, mediaId: string, positionSeconds: number, durationSeconds: number, seriesId?: string) =>
    postJSON<WatchProgress>(`/api/progress/${encodeURIComponent(mediaType)}/${encodeURIComponent(mediaId)}`, { positionSeconds, durationSeconds, ...(seriesId ? { seriesId } : {}) }),
  scanLibrary: (types?: string[]) => postJSON<{ results: Array<{ library: string; success: boolean; message: string }> }>('/api/library/scan', { types }),
  setFlags: (mediaType: string, mediaId: string, patch: { favorite?: boolean; watched?: boolean }) =>
    postJSON<{ favorite: boolean; watched: boolean }>(`/api/me/flags/${encodeURIComponent(mediaType)}/${encodeURIComponent(mediaId)}`, patch),
  clearProgress: (mediaType: string, mediaId: string) => {
    const res = fetch(`/api/progress/${encodeURIComponent(mediaType)}/${encodeURIComponent(mediaId)}`, { method: 'DELETE' });
    return { cleared: true, res };
  },
  libraryProgress: (mediaType: string) => getJSON<{ mediaType: string; progress: Record<string, WatchProgress> }>(`/api/progress/library/${encodeURIComponent(mediaType)}`),
  deleteMovie: (id: string, deleteFiles = false) => {
    const res = fetch(`/api/movies/${encodeURIComponent(id)}?deleteFiles=${deleteFiles}`, { method: 'DELETE' });
    return res.then(async r => {
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        throw new Error(body?.message ?? `Could not remove movie (${r.status})`);
      }
      return r.json() as Promise<{ success: boolean; id: string; deleteFiles: boolean; message: string }>;
    });
  },
  deleteSeries: (id: string, deleteFiles = false) => {
    const res = fetch(`/api/series/${encodeURIComponent(id)}?deleteFiles=${deleteFiles}`, { method: 'DELETE' });
    return res.then(async r => {
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        throw new Error(body?.message ?? `Could not remove series (${r.status})`);
      }
      return r.json() as Promise<{ success: boolean; id: string; deleteFiles: boolean; message: string }>;
    });
  },
  deleteArtist: (id: string, deleteFiles = false) => {
    const res = fetch(`/api/artists/${encodeURIComponent(id)}?deleteFiles=${deleteFiles}`, { method: 'DELETE' });
    return res.then(async r => {
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        throw new Error(body?.message ?? `Could not remove artist (${r.status})`);
      }
      return r.json() as Promise<{ success: boolean; id: string; deleteFiles: boolean; message: string }>;
    });
  },
  serverSettings: () => getJSON<ServerSettings>('/api/server-settings'),
  saveServerSettings: (body: Partial<ServerSettings> & { confirm?: string }) =>
    postJSON<ServerSettings>('/api/server-settings', body),
  testOutboundProxy: () => getJSON<{ ok: boolean; detail: string; latencyMs?: number }>('/api/server-settings/proxy-test'),
  health: () => getJSON<{ status: string; version: string }>('/api/health'),
  removeRequest: (id: string) => {
    const res = fetch(`/api/requests/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return res.then(async r => {
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        throw new Error(body?.message ?? `Could not remove request (${r.status})`);
      }
      return r.json() as Promise<{ removed: boolean; id: string }>;
    });
  },
  stopRequest: (id: string) => postJSON<RequestItem & { stopped: boolean }>(`/api/requests/${encodeURIComponent(id)}/stop`)
};

export interface ActivityEvent {
  id: string;
  timestamp: string;
  service: string;
  type: string;
  status: string;
  humanReadable: string;
  technicalDetails?: Record<string, unknown>;
  /** Where the event opens (notifications have one). */
  link?: string;
}

export interface AiActionRecord {
  timestamp: string;
  tool: string;
  arguments: Record<string, unknown>;
  success: boolean;
  requiredConfirmation: boolean;
  message: string;
}

export interface ThemeSummary {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  categories?: string[];
  active: boolean;
  installedAt?: string;
  mode: 'dark' | 'light';
  custom: boolean;
  cssVars: Record<string, string>;
}

export interface ThemeDetail {
  manifest: { id: string; name: string; description: string; author: string; version: string; categories?: string[] };
  cssVars: Record<string, string>;
  mode: 'dark' | 'light';
  id?: string;
}
