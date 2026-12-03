import './lib/env-files.js';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import Fastify, { type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';

import { WEB_DIST_DIR } from './lib/paths.js';
import dashboardRoutes from './routes/dashboard.js';
import mediaRoutes from './routes/media.js';
import downloadsRoutes from './routes/downloads.js';
import aiRoutes from './routes/ai.js';
import requestsRoutes from './routes/requests.js';
import integrationsRoutes from './routes/integrations.js';
import streamRoutes from './routes/stream.js';
import recapRoutes from './routes/recap.js';
import themesRoutes from './routes/themes.js';
import serviceLaunchRoutes from './routes/service-launch.js';
import activityRoutes from './routes/activity.js';
import progressRoutes from './routes/progress.js';
import serverSettingsRoutes from './routes/server-settings.js';
import musicRoutes from './routes/music.js';
import playlistRoutes from './routes/playlists.js';
import artistCoversRoutes from './routes/artist-covers.js';
import searchRoutes from './routes/search.js';
import diagnosticsRoutes from './routes/diagnostics.js';
import systemRoutes from './routes/system.js';
import userDataRoutes from './routes/user-data.js';
import notificationRoutes from './routes/notifications.js';
import indexerRoutes from './routes/indexers.js';
import backupRoutes from './routes/backup.js';
import musicVideoRoutes from './routes/music-videos.js';
import releaseRoutes from './routes/releases.js';
import youtubeRoutes from './routes/youtube.js';
import troubleshootRoutes from './routes/troubleshoot.js';
import settingsOverviewRoutes from './routes/settings-overview.js';
import importExistingRoutes from './routes/import-existing.js';
import offlineRoutes from './routes/offline.js';
import ratingRoutes from './routes/ratings.js';
import homeLayoutRoutes from './routes/home-layout.js';
import discoverRoutes from './routes/discover.js';
import { startDiscover } from './services/discover.js';
import { startReleaseRadar } from './services/release-radar.js';
import { recordChange } from './services/settings-history.js';
import lyricsRoutes from './routes/lyrics.js';
import musicDiscoveryRoutes from './routes/music-discovery.js';
import subtitleRoutes from './routes/subtitles.js';
import watchPartyRoutes from './routes/watch-party.js';
import musicTogetherRoutes from './routes/music-together.js';
import peopleRoutes from './routes/people.js';
import castRoutes from './routes/cast.js';
import liveRoutes from './routes/live.js';
import radioRoutes from './routes/radio.js';
import invidiousRoutes from './routes/invidious.js';
import kiwixRoutes from './routes/kiwix.js';
import appsRoutes from './routes/apps.js';
import refreshRoutes from './routes/refresh.js';
import libraryFolderRoutes from './routes/library-folders.js';
import bookRoutes from './routes/books.js';
import artRoutes from './routes/art.js';
import setupRoutes from './routes/setup.js';
import profileRoutes from './routes/profiles.js';
import tvAppRoutes from './routes/tv-app.js';
import { kidsBlocked } from './services/kids.js';
import { VERSION } from './lib/version.js';
import { redactUrl } from './lib/redact.js';
import { all } from './db/app-db.js';
import { startAutoBackup } from './services/backup.js';
import { startAiDigest } from './services/ai-digest.js';
import { startAutoUpdate } from './services/auto-update.js';
import { startDownloadDoctor } from './services/download-doctor.js';
import { startStoragePlanner } from './services/storage-planner.js';
import { startNewArrivalWatch } from './services/new-arrivals.js';
import { startBacklogSearch } from './services/backlog-search.js';
import { startAutoHeal } from './services/auto-repair.js';
import { startMusicVideoFiler } from './services/music-video-library.js';
import { startRequestSync } from './services/requests.js';
import { getAuthBackdrop } from './services/backdrop.js';
import { getServerSettings } from './services/server-settings.js';
import { runAsActor } from './services/user-context.js';
import { notify } from './services/notifications.js';
import {
  authenticate,
  authEnabled,
  createAccount,
  currentUser,
  deleteUser,
  isAdmin,
  isAuthenticated,
  listUsers,
  readSessionCookie,
  revoke,
  changeOwnPassword,
  listSessions,
  revokeOtherSessions,
  revokeSessionById,
  setUserPassword,
  setUserRole,
  setupRequired,
  issueSession,
  updateProfile,
  type Role
} from './services/auth.js';
import { verifyStreamToken, signStreamPath, isStreamPath, shareOrigin } from './services/stream-token.js';
import { startQuickConnect, pollQuickConnect, approveQuickConnect } from './services/quick-connect.js';

// Node gives each address of a host 250 ms to connect before trying the next. Far-away servers (a US radio
// station seen from India answers in ~275 ms) never got through. One second each still falls back quickly.
setDefaultAutoSelectFamilyAttemptTimeout(1000);

/**
 * Whether to believe X-Forwarded-For. Off by default: with it on and no proxy in
 * front, anyone can claim any address and dodge the sign-in rate limit. Set
 * TRUST_PROXY to a hop count or to addresses/keywords (for example
 * "loopback,uniquelocal") when a reverse proxy such as Caddy sits in front.
 */
function trustProxySetting(): boolean | number | string[] {
  const raw = (process.env.TRUST_PROXY ?? '').trim();
  if (!raw || /^(false|0|no|off)$/i.test(raw)) return false;
  if (/^(true|yes|on)$/i.test(raw)) return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw.split(',').map(part => part.trim()).filter(Boolean);
}

const server = Fastify({
  logger: {
    redact: { paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'], censor: '[redacted]' },
    serializers: {
      req: request => ({ method: request.method, url: redactUrl(request.url), host: request.headers?.host, remoteAddress: request.ip, remotePort: request.socket?.remotePort })
    }
  },
  // A hop count is accepted at runtime even though the type omits it.
  trustProxy: trustProxySetting() as boolean | string[],
  bodyLimit: 2 * 1024 * 1024
});
// Baseline security headers on every response. No Content-Security-Policy here on purpose: the app loads
// posters and cover art from several public providers and embeds a couple of optional services (Videos,
// Kiwix) in iframes on their own ports, and a CSP written without exhaustively knowing every one of those
// addresses risks silently breaking a page rather than protecting it. Referrer-Policy is
// strict-origin-when-cross-origin, not the stricter same-origin: that is already every modern browser's own
// default when no policy is set at all, so it adds no real exposure, and it is also what the hero's YouTube
// trailer embed needs - YouTube's iframe player depends on seeing this site's origin as a referrer to
// initialize, and a same-origin policy strips that entirely, which is exactly what "Video player
// configuration error" over the trailer means. The other two close the concrete gap that matters most for
// a browser dashboard with no login-attempt lockout beyond rate limiting: a hostile page framing this one
// to trick an administrator into clicking something ("clickjacking").
server.addHook('onSend', (request, reply, payload, done) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'SAMEORIGIN');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  // The static file server resets the type for pre-compressed copies, so the service worker type is set here, last.
  if (request.raw.url?.split('?')[0] === '/sw.js') reply.header('Content-Type', 'text/javascript; charset=utf-8');
  done(null, payload);
});

