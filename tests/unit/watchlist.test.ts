import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { parseDiscoverMovies } from '../../packages/integrations/src/adapters/RadarrAdapter.js';
import { parseSonarrCalendar } from '../../packages/integrations/src/adapters/SonarrAdapter.js';

const spy = vi.hoisted(() => ({
  requests: [] as Array<{ input: Record<string, unknown>; actor: { role: string; userId: string } }>,
  notes: [] as Array<{ title: string; userId?: string }>,
  outcome: { ok: true } as { ok: boolean; code?: string },
  approval: 'none'
}));

vi.mock('../../apps/server/src/services/requests.js', async () => {
  const { currentActor } = await import('../../apps/server/src/services/user-context.js');
  return {
    getRequests: () => [],
    createRequest: async (input: Record<string, unknown>) => { spy.requests.push({ input, actor: currentActor() }); return spy.outcome; }
  };
});
vi.mock('../../apps/server/src/services/notifications.js', () => ({ notify: (n: { title: string; userId?: string }) => { spy.notes.push(n); } }));
vi.mock('../../apps/server/src/services/server-settings.js', () => ({ getServerSettings: () => ({ requests: { approval: spy.approval } }) }));
vi.mock('../../apps/server/src/services/registry.js', () => ({ getAdapter: () => ({ discoverMovies: async () => [] }) }));

let dir = '';
type Watch = typeof import('../../apps/server/src/services/watchlist.js');
let watch: Watch;
let runAsActor: typeof import('../../apps/server/src/services/user-context.js').runAsActor;
let users: Record<string, { id: string; username: string }> = {};
const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-04T10:00:00Z');
const iso = (days: number) => new Date(NOW + days * DAY).toISOString();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vv-watch-'));
  process.env.VV_DATA_DIR = dir;
  const auth = await import('../../apps/server/src/services/auth.js');
  watch = await import('../../apps/server/src/services/watchlist.js');
  ({ runAsActor } = await import('../../apps/server/src/services/user-context.js'));
  auth.createAccount('admin', 'a-long-password-1', 'admin');
  auth.createAccount('kim', 'a-long-password-2', 'user');
  users = Object.fromEntries(auth.listUsers().map(u => [u.username, u]));
});
afterAll(async () => { (await import('../../apps/server/src/db/app-db.js')).closeDb(); rmSync(dir, { recursive: true, force: true }); });

const save = (who: string, t: Partial<import('../../apps/server/src/services/watchlist.js').SavedTitle> & { key: string }) =>
  runAsActor({ userId: users[who]!.id, username: who, role: who === 'admin' ? 'admin' : 'user' }, () =>
    watch.saveTitle({ kind: 'movie', title: t.key, release: {}, meta: {}, ...t }));
const left = (who: string) => runAsActor({ userId: users[who]!.id, username: who, role: 'admin' }, () => watch.savedTitles().map(t => t.key));
let clock = NOW;
const check = () => { clock += 2 * HOUR; return watch.checkWatchlist(clock); };

beforeEach(() => {
  spy.requests.length = 0; spy.notes.length = 0; spy.outcome = { ok: true }; spy.approval = 'none';
  for (const who of ['admin', 'kim']) runAsActor({ userId: users[who]!.id, username: who, role: 'admin' }, () => watch.savedTitles().forEach(t => watch.removeTitle(t.key)));
});

