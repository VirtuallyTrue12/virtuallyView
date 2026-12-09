import { useEffect, useState } from 'react';
import { api, type DownloadItem } from './api';

/** What a title's downloads look like right now, merged when a show downloads several episodes. */
export interface TitleDownload {
  state: 'downloading' | 'importing' | 'queued' | 'paused' | 'stalled' | 'failed';
  progress: number;
  count: number;
  eta?: string;
  speed?: string;
  message?: string;
  /** What is downloading (the release name), for lists that show several at once. */
  title?: string;
}

const ACTIVE_MS = 4000;
const IDLE_MS = 20000;
const RANK: Record<TitleDownload['state'], number> = { downloading: 6, importing: 5, queued: 4, stalled: 3, paused: 2, failed: 1 };

let snapshot = new Map<string, TitleDownload>();
const listeners = new Set<(next: Map<string, TitleDownload>) => void>();
let timer: number | null = null;
// One poll chain only. A subscribe, refresh or tab switch arriving while a fetch was in flight saw no
// timer and started a second chain; each kept rescheduling itself forever, so every card mounted during
// a fetch added another parallel /api/downloads loop for the rest of the session.
let inFlight = false;

function toState(status: string): TitleDownload['state'] | null {
  if (status === 'downloading' || status === 'importing' || status === 'queued' || status === 'paused' || status === 'stalled' || status === 'failed') return status;
  return null;
}

export function summarise(rows: DownloadItem[]): Map<string, TitleDownload> {
  const grouped = new Map<string, DownloadItem[]>();
  for (const row of rows) {
    if (!row.mediaId || !toState(row.status)) continue;
    grouped.set(row.mediaId, [...(grouped.get(row.mediaId) ?? []), row]);
  }
  const out = new Map<string, TitleDownload>();
  for (const [id, list] of grouped) {
    const lead = [...list].sort((a, b) => RANK[toState(b.status)!] - RANK[toState(a.status)!])[0]!;
    const state = toState(lead.status)!;
    const counted = list.filter(r => r.status !== 'failed');
    const progress = counted.length ? counted.reduce((sum, r) => sum + (r.progress || 0), 0) / counted.length : lead.progress || 0;
    out.set(id, {
      state, progress: Math.max(0, Math.min(100, progress)), count: list.length,
      ...(lead.eta ? { eta: lead.eta } : {}), ...(lead.speed ? { speed: lead.speed } : {}), ...(lead.message ? { message: lead.message } : {}),
      ...(lead.title ? { title: lead.title } : {})
    });
  }
  return out;
}

function schedule(ms: number) {
  if (timer !== null) window.clearTimeout(timer);
  timer = listeners.size ? window.setTimeout(poll, ms) : null;
}

async function poll() {
  if (inFlight) return;
  if (timer !== null) { window.clearTimeout(timer); timer = null; }
  if (!listeners.size) return;
  if (typeof document !== 'undefined' && document.hidden) { schedule(IDLE_MS); return; }
  let next = snapshot;
  inFlight = true;
  try { next = summarise(await api.downloads()); } catch { /* services offline: keep the last picture */ } finally { inFlight = false; }
  snapshot = next;
  for (const listener of listeners) listener(next);
  const busy = [...next.values()].some(d => d.state === 'downloading' || d.state === 'importing' || d.state === 'queued');
  schedule(busy ? ACTIVE_MS : IDLE_MS);
}

function subscribe(listener: (next: Map<string, TitleDownload>) => void) {
  listeners.add(listener);
  if (timer === null && !inFlight) void poll();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer !== null) { window.clearTimeout(timer); timer = null; }
  };
}

if (typeof window !== 'undefined') {
  // The top-bar refresh button asks for a fresh look right now.
  window.addEventListener('vv-refresh', () => { if (listeners.size) void poll(); });
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (!document.hidden && listeners.size) void poll(); });
}

/** Live download state for one title (movie, show or artist id), shared by every card on the page. */
export function useTitleDownload(mediaId: string | undefined): TitleDownload | undefined {
  const [value, setValue] = useState<TitleDownload | undefined>(() => (mediaId ? snapshot.get(mediaId) : undefined));
  useEffect(() => {
    if (!mediaId) return;
    setValue(snapshot.get(mediaId));
    return subscribe(next => setValue(next.get(mediaId)));
  }, [mediaId]);
  return value;
}

/** Every title currently downloading, importing or queued, shared with the same poll as useTitleDownload. */
export function useAllDownloads(enabled = true): Map<string, TitleDownload> {
  const [value, setValue] = useState(snapshot);
  useEffect(() => (enabled ? subscribe(setValue) : undefined), [enabled]);
  return value;
}

/** "00:12:30" or an ISO time into "12 min left". */
export function timeLeft(eta: string | undefined): string {
  if (!eta) return '';
  let seconds = NaN;
  const clock = /^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})$/.exec(eta);
  if (clock) seconds = Number(clock[1] ?? 0) * 86400 + Number(clock[2]) * 3600 + Number(clock[3]) * 60 + Number(clock[4]);
  else if (!Number.isNaN(Date.parse(eta))) seconds = (Date.parse(eta) - Date.now()) / 1000;
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 90) return 'less than 2 min left';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min left`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `${h} h ${m ? `${m} min ` : ''}left`;
}

/**
 * A movie already has its file; nothing about it is still "waiting to download". But its queue can
 * still hold a leftover row forever - a duplicate grab nobody cleared, or a stale search for a better
 * release that found no peers and gave up without ever leaving the queue - and that row's "queued"
 * state looked identical to a first-time download that genuinely has not started yet. Confirmed live:
 * a movie playing fine still showed "Waiting to download" because of exactly such a row. A row that is
 * actually transferring (downloading/importing) is still worth showing even then, since a real quality
 * upgrade in progress is useful to know about - only the inert "queued" state is suppressed.
 */
export function showsAsPending(download: TitleDownload, alreadyAvailable: boolean): boolean {
  return !alreadyAvailable || download.state !== 'queued';
}

export function downloadLabel(d: TitleDownload): string {
  const pct = `${Math.round(d.progress)}%`;
  const many = d.count > 1 ? ` (${d.count} files)` : '';
  switch (d.state) {
    case 'downloading': return `Downloading ${pct}${many}`;
    case 'importing': return 'Adding to library';
    case 'queued': return `Waiting to download${many}`;
    case 'paused': return `Paused at ${pct}`;
    case 'stalled': return `Stalled at ${pct}`;
    case 'failed': return 'Download failed';
  }
}