const rateWindowMs = 60_000;
// Counts API calls per address. Pages, assets and media streams are exempt:
// a video makes hundreds of range requests and a household shares one address.
const rateLimit = Number(process.env.API_RATE_LIMIT ?? 1500);
const loginRateLimit = Number(process.env.LOGIN_RATE_LIMIT ?? 30);
const partyCodeRateLimit = Number(process.env.WATCH_PARTY_RATE_LIMIT ?? 20);
const loginCounts = new Map<string, { started: number; count: number }>();
const requestCounts = new Map<string, { started: number; count: number }>();
// A watch-party's 6-character code is the only thing standing between a guess and someone else's
// party (its playback state and what's playing); throttled separately and much tighter than the
// general API budget, since the general one is sized for a household's normal page traffic, not
// for resisting an authenticated user who scripts a guessing loop against it.
const partyCodeCounts = new Map<string, { started: number; count: number }>();
// Counters are per address and only matter for a minute: forget the old ones so a
// stream of different addresses cannot grow the maps without bound.
setInterval(() => {
  const cutoff = Date.now() - rateWindowMs;
  for (const map of [loginCounts, requestCounts, partyCodeCounts]) {
    for (const [address, bucket] of map) if (bucket.started < cutoff) map.delete(address);
  }
}, 30_000).unref();
const metrics = { requests: 0, errors: 0, timeouts: 0, startedAt: new Date().toISOString() };