describe('release trigger', () => {
  test('a film whose digital release has passed is requested for the person who saved it, then leaves the list', async () => {
    save('admin', { key: 'movie:1', title: 'Dune: Part Three', year: 2026, providerId: '1', release: { status: 'inCinemas', inCinemas: iso(-90), digitalRelease: iso(-1) } });
    expect(await check()).toBe(1);
    expect(spy.requests).toHaveLength(1);
    expect(spy.requests[0]!.input).toMatchObject({ title: 'Dune: Part Three', mediaType: 'movie', selectedProviderId: '1' });
    expect(spy.requests[0]!.actor).toMatchObject({ userId: users.admin!.id, role: 'admin' });
    expect(spy.notes[0]).toMatchObject({ userId: users.admin!.id, title: 'Dune: Part Three is out at home: requested for you' });
    expect(left('admin')).toEqual([]);
  });

  test('a film that is only in cinemas is never requested', async () => {
    save('admin', { key: 'movie:2', release: { status: 'inCinemas', inCinemas: iso(-10), digitalRelease: iso(30) } });
    save('admin', { key: 'movie:3', release: { status: 'inCinemas', inCinemas: iso(-10) } });
    expect(await check()).toBe(0);
    expect(spy.requests).toHaveLength(0);
    expect(left('admin')).toEqual(expect.arrayContaining(['movie:2', 'movie:3']));
  });

  test('a title is requested once', async () => {
    save('admin', { key: 'movie:4', release: { digitalRelease: iso(-1) } });
    await check();
    await check();
    expect(spy.requests).toHaveLength(1);
  });

  test('a title Radarr still calls unreleased stays on the list for the next check', async () => {
    save('admin', { key: 'movie:5', release: { digitalRelease: iso(-1) } });
    spy.outcome = { ok: false, code: 'unreleased' };
    await check();
    expect(left('admin')).toEqual(['movie:5']);
    spy.outcome = { ok: true };
    await check();
    expect(left('admin')).toEqual([]);
  });

  test('a request that fails for another reason leaves the list with a note saying where to finish it', async () => {
    save('admin', { key: 'movie:9', title: 'Boom', release: { digitalRelease: iso(-1) } });
    spy.outcome = { ok: false, code: 'ambiguous', message: 'Several films match. Pick one.' } as typeof spy.outcome;
    expect(await check()).toBe(0);
    expect(left('admin')).toEqual([]);
    expect(spy.notes[0]).toMatchObject({ title: 'Boom is out, but could not be requested by itself', link: '/discover/movie/9' });
  });

  test('a profile that needs approval has its request made as that profile and is told it was sent for approval', async () => {
    spy.approval = 'users';
    save('kim', { key: 'movie:6', title: 'Heat 2', release: { digitalRelease: iso(-2) } });
    await check();
    expect(spy.requests[0]!.actor).toMatchObject({ userId: users.kim!.id, role: 'user' });
    expect(spy.notes[0]).toMatchObject({ userId: users.kim!.id, title: 'Heat 2 is out at home: sent for approval' });
  });

  test('a show is requested once its premiere has aired, not before', async () => {
    save('admin', { key: 'series:7', kind: 'series', title: 'Andor', premiere: iso(3).slice(0, 10) });
    save('admin', { key: 'series:8', kind: 'series', title: 'Severance', premiere: iso(-1).slice(0, 10) });
    await check();
    expect(spy.requests.map(r => r.input.title)).toEqual(['Severance']);
    expect(left('admin')).toEqual(['series:7']);
  });
});

describe('release dates read from the sources', () => {
  test('Radarr discover rows carry the dates', () => {
    const [m] = parseDiscoverMovies([{ tmdbId: 9, title: 'X', status: 'inCinemas', inCinemas: '2026-12-10T00:00:00Z', digitalRelease: '2027-01-20T00:00:00Z' }]);
    expect(m).toMatchObject({ status: 'inCinemas', inCinemas: '2026-12-10T00:00:00Z', digitalRelease: '2027-01-20T00:00:00Z' });
  });

  test('Sonarr calendar rows keep the show, season and air date', () => {
    const [e] = parseSonarrCalendar([{ seasonNumber: 3, episodeNumber: 1, airDateUtc: '2026-12-12T02:00:00Z', series: { id: 4, title: 'Fargo', tvMazeId: 55, genres: ['Crime'] } }, { seasonNumber: 1, series: {} }]);
    expect(e).toMatchObject({ seriesId: 'sonarr-4', title: 'Fargo', tvMazeId: 55, seasonNumber: 3, episodeNumber: 1, airDate: '2026-12-12T02:00:00Z' });
  });
});
