import type { LidarrAdapter } from '@virtuallyview/integrations';
import { all, get, run } from '../db/app-db.js';
import { getAdapter } from './registry.js';
import { currentActor, currentUserId, runAsActor } from './user-context.js';
import { listUsers } from './auth.js';
import { notify } from './notifications.js';
import { normalizeArtist } from './music-videos.js';
import { hashSeed, isoWeekKey } from './music-mixes.js';
import { artistInputs } from './discover.js';
import { artistReleases } from './discover-music.js';

// Release radar: albums and singles from the last 4 weeks (and the next 2) by artists a profile plays and by artists
// related to them. Built once a week per profile, at a time that stays the same through the week, and kept in the database.

const DAY = 86_400_000;
const PAST_DAYS = 28;
const FUTURE_DAYS = 14;
const MAX_ITEMS = 30;
const RELATED_ARTISTS = 16;
const RELATED_DEPTH = 10;
/** Plays in the last 180 days after which an artist counts as "played a lot" (for the weekly notification). */
const LOVED_PLAYS = 5;

export interface Release {
  title: string;
  artist: string;
  /** YYYY-MM-DD */
  date: string;
  cover?: string;
  /** "New from X" (a library artist this profile plays) or "Like X" (a related artist). */
  reason: string;
  href: string;
  own: boolean;
  /** An artist this profile plays a lot. */
  loved?: boolean;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** First and last day of the radar: 4 weeks back to 2 weeks ahead. */
export const radarWindow = (now: number): [string, string] => [day(now - PAST_DAYS * DAY), day(now + FUTURE_DAYS * DAY)];

/** The week the radar was last due for this profile: it refreshes at the same hour of the week, every week. */
export function dueWeek(userId: string, now: Date): string {
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  const slot = monday + (hashSeed(`radar|${userId}`) % (7 * 24)) * 3_600_000;
  return isoWeekKey(now.getTime() >= slot ? now : new Date(now.getTime() - 7 * DAY));
}

const sameAlbum = (r: Release) => `${normalizeArtist(r.artist)}|${r.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')}`;

/** Library artists first, then related ones, newest first in each; the same album from both sources shows once (the library's). */
export function orderRadar(own: Release[], related: Release[], now: number): Release[] {
  const [from, to] = radarWindow(now);
  const seen = new Set<string>();
  const byNewest = (list: Release[]) => list.filter(r => r.date >= from && r.date <= to).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  return [...byNewest(own), ...byNewest(related)].filter(r => !seen.has(sameAlbum(r)) && seen.add(sameAlbum(r))).slice(0, MAX_ITEMS);
}

/** null: the source could not be read, so the radar is rebuilt within the hour instead of kept for the week. */
async function libraryReleases(now: number): Promise<Release[] | null> {
  const since = new Date(now - 180 * DAY).toISOString();
  const plays = new Map<string, number>();
  for (const p of all<{ artist: string }>(`SELECT artist FROM music_plays WHERE user_id = ? AND played_at >= ? AND artist <> ''`, currentUserId(), since)) {
    const k = normalizeArtist(p.artist);
    plays.set(k, (plays.get(k) ?? 0) + 1);
  }
  if (!plays.size) return [];
  const [from, to] = radarWindow(now);
  try {
    return (await getAdapter<LidarrAdapter>('lidarr').calendar(from, to)).filter(a => plays.has(normalizeArtist(a.artist))).map(a => ({
      title: a.title, artist: a.artist, date: a.releaseDate, ...(a.cover ? { cover: a.cover } : {}), reason: `New from ${a.artist}`, href: `/albums/${a.id}`,
      own: true, loved: (plays.get(normalizeArtist(a.artist)) ?? 0) >= LOVED_PLAYS
    }));
  } catch { return null; }
}

async function relatedReleases(now: number): Promise<Release[] | null> {
  const inputs = await artistInputs().catch(() => null);
  if (!inputs) return null;
  const { top, exclude } = inputs;
  const picked = new Map<string, { id: number; name: string; like: string }>();
  // One related artist from each favourite in turn (closest first), until there are enough.
  const favourites = [...top].sort((a, b) => b.weight - a.weight);
  for (let i = 0; i < RELATED_DEPTH && picked.size < RELATED_ARTISTS; i++) {
    for (const t of favourites) {
      const r = t.related.filter(r => ![r.key, ...(r.alt ?? [])].some(k => exclude.has(k)))[i];
      if (r && picked.size < RELATED_ARTISTS && !picked.has(r.key)) picked.set(r.key, { id: Number(r.key.slice('artist:'.length)), name: r.name, like: t.name });
    }
  }
  const [from, to] = radarWindow(now);
  const raw = await Promise.all([...picked.values()].map(async a => ({ a, releases: await artistReleases(a.id, a.name) })));
  // Every artist has some releases: none at all from every one of them means both music sources were down.
  if (raw.length && raw.every(x => !x.releases.length)) return null;
  return raw.flatMap(({ a, releases }) => releases.filter(r => r.date >= from && r.date <= to).map((r): Release => ({
    title: r.title, artist: a.name, date: r.date, ...(r.cover ? { cover: r.cover } : {}), reason: `Like ${a.like}`,
    href: `/discover/artist/${a.id}?release=${encodeURIComponent(r.title)}`, own: false
  })));
}

interface Stored { user_id: string; week: string; items: string }

const inFlight = new Map<string, Promise<Release[]>>();

/** This profile's radar: the stored one while it is the current week's, else a fresh one (stored, and announced once). */
export function releaseRadar(now = new Date()): Promise<Release[]> {
  if (currentActor().kid) return Promise.resolve([]);
  const userId = currentUserId();
  const week = dueWeek(userId, now);
  const stored = get<Stored>('SELECT * FROM release_radar WHERE user_id = ?', userId);
  // A radar built while a source was down is kept only for the hour, then built again.
  const retry = `${week}~retry~${Math.floor(now.getTime() / 3_600_000)}`;
  if (stored?.week === week || stored?.week === retry) return Promise.resolve(JSON.parse(stored.items) as Release[]);
  const running = inFlight.get(userId);
  if (running) return running;
  const build = (async () => {
    const [own, related] = await Promise.all([libraryReleases(now.getTime()), relatedReleases(now.getTime())]);
    const items = orderRadar(own ?? [], related ?? [], now.getTime());
    const complete = own !== null && related !== null;
    run('INSERT INTO release_radar (user_id, week, items) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET week = excluded.week, items = excluded.items', userId, complete ? week : retry, JSON.stringify(items));
    const loved = items.filter(r => r.loved);
    // Once a week: not again when a retry of this week's radar finds what an earlier build already announced.
    const announced = stored?.week.startsWith(week) && (JSON.parse(stored.items) as Release[]).some(r => r.loved);
    if (loved.length && !announced) {
      notify({
        type: 'library.release-radar', userId, link: '/music', title: `${loved.length} new ${loved.length === 1 ? 'release' : 'releases'} from artists you play`,
        body: loved.slice(0, 3).map(r => `${r.artist}: ${r.title}`).join('\n')
      });
    }
    return items;
  })().finally(() => inFlight.delete(userId));
  inFlight.set(userId, build);
  return build;
}

/** The radar as cards for a Discover row or a Music shelf. */
export async function radarCards(now = new Date()) {
  const today = day(now.getTime());
  return (await releaseRadar(now)).map(r => {
    const when = new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const dated = r.date > today ? `Out on ${when}` : when;
    return {
      id: `radar:${normalizeArtist(r.artist)}:${r.title}`, type: 'artist' as const, title: r.title, artwork: { ...(r.cover ? { poster: r.cover } : {}) }, href: r.href,
      reason: r.own ? `New from ${r.artist}\n${dated}` : `${r.artist} · ${dated}\n${r.reason}`
    };
  });
}

/** Once an hour: builds the radar of every grown-up profile whose weekly time has come (a fresh one sends the weekly notice). */
export function startReleaseRadar(): void {
  const tick = async () => {
    for (const u of listUsers().filter(u => !u.isKid)) {
      await runAsActor({ userId: u.id, username: u.username, role: u.role }, () => releaseRadar()).catch(() => undefined);
    }
  };
  setTimeout(() => void tick(), 3 * 60_000).unref();
  setInterval(() => void tick(), 3_600_000).unref();
}
