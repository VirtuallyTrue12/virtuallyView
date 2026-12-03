import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { SonarrAdapter } from '../../packages/integrations/src/adapters/SonarrAdapter.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-04T10:00:00Z');
const day = (d: number) => new Date(NOW + d * DAY).toISOString().slice(0, 10);

type Ep = { id: string; seriesId: string; seasonNumber: number; episodeNumber: number; title: string; hasFile: boolean; monitored: boolean; airDate?: string };
const ep = (season: number, n: number, o: Partial<Ep> = {}): Ep => ({ id: `episode-${season}${String(n).padStart(2, '0')}`, seriesId: 'sonarr-1', seasonNumber: season, episodeNumber: n, title: `E${n}`, hasFile: season === 1, monitored: season === 1, airDate: day(-30), ...o });
const show = (later: Partial<Ep> = {}) => [1, 2, 3, 4].map(n => ep(1, n)).concat([1, 2, 3, 4].map(n => ep(2, n, later)));

const spy = vi.hoisted(() => ({
  episodes: [] as unknown[], monitored: [] as unknown[], approval: 'none', notes: [] as Array<{ title: string; userId?: string }>, asked: [] as unknown[]
}));
vi.mock('../../apps/server/src/services/registry.js', () => ({
  getAdapter: () => ({
    getEpisodes: async () => spy.episodes,
    getItem: async () => ({ title: 'Severance', year: 2022, artwork: { poster: '/p.jpg' } }),
    monitorSeasons: async (id: string, seasons: number[]) => { spy.monitored.push([id, seasons]); return { success: true, message: 'ok', seasons }; }
  })
}));
vi.mock('../../apps/server/src/services/notifications.js', () => ({ notify: (n: { title: string; userId?: string }) => { spy.notes.push(n); } }));
vi.mock('../../apps/server/src/services/server-settings.js', () => ({ getServerSettings: () => ({ requests: { approval: spy.approval } }) }));
vi.mock('../../apps/server/src/services/requests.js', () => ({ addSeasonRequest: (r: unknown) => { spy.asked.push(r); } }));

let dir = '';
let next: typeof import('../../apps/server/src/services/next-season.js');
let db: typeof import('../../apps/server/src/db/app-db.js');
let users: Record<string, string> = {};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vv-next-'));
  process.env.VV_DATA_DIR = dir;
  const auth = await import('../../apps/server/src/services/auth.js');
  next = await import('../../apps/server/src/services/next-season.js');
  db = await import('../../apps/server/src/db/app-db.js');
  auth.createAccount('admin', 'a-long-password-1', 'admin');
  auth.createAccount('kim', 'a-long-password-2', 'user');
  users = Object.fromEntries(auth.listUsers().map(u => [u.username, u.id]));
});
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }); });

let clock = NOW;
const watching = (who: string, episodeId: string) => {
  db.run('DELETE FROM series_last');
  db.run('INSERT INTO series_last (user_id, series_id, episode_id, updated_at) VALUES (?, ?, ?, ?)', users[who]!, 'sonarr-1', episodeId, new Date(NOW).toISOString());
};
const check = () => { clock += 10 * 60_000; return next.checkNextSeasons(clock); };

beforeEach(() => {
  db.run('DELETE FROM next_season_done');
  spy.episodes = show(); spy.monitored.length = 0; spy.notes.length = 0; spy.asked.length = 0; spy.approval = 'none';
});

describe('seasonToFetch', () => {
  const eps = show() as never;
  test('fires on the last two episodes of a season, not before', () => {
    expect(next.seasonToFetch(eps, 'episode-102', NOW)).toBeNull();
    expect(next.seasonToFetch(eps, 'episode-103', NOW)).toBe(2);
    expect(next.seasonToFetch(eps, 'episode-104', NOW)).toBe(2);
  });
  test('skips a next season that has not aired, or is already monitored or downloaded', () => {
    expect(next.seasonToFetch(show({ airDate: day(20) }) as never, 'episode-104', NOW)).toBeNull();
    expect(next.seasonToFetch(show({ monitored: true }) as never, 'episode-104', NOW)).toBeNull();
    expect(next.seasonToFetch(show({ hasFile: true }) as never, 'episode-104', NOW)).toBeNull();
  });
  test('the last season of a show has no next season', () => {
    expect(next.seasonToFetch(show() as never, 'episode-204', NOW)).toBeNull();
  });
});