/**
 * Session cookie; marked Secure whenever the request arrived over HTTPS (directly or via a reverse proxy).
 * SameSite=Lax, not Strict: every write route already needs a session with the right role, so Lax loses no
 * real protection here (a cross-site request only carries the cookie on a plain top-level GET navigation,
 * never on the POST/PUT/DELETE calls that change anything) while avoiding a real cost: several TV and
 * embedded browsers have had bugs that drop a Strict cookie set right after sign-in, silently leaving the
 * person signed out.
 */
function sessionCookie(token: string, maxAge: number, secure: boolean): string {
  return `vv_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function deviceLabel(ua: string | undefined): string {
  const agent = ua ?? '';
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  const os = /Android/.test(agent) ? 'Android' : /iPhone|iPad|iOS/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS X/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : 'unknown OS';
  return `${browser} on ${os}`;
}

// The web app's own build (a hash of its entry page), so an open tab can tell it is out of date after an update.
let webBuild: { mtime: number; id: string } | null = null;
function webBuildId(): string {
  try {
    const file = resolve(WEB_DIST_DIR, 'index.html');
    const mtime = statSync(file).mtimeMs;
    if (webBuild?.mtime !== mtime) webBuild = { mtime, id: createHash('sha1').update(readFileSync(file)).digest('hex').slice(0, 12) };
    return webBuild.id;
  } catch { return ''; }
}
server.get('/api/health', async (_request, reply) => reply.header('Cache-Control', 'no-store').send({ status: 'ok', version: VERSION, build: webBuildId() }));
// Ready means the app can actually serve: its database answers. Nothing about
// services or configuration is exposed, so container healthchecks can use it.
server.get('/api/ready', async (_request, reply) => {
  let database = false;
  try { all('SELECT 1'); database = true; } catch { /* reported below */ }
  return reply.code(database ? 200 : 503).send({ ready: database, database, version: VERSION });
});
server.get('/api/metrics', async () => ({ ...metrics, uptimeSeconds: Math.round(process.uptime()) }));
server.get('/api/auth/status', async request => {
  const token = readSessionCookie(request.headers.cookie);
  return {
    enabled: authEnabled(),
    setupRequired: setupRequired(),
    signupOpen: setupRequired() || getServerSettings().allowSignup,
    authenticated: isAuthenticated(token),
    user: currentUser(token)
  };
});
server.post<{ Body: { username?: string; password?: string; stayLoggedIn?: boolean } }>('/api/auth/login', async (request, reply) => {
  const stayLoggedIn = request.body?.stayLoggedIn === true;
  const token = authenticate(request.body?.username?.trim() ?? '', request.body?.password ?? '', stayLoggedIn, { device: deviceLabel(request.headers['user-agent']), ip: request.ip });
  if (!token) return reply.code(401).send({ message: 'Invalid username or password.' });
  const maxAge = stayLoggedIn ? 30 * 24 * 60 * 60 : 86400;
  reply.header('Set-Cookie', sessionCookie(token, maxAge, request.protocol === 'https'));
  return { enabled: true, authenticated: true, stayLoggedIn, user: currentUser(token) };
});
server.post<{ Body: { username?: string; password?: string; stayLoggedIn?: boolean } }>('/api/auth/signup', async (request, reply) => {
  if (!setupRequired() && !getServerSettings().allowSignup) {
    return reply.code(403).send({ message: 'Sign-up is closed. Ask the administrator to create an account for you.' });
  }
  const username = request.body?.username ?? '';
  const password = request.body?.password ?? '';
  const created = createAccount(username, password);
  if (!created.ok) return reply.code(400).send({ message: created.message });
  const stayLoggedIn = request.body?.stayLoggedIn === true;
  const token = authenticate(username.trim(), password, stayLoggedIn, { device: deviceLabel(request.headers['user-agent']), ip: request.ip });
  if (!token) return reply.code(500).send({ message: 'Account was created but could not be signed in.' });
  if (!setupRequired()) notify({ type: 'user.signup', role: 'admin', title: `${username.trim()} created an account`, link: '/settings?cat=users' });
  const maxAge = stayLoggedIn ? 30 * 24 * 60 * 60 : 86400;
  reply.header('Set-Cookie', sessionCookie(token, maxAge, request.protocol === 'https'));
  return { enabled: true, authenticated: true, stayLoggedIn, user: currentUser(token) };
});
server.post('/api/auth/logout', async (request, reply) => {
  revoke(readSessionCookie(request.headers.cookie));
  reply.header('Set-Cookie', sessionCookie('', 0, request.protocol === 'https'));
  return { authenticated: false };
});

// Quick Connect: sign in a TV or phone by typing a short code on a device that
// is already signed in. start and poll are public; approve needs a session.
server.post('/api/auth/quickconnect/start', async (request, reply) => {
  const started = startQuickConnect(deviceLabel(request.headers['user-agent']));
  if (!started) return reply.code(429).send({ message: 'Too many sign-ins waiting. Try again in a few minutes.' });
  return started;
});
server.get<{ Querystring: { secret?: string } }>('/api/auth/quickconnect/poll', async (request, reply) => {
  const polled = pollQuickConnect(request.query.secret ?? '');
  if (polled.status !== 'approved') return polled;
  const token = issueSession(polled.userId, true, { device: deviceLabel(request.headers['user-agent']), ip: request.ip });
  if (!token) return { status: 'expired' };
  reply.header('Set-Cookie', sessionCookie(token, 30 * 24 * 60 * 60, request.protocol === 'https'));
  return { status: 'approved', user: currentUser(token) };
});
server.post<{ Body: { code?: string } }>('/api/auth/quickconnect/approve', async (request, reply) => {
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (!me) return reply.code(401).send({ message: 'Authentication required.' });
  const result = approveQuickConnect(request.body?.code ?? '', me.id);
  if (!result.ok) return reply.code(400).send({ message: result.message });
  return { ok: true, device: result.device ?? 'the other device' };
});

// Profile picture (own account) and age limit (administrator).
server.post<{ Body: { avatar?: string } }>('/api/auth/profile/avatar', async (request, reply) => {
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (!me) return reply.code(401).send({ message: 'Authentication required.' });
  const result = updateProfile(me.id, { avatar: request.body?.avatar ?? '' });
  if (!result.ok) return reply.code(400).send({ message: result.message });
  return { user: currentUser(readSessionCookie(request.headers.cookie)) };
});
server.post<{ Params: { id: string }; Body: { maxRating?: string } }>('/api/auth/users/:id/limit', async (request, reply) => {
  if (!isAdmin(readSessionCookie(request.headers.cookie))) {
    return reply.code(403).send({ message: 'Administrator access required.' });
  }
  const result = updateProfile(request.params.id, { maxRating: request.body?.maxRating ?? '' });
  if (!result.ok) return reply.code(400).send({ message: result.message });
  return { users: listUsers() };
});

// Signed link for a TV or cast receiver: play one path as the signed-in person, without a cookie.
server.post<{ Body: { path?: string } }>('/api/stream-token', async (request, reply) => {
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (!me) return reply.code(401).send({ message: 'Authentication required.' });
  const path = String(request.body?.path ?? '').split('?')[0] ?? '';
  if (!isStreamPath(path)) return reply.code(400).send({ message: 'Only playback links can be signed.' });
  return { token: signStreamPath(path, me.id), origin: shareOrigin(request.headers.host, request.protocol) };
});

// Public: artwork for the cinematic sign-in screen. Runs before authentication,
// so it exposes nothing beyond cover art the library already surfaces.
server.get('/api/auth/backdrop', async () => ({ backdrop: await getAuthBackdrop() }));

// Administrator-only account management. These live under /api/auth/ (which the
// global auth gate skips), so each handler enforces the admin role itself.
server.get('/api/auth/users', async (request, reply) => {
  if (!isAdmin(readSessionCookie(request.headers.cookie))) {
    return reply.code(403).send({ message: 'Administrator access required.' });
  }
  return { users: listUsers() };
});
server.post<{ Body: { username?: string; password?: string; role?: string } }>('/api/auth/users', async (request, reply) => {
  if (!isAdmin(readSessionCookie(request.headers.cookie))) {
    return reply.code(403).send({ message: 'Administrator access required.' });
  }
  const role: Role = request.body?.role === 'admin' ? 'admin' : 'user';
  const created = createAccount(request.body?.username ?? '', request.body?.password ?? '', role);
  if (!created.ok) return reply.code(400).send({ message: created.message });
  recordChange('People', `Added the ${role === 'admin' ? 'administrator' : 'account'} "${request.body?.username ?? ''}"`);
  return { users: listUsers() };
});
server.post<{ Params: { id: string }; Body: { role?: string } }>('/api/auth/users/:id/role', async (request, reply) => {
  if (!isAdmin(readSessionCookie(request.headers.cookie))) {
    return reply.code(403).send({ message: 'Administrator access required.' });
  }
  const result = setUserRole(request.params.id, request.body?.role === 'admin' ? 'admin' : 'user');
  if (!result.ok) return reply.code(400).send({ message: result.message });
  recordChange('People', `An account was made ${request.body?.role === 'admin' ? 'an administrator' : 'a regular user'}`);
  return { users: listUsers() };
});
server.delete<{ Params: { id: string } }>('/api/auth/users/:id', async (request, reply) => {
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (!me || me.role !== 'admin') {
    return reply.code(403).send({ message: 'Administrator access required.' });
  }
  if (me.id === request.params.id) {
    return reply.code(400).send({ message: 'You cannot remove the account you are signed in with.' });
  }
  const result = deleteUser(request.params.id);
  if (!result.ok) return reply.code(400).send({ message: result.message });
  recordChange('People', 'An account was removed');
  return { users: listUsers() };
});
server.post<{ Params: { id: string }; Body: { password?: string } }>('/api/auth/users/:id/password', async (request, reply) => {
  if (!isAdmin(readSessionCookie(request.headers.cookie))) {
    return reply.code(403).send({ message: 'Administrator access required.' });
  }
  const result = setUserPassword(request.params.id, request.body?.password ?? '');
  if (!result.ok) return reply.code(400).send({ message: result.message });
  return { ok: true };
});
server.post<{ Body: { current?: string; next?: string } }>('/api/auth/password', async (request, reply) => {
  const token = readSessionCookie(request.headers.cookie);
  const me = currentUser(token);
  if (!me) return reply.code(401).send({ message: 'Authentication required.' });
  const result = changeOwnPassword(me.id, request.body?.current ?? '', request.body?.next ?? '', token);
  if (!result.ok) return reply.code(400).send({ message: result.message });
  return { ok: true };
});
server.get('/api/auth/sessions', async (request, reply) => {
  const token = readSessionCookie(request.headers.cookie);
  const me = currentUser(token);
  if (!me) return reply.code(401).send({ message: 'Authentication required.' });
  return { sessions: listSessions(me.id, me.role === 'admin', token) };
});
server.post('/api/auth/sessions/revoke-others', async (request, reply) => {
  const token = readSessionCookie(request.headers.cookie);
  const me = currentUser(token);
  if (!me || !token) return reply.code(401).send({ message: 'Authentication required.' });
  return { ok: true, signedOut: revokeOtherSessions(me.id, token) };
});
server.delete<{ Params: { id: string } }>('/api/auth/sessions/:id', async (request, reply) => {
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (!me) return reply.code(401).send({ message: 'Authentication required.' });
  if (!revokeSessionById(request.params.id, me.id, me.role === 'admin')) {
    return reply.code(404).send({ message: 'Session not found.' });
  }
  return { ok: true };
});

/**
 * The user a signed cast/TV link (`?st=`) was issued to, only while that account still exists right now.
 * A valid signature alone used to be enough: delete the account (or it never existed) and the link kept
 * working for the rest of its 6-hour life anyway, just as an unrestricted "shared guest" actor - which for
 * a link that had been carrying a child's age limit meant that limit silently stopped applying, and a
 * removed account's cast links kept working, exactly while the person who issued them can no longer do
 * anything about it. Re-reading the account fresh on every request already picks up a *tightened* limit
 * immediately; this closes the one case that fell through instead of being refused.
 */
function streamTokenOwner(request: FastifyRequest): ReturnType<typeof listUsers>[number] | null {
  if (request.method !== 'GET') return null;
  const [pathname = '', query = ''] = request.url.split('?');
  const owner = verifyStreamToken(new URLSearchParams(query).get('st') ?? undefined, pathname);
  return owner ? listUsers().find(u => u.id === owner) ?? null : null;
}

// Everything below runs as the signed-in user, so per-user data (watch
// progress, My List) resolves without threading a user id through every call.
server.addHook('onRequest', (request, _reply, done) => {
  const user = currentUser(readSessionCookie(request.headers.cookie)) ?? streamTokenOwner(request);
  runAsActor(user ? { userId: user.id, username: user.username, role: user.role, ...(user.maxRating ? { maxRating: user.maxRating } : {}), ...(user.isKid ? { kid: true } : {}) } : { userId: 'shared', username: 'guest', role: 'user' }, done);
});

// Regular users may watch, request and manage their own lists; anything that
// reconfigures the server or its services is administrator-only.
const ADMIN_ONLY_WRITE = [
  '/api/server-settings', '/api/integrations', '/api/services', '/api/onboarding', '/api/downloads/',
  '/api/themes', '/api/ai/pull', '/api/ai/permissions', '/api/system', '/api/library', '/api/quality', '/api/notifications/test', '/api/indexers', '/api/backup', '/api/live/playlists', '/api/live/health', '/api/live/record', '/api/live/recordings', '/api/setup/', '/api/kiwix/config', '/api/apps/', '/api/music-videos/', '/api/releases/', '/api/youtube/', '/api/member-edits/', '/api/troubleshoot/', '/api/downloads/repair'
];
// Reading how the server is wired (service addresses, what is reachable on the
// network, how to control containers) is administrator-only too.
const ADMIN_ONLY_READ = ['/api/integrations/detect', '/api/services/config', '/api/services/status', '/api/music-videos/', '/api/releases/', '/api/youtube/', '/api/troubleshoot', '/api/settings/', '/api/server-settings/proxy-test', '/api/library/unmapped', '/api/library/folders'];
server.addHook('preHandler', async (request, reply) => {
  if (request.method !== 'GET') return;
  const path = request.url.split('?')[0] ?? '';
  if (!ADMIN_ONLY_READ.some(prefix => path.startsWith(prefix))) return;
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (me && me.role !== 'admin') return reply.code(403).send({ message: 'Only an administrator can see that.' });
});

server.addHook('preHandler', async (request, reply) => {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
  const path = request.url.split('?')[0] ?? '';
  const adminOnly = ADMIN_ONLY_WRITE.some(prefix => path.startsWith(prefix)) ||
    (request.method === 'DELETE' && /^\/api\/(movies|series|artists)\//.test(path)) ||
    /^\/api\/movies\/[^/]+\/replace-file$/.test(path);
  if (!adminOnly) return;
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (me && me.role !== 'admin') {
    return reply.code(403).send({ message: 'Only an administrator can do that.' });
  }
});

// A Kids profile cannot reach requests, downloads, settings, apps or diagnostics (see services/kids.ts).
server.addHook('preHandler', async (request, reply) => {
  const path = request.url.split('?')[0] ?? '';
  const me = currentUser(readSessionCookie(request.headers.cookie));
  if (kidsBlocked(me?.isKid === true, request.method, path)) {
    return reply.code(403).send({ message: 'That is not available on a Kids profile.' });
  }
});

server.addHook('preHandler', async (request, reply) => {
  metrics.requests++;
  const path = request.url.split('?')[0] ?? '';
  const now = Date.now();
  const bump = (map: Map<string, { started: number; count: number }>) => {
    const current = map.get(request.ip);
    const bucket = !current || now - current.started >= rateWindowMs
      ? { started: now, count: 1 }
      : { ...current, count: current.count + 1 };
    map.set(request.ip, bucket);
    return bucket.count;
  };
  // Password guessing is limited tightly per address.
  if (request.method === 'POST' && (path === '/api/auth/login' || path === '/api/auth/signup' || path === '/api/auth/quickconnect/start' || path === '/api/auth/quickconnect/approve' || path === '/api/profiles/switch') && bump(loginCounts) > loginRateLimit) {
    return reply.code(429).header('Retry-After', '60').send({ error: 'rate_limited', message: 'Too many sign-in attempts. Wait a minute and try again.' });
  }
  // Only code lookups and joins are guesses; state, chat and clock calls are normal party traffic.
  if (request.method === 'GET' && /^\/api\/watch-party\/[^/]+(\/events)?$/.test(path) && bump(partyCodeCounts) > partyCodeRateLimit) {
    return reply.code(429).header('Retry-After', '60').send({ error: 'rate_limited', message: 'Too many watch-party requests. Wait a minute and try again.' });
  }
  const exempt = !path.startsWith('/api/') || path.startsWith('/api/stream/') || path.startsWith('/api/music/stream/') || path.startsWith('/api/live/relay') || path.startsWith('/api/photos/') || path.startsWith('/api/art');
  if (!exempt && bump(requestCounts) > rateLimit) {
    return reply.code(429).header('Retry-After', '60').send({ error: 'rate_limited', message: 'Too many requests. Try again shortly.' });
  }
  if (!request.url.startsWith('/api/') || request.url.startsWith('/api/auth/') || request.url === '/api/auth/status') return;
  // Health and metrics stay public so uptime monitors and container
  // healthchecks work without a dashboard session. They expose no
  // library or configuration data.
  if (request.url === '/api/health' || request.url === '/api/ready' || request.url === '/api/metrics') return;
  if (!isAuthenticated(readSessionCookie(request.headers.cookie))) {
    if (streamTokenOwner(request)) return;
    return reply.code(401).send({ message: 'Authentication required.' });
  }
});
server.setErrorHandler((error, request, reply) => {
  metrics.errors++;
  const err = error as { code?: string; statusCode?: number; message?: string };
  if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return reply.code(413).send({ error: 'payload_too_large', message: 'Request body is too large.' });
  }
  request.log.error({ err: error, url: redactUrl(request.url) }, 'request failed');
  return reply.code(err.statusCode ?? 500).send({ error: 'request_failed', message: err.statusCode ? err.message : 'Internal server error.' });
});

const start = async () => {
  await server.register(dashboardRoutes);
  await server.register(mediaRoutes);
  await server.register(downloadsRoutes);
  await server.register(aiRoutes);
  await server.register(requestsRoutes);
  await server.register(integrationsRoutes);
  await server.register(streamRoutes);
  await server.register(recapRoutes);
  await server.register(themesRoutes);
  await server.register(serviceLaunchRoutes);
  await server.register(activityRoutes);
  await server.register(progressRoutes);
  await server.register(serverSettingsRoutes);
  await server.register(musicRoutes);
  await server.register(lyricsRoutes);
  await server.register(musicDiscoveryRoutes);
  await server.register(subtitleRoutes);
  await server.register(watchPartyRoutes);
  await server.register(musicTogetherRoutes);
  await server.register(peopleRoutes);
  await server.register(castRoutes);
  await server.register(liveRoutes);
  await server.register(radioRoutes);
  await server.register(invidiousRoutes);
  await server.register(kiwixRoutes);
  await server.register(appsRoutes);
  await server.register(refreshRoutes);
  await server.register(libraryFolderRoutes);
  await server.register(bookRoutes);
  await server.register(artRoutes);
  await server.register(setupRoutes);
  await server.register(profileRoutes);
  await server.register(playlistRoutes);
  await server.register(artistCoversRoutes);
  await server.register(searchRoutes);
  await server.register(diagnosticsRoutes);
  await server.register(systemRoutes);
  await server.register(userDataRoutes);
  await server.register(notificationRoutes);
  await server.register(indexerRoutes);
  await server.register(backupRoutes);
  await server.register(musicVideoRoutes);
  await server.register(releaseRoutes);
  await server.register(youtubeRoutes);
  await server.register(troubleshootRoutes);
  await server.register(settingsOverviewRoutes);
  await server.register(importExistingRoutes);
  await server.register(offlineRoutes);
  await server.register(tvAppRoutes);
  await server.register(ratingRoutes);
  await server.register(homeLayoutRoutes);
  await server.register(discoverRoutes);

  // In production (Docker, `npm start`) the built web app ships alongside the
  // server, so one process serves both the API and the UI on one port. In
  // local dev, apps/web/dist won't exist yet - Vite serves the UI on :3001
  // instead and proxies /api here, so this is skipped without side effects.
  if (existsSync(WEB_DIST_DIR)) {
    await server.register(fastifyStatic, {
      root: WEB_DIST_DIR,
      // Sends the .br or .gz copy written at build time when the browser accepts it.
      preCompressed: true,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        // Install-as-app files. The browser must see a new service worker the moment it ships, so sw.js is never cached.
        if (filePath.endsWith('.webmanifest')) {
          res.type('application/manifest+json');
          res.header('Cache-Control', 'no-cache');
          return;
        }
        // The pre-compressed copies (sw.js.br, sw.js.gz) count too.
        if (/[\\/]sw\.js(\.br|\.gz)?$/.test(filePath)) {
          res.header('Cache-Control', 'no-cache');
          return;
        }
        // Files under /assets carry a content hash in their name, so they never
        // change: cache them for a year. The page itself is always re-checked so
        // a new release shows up on the next load.
        if (/[\\/]assets[\\/]/.test(filePath)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else if (filePath.endsWith('.html')) res.header('Cache-Control', 'no-cache');
        else res.header('Cache-Control', 'public, max-age=86400');
      }
    });
    server.setNotFoundHandler((request, reply) => {
      if (request.raw.url?.startsWith('/api')) {
        return reply.code(404).send({ error: 'not_found', message: `No route matches ${request.raw.url}.` });
      }
      return reply.sendFile('index.html');
    });
  }

  startRequestSync();
  startAutoBackup();
  startAiDigest();
  startAutoUpdate();
  startDownloadDoctor();
  startStoragePlanner();
  startNewArrivalWatch();
  startBacklogSearch();
  startAutoHeal();
  startMusicVideoFiler();
  startDiscover();
  startReleaseRadar();
  try {
    const port = Number(process.env.PORT ?? 3000);
    await server.listen({ port, host: '0.0.0.0' });
    console.log(`Server listening on port ${port}`);
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
};

// Background jobs (request sync, backups, the download doctor, digests) run fire-and-forget. One of
// them failing in a way nobody anticipated - a file vanishing mid-read, a service dropping between two
// calls - is a log line, not a reason for Node's default of taking the whole server down with it.
process.on('unhandledRejection', reason => {
  server.log.error({ err: reason }, 'unhandled rejection in a background task');
});

start();