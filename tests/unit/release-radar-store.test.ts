import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

// The stored weekly radar: a build made while a source is down is kept for the hour only, and the weekly notice goes once.
const spy = vi.hoisted(() => ({ lidarrDown: true, notes: [] as string[] }));
vi.mock('../../apps/server/src/services/registry.js', () => ({
  getAdapter: () => ({
    calendar: async () => {
      if (spy.lidarrDown) throw new Error('down');
      return [{ id: 7, title: 'New Album', artist: 'Juice WRLD', releaseDate: '2026-12-01' }];
    }
  })
}));
vi.mock('../../apps/server/src/services/discover.js', () => ({ artistInputs: async () => ({ top: [], exclude: new Set<string>() }) }));
vi.mock('../../apps/server/src/services/discover-music.js', () => ({ artistReleases: async () => [] }));
vi.mock('../../apps/server/src/services/notifications.js', () => ({ notify: (n: { title: string }) => { spy.notes.push(n.title); } }));

let dir = '';
type Radar = typeof import('../../apps/server/src/services/release-radar.js');
let radar: Radar;
let asKim: <T>(fn: () => T) => T;
let kimId = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vv-radar-'));
  process.env.VV_DATA_DIR = dir;
  const auth = await import('../../apps/server/src/services/auth.js');
  const { run } = await import('../../apps/server/src/db/app-db.js');
  const { runAsActor } = await import('../../apps/server/src/services/user-context.js');
  radar = await import('../../apps/server/src/services/release-radar.js');
  auth.createAccount('kim', 'a-long-password-2', 'admin');
  const kim = auth.listUsers().find(u => u.username === 'kim')!;
  kimId = kim.id;
  asKim = fn => runAsActor({ userId: kim.id, username: 'kim', role: 'admin' }, fn);
  for (let i = 0; i < 6; i++) run("INSERT INTO music_plays (user_id, track_id, title, artist, played_at) VALUES (?, ?, 'Lucid Dreams', 'Juice WRLD', ?)", kim.id, `t${i}`, '2026-12-02T10:00:00Z');
});
afterAll(async () => { (await import('../../apps/server/src/db/app-db.js')).closeDb(); rmSync(dir, { recursive: true, force: true }); });

test('a radar built while Lidarr is down is rebuilt the next hour, and the weekly notice goes once', async () => {
  // Start just after this profile's weekly refresh hour (it depends on the profile's random id), so the test stays inside one week.
  let start = Date.parse('2026-12-04T10:00:00Z');
  while (radar.dueWeek(kimId, new Date(start)) === radar.dueWeek(kimId, new Date(start - 3_600_000))) start += 3_600_000;
  const at = (h: number) => new Date(start + 60_000 + h * 3_600_000);
  expect(await asKim(() => radar.releaseRadar(at(0)))).toEqual([]);
  spy.lidarrDown = false;
  // Same hour: the stored partial radar is used.
  expect(await asKim(() => radar.releaseRadar(at(0.5)))).toEqual([]);
  // Next hour: built again, now with the library release, and announced.
  expect((await asKim(() => radar.releaseRadar(at(1.2)))).map(r => r.title)).toEqual(['New Album']);
  expect(spy.notes).toEqual(['1 new release from artists you play']);
  // Complete now: kept for the rest of the week, no second notice.
  expect((await asKim(() => radar.releaseRadar(at(5)))).map(r => r.title)).toEqual(['New Album']);
  expect(spy.notes).toHaveLength(1);
});