describe('checkNextSeasons', () => {
  test('monitors and searches the next season once and tells the profile', async () => {
    watching('admin', 'episode-103');
    expect(await check()).toBe(1);
    expect(spy.monitored).toEqual([['sonarr-1', [2]]]);
    expect(spy.notes).toEqual([expect.objectContaining({ title: 'Season 2 of Severance is on its way', userId: users.admin })]);
    expect(await check()).toBe(0);
    expect(spy.monitored).toHaveLength(1);
  });
  test('does nothing before the last two episodes', async () => {
    watching('admin', 'episode-101');
    expect(await check()).toBe(0);
    expect(spy.monitored).toHaveLength(0);
  });
  test('a profile that needs approval creates a pending request instead of searching', async () => {
    spy.approval = 'users';
    watching('kim', 'episode-104');
    expect(await check()).toBe(1);
    expect(spy.monitored).toHaveLength(0);
    expect(spy.asked).toEqual([expect.objectContaining({ seriesId: 'sonarr-1', season: 2, userId: users.kim })]);
  });
  test('without the approval rule a user profile searches directly', async () => {
    watching('kim', 'episode-104');
    expect(await check()).toBe(1);
    expect(spy.monitored).toHaveLength(1);
  });
});

describe('Sonarr add payload', () => {
  const posted = async (req: Record<string, unknown>, seasons: number) => {
    const adapter = new SonarrAdapter();
    await adapter.connect({ url: 'http://sonarr.invalid', apiKey: 'test-only' });
    let body: Record<string, unknown> = {};
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === 'POST') { body = JSON.parse(String(init.body)); return new Response(JSON.stringify({ id: 7 })); }
      if (path.includes('/qualityprofile')) return new Response(JSON.stringify([{ id: 4, name: 'HD-1080p' }]));
      if (path.includes('/rootfolder')) return new Response(JSON.stringify([{ path: '/tv', accessible: true }]));
      return new Response(JSON.stringify([{ tvdbId: 5, title: 'Show', year: 2020, seasons: [0, ...Array.from({ length: seasons }, (_, i) => i + 1)].map(seasonNumber => ({ seasonNumber })) }]));
    }));
    const result = await adapter.add({ title: 'Show', type: 'series', ...req });
    vi.unstubAllGlobals();
    return { body, result };
  };
  test('season by season monitors only the first season and keeps new seasons monitored', async () => {
    const { body, result } = await posted({ seasonMode: 'season-by-season' }, 2);
    expect(body).toMatchObject({ monitorNewItems: 'all', addOptions: { monitor: 'firstSeason', searchForMissingEpisodes: true } });
    expect(result.seasonMode).toBe('season-by-season');
  });
  test('whole show leaves Sonarr monitoring everything', async () => {
    const { body, result } = await posted({ seasonMode: 'whole' }, 8);
    expect((body.addOptions as Record<string, unknown>).monitor).toBeUndefined();
    expect(result.seasonMode).toBe('whole');
  });
  test('default: 3 or more seasons go season by season, fewer go whole', async () => {
    expect((await posted({}, 3)).result.seasonMode).toBe('season-by-season');
    expect((await posted({}, 2)).result.seasonMode).toBe('whole');
  });
  test('an imported folder keeps monitor existing', async () => {
    const { body } = await posted({ existingPath: '/tv/Show', seasonMode: 'season-by-season' }, 5);
    expect(body).toMatchObject({ addOptions: { monitor: 'existing' } });
  });
});
