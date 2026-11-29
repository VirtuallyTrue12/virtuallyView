process.env.VV_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'vv-doctor-'));
const mocks = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, retry: vi.fn(async () => ({ success: true, message: 'ok' })), notify: vi.fn() }));
vi.mock('../../apps/server/src/services/real-downloads.js', async orig => ({ ...(await orig<object>()), getDownloadsDetailed: async () => ({ rows: mocks.rows, answered: new Set(['radarr']) }) }));
vi.mock('../../apps/server/src/services/retry.js', () => ({ retryDownload: mocks.retry }));
vi.mock('../../apps/server/src/services/notifications.js', () => ({ notify: mocks.notify }));
vi.mock('../../apps/server/src/services/registry.js', () => ({ getAdapter: () => ({ connectionStatus: async () => ({ status: 'connected' }) }) }));
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { classify, GRACE_MINUTES } from '../../apps/server/src/services/download-doctor.js';
import { normalizeStatus } from '../../apps/server/src/services/real-downloads.js';

const row = (status: string, message?: string, progress = 0) => ({ status, message, progress });

describe('download doctor: what counts as stuck', () => {
  it('a release nobody shares is stalled, whichever service words it', () => {
    expect(normalizeStatus('radarr', 'warning', 0, 'The download is stalled with no connections')).toBe('stalled');
    expect(classify(row('stalled', 'The download is stalled with no connections'))).toEqual({ kind: 'stalled', needsYou: null });
  });

  it('a download stuck fetching metadata is treated as a dead release, but only while it has no data', () => {
    expect(classify(row('queued', 'qBittorrent is downloading metadata'))?.kind).toBe('metadata');
    expect(classify(row('downloading', 'qBittorrent is downloading metadata', 40))).toBeNull();
  });

  it('a finished download that cannot be matched is replaced', () => {
    expect(classify(row('failed', "Couldn't find similar album for [/downloads/pckt-vinyl-pink-floyd-animals]", 100))).toEqual({ kind: 'import', needsYou: null });
    expect(classify(row('failed', 'No files found are eligible for import'))?.kind).toBe('import');
  });

  it('never replaces what another release cannot fix: disk, permissions, folders', () => {
    for (const message of ['Not enough free disk space', 'Permission denied writing to /media/tv', 'Destination path does not exist', 'Read-only file system']) {
      const c = classify(row('failed', message, 100));
      expect(c?.kind).toBe('other');
      expect(c?.needsYou).toMatch(/server/);
    }
  });

  it('leaves healthy downloads alone and waits longer for slow starts than for failed imports', () => {
    expect(classify(row('downloading', undefined, 50))).toBeNull();
    expect(classify(row('completed', undefined, 100))).toBeNull();
    expect(classify(row('paused'))).toBeNull();
    // The client's own error state (disk full, unwritable folder) is never blamed on the release.
    expect(classify(row('failed', undefined, 40))).toMatchObject({ kind: 'other' });
    expect(classify(row('failed', undefined, 40))!.needsYou).toMatch(/full disk/);
    expect(GRACE_MINUTES.import).toBeLessThan(GRACE_MINUTES.stalled);
    expect(GRACE_MINUTES.stalled).toBeLessThan(GRACE_MINUTES.metadata);
  });
});

describe('download doctor: the same release coming back', () => {
  // As the queue gives them: the shown title is cleaned, the raw release name is kept beside it.
  const stalled = (id: string, rawTitle: string, title = 'Juice WRLD Party Never Ends') => ({ id, title, rawTitle, mediaId: 'album-7', status: 'stalled', message: '', progress: 0 });
  it('replaces a release once, then gives up at once when it returns, telling an admin once', async () => {
    const { runDoctor } = await import('../../apps/server/src/services/download-doctor.js');
    const { run } = await import('../../apps/server/src/db/app-db.js');
    mocks.rows = [stalled('queue-radarr-1', 'Juice WRLD - Party Never Ends')];
    expect((await runDoctor({ force: true })).fixed).toHaveLength(1);
    mocks.rows = [stalled('queue-radarr-2', 'Juice WRLD - Party Never Ends')];
    const again = await runDoctor({ force: true });
    expect(again.fixed).toHaveLength(0);
    expect(again.gaveUp).toHaveLength(1);
    expect(mocks.retry).toHaveBeenCalledTimes(1);
    const before = mocks.notify.mock.calls.length;
    await runDoctor({ force: true });
    expect(mocks.notify.mock.calls.length).toBe(before);
    expect(mocks.notify.mock.calls.at(-1)![0].title).toMatch(/keeps coming back/);
    // A different release of the same title (same cleaned name) is still replaced.
    mocks.rows = [stalled('queue-radarr-3', 'Juice.WRLD.Party.Never.Ends.2020.FLAC')];
    expect((await runDoctor({ force: true })).fixed).toHaveLength(1);
    run('DELETE FROM download_doctor');
  });
  it('waits 30 minutes for metadata', () => expect(GRACE_MINUTES.metadata).toBe(30));
});
