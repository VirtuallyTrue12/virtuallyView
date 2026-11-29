const gate = vi.hoisted(() => ({ release: () => undefined as void, listed: vi.fn() }));
vi.mock('../../apps/server/src/services/registry.js', () => ({
  loadServiceConfig: () => ({}),
  getAdapter: () => ({ listIndexers: async () => { gate.listed(); await new Promise<void>(r => { gate.release = r; }); return []; }, testIndexer: async () => ({ success: false, message: '' }) })
}));
import { describe, expect, it, vi } from 'vitest';
import { restartOrder, wakeInBackground, wakeRestingSources } from '../../apps/server/src/services/auto-repair.js';

describe('fix everything', () => {
  it('restarts the VPN before the download client that shares its network, and adds the client', () => {
    expect(restartOrder(['qbittorrent', 'radarr', 'gluetun'], [])).toEqual(['gluetun', 'radarr', 'qbittorrent']);
    expect(restartOrder(['gluetun'], ['gluetun', 'qbittorrent'])).toEqual(['gluetun', 'qbittorrent']);
    expect(restartOrder(['gluetun'], ['gluetun', 'vpngate-config', 'qbittorrent'])).toEqual(['vpngate-config', 'gluetun', 'qbittorrent']);
  });
  it('leaves unrelated services alone', () => {
    expect(restartOrder(['prowlarr'])).toEqual(['prowlarr']);
    expect(restartOrder([])).toEqual([]);
  });
});

describe('waking resting search sources', () => {
  const src = (id: number, resting: boolean) => ({ id, name: `s${id}`, enabled: true, failingUntil: resting ? 'later' : undefined });
  const make = (list: ReturnType<typeof src>[], passes: (id: number) => boolean) => ({
    listIndexers: async () => list as never,
    testIndexer: vi.fn(async (id: number) => ({ success: passes(id), message: '' }))
  });
  it('three failing probes test nothing else', async () => {
    const p = make([1, 2, 3, 4, 5].map(id => src(id, true)), () => false);
    expect(await wakeRestingSources(p)).toBe(0);
    expect(p.testIndexer).toHaveBeenCalledTimes(3);
  });
  it('a dead site first does not stop the rest waking', async () => {
    const p = make([1, 2, 3, 4, 5].map(id => src(id, true)), id => id !== 1);
    expect(await wakeRestingSources(p)).toBe(4);
    expect(p.testIndexer).toHaveBeenCalledTimes(5);
  });
  it('a passing probe tests the rest one by one', async () => {
    const p = make([src(1, true), src(2, true), src(3, true)], id => id !== 3);
    expect(await wakeRestingSources(p)).toBe(2);
    expect(p.testIndexer).toHaveBeenCalledTimes(3);
  });
  it('does nothing below a third resting', async () => {
    const p = make([src(1, true), src(2, false), src(3, false), src(4, false)], () => true);
    expect(await wakeRestingSources(p)).toBe(0);
    expect(p.testIndexer).not.toHaveBeenCalled();
  });
});

describe('the background wake-up', () => {
  it('never runs twice at once, nor again within 30 minutes', async () => {
    expect(wakeInBackground()).toBe(true);
    expect(wakeInBackground()).toBe(false);
    gate.release();
    await new Promise(r => setTimeout(r, 5));
    expect(wakeInBackground()).toBe(false);
    expect(gate.listed).toHaveBeenCalledTimes(1);
  });
});
