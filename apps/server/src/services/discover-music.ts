import { artProxyUrl } from '@virtuallyview/integrations';
import { outboundFetch } from './outbound.js';
import { normalizeArtist } from './music-videos.js';
import type { ArtistCandidate } from './discover-rank.js';

// Artist candidates for Discover from Deezer (keyless): related artists of what a profile plays, and the chart.

const UA = { 'User-Agent': 'virtuallyView/1.0 (self-hosted media manager)' };
const TTL = 6 * 3_600_000;
const memo = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, fill: () => Promise<T>, ttl = TTL): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await fill();
  memo.set(key, { at: Date.now(), value });
  return value;
}

async function json<T>(url: string, timeoutMs = 10_000): Promise<T> {
  const res = await outboundFetch(url, { headers: UA, timeoutMs });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return await res.json() as T;
}

export interface DiscoverArtist extends ArtistCandidate { poster?: string }

interface DeezerArtist { id: number; name: string; picture_xl?: string; picture_big?: string; nb_fan?: number }

/** Deezer's grey "no picture" placeholder is not artwork. */
const picture = (a: DeezerArtist): string | undefined => {
  const url = a.picture_xl ?? a.picture_big;
  return url && !/d41d8cd98f00b204e9800998ecf8427e/.test(url) ? artProxyUrl(url) : undefined;
};

export const toArtist = (a: DeezerArtist): DiscoverArtist => ({
  key: `artist:${a.id}`, alt: [`name:${normalizeArtist(a.name)}`], name: a.name, ...(picture(a) ? { poster: picture(a)! } : {})
});

/** The Deezer id for an artist name (the exact name when there is one, else the first match). */
export function deezerId(name: string): Promise<number | null> {
  return cached(`id:${normalizeArtist(name)}`, async () => {
    const found = await json<{ data?: DeezerArtist[] }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=5`);
    const hit = found.data?.find(a => normalizeArtist(a.name) === normalizeArtist(name)) ?? found.data?.[0];
    return hit?.id ?? null;
  }, 7 * 24 * 3_600_000);
}

/** Artists Deezer relates to this one, closest first. Empty when Deezer has none or is down. */
export async function relatedArtists(id: number): Promise<DiscoverArtist[]> {
  try {
    return await cached(`related:${id}`, async () =>
      (await json<{ data?: DeezerArtist[] }>(`https://api.deezer.com/artist/${id}/related?limit=20`)).data?.map(toArtist) ?? []);
  } catch { return []; }
}

export async function chartArtists(): Promise<DiscoverArtist[]> {
  return cached('chart', async () => (await json<{ data?: DeezerArtist[] }>('https://api.deezer.com/chart/0/artists?limit=40')).data?.map(toArtist) ?? []);
}

export interface PreviewTrack { title: string; album?: string; cover?: string; preview: string }

/** Up to five songs with a 30-second preview: Deezer's top tracks, or Apple's search when Deezer sends none. */
export async function topTracks(id: number, name: string): Promise<PreviewTrack[]> {
  try {
    const top = await json<{ data?: Array<{ title: string; preview?: string; album?: { title?: string; cover_medium?: string } }> }>(`https://api.deezer.com/artist/${id}/top?limit=5`);
    const tracks = (top.data ?? []).filter(t => t.preview).map(t => ({
      title: t.title, preview: t.preview!, ...(t.album?.title ? { album: t.album.title } : {}), ...(t.album?.cover_medium ? { cover: artProxyUrl(t.album.cover_medium) } : {})
    }));
    if (tracks.length) return tracks;
  } catch { /* try the next source */ }
  try {
    const found = await json<{ results?: Array<{ artistName?: string; trackName?: string; previewUrl?: string; collectionName?: string; artworkUrl100?: string }> }>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=song&attribute=artistTerm&limit=15`);
    const seen = new Set<string>();
    return (found.results ?? []).filter(t => t.previewUrl && t.trackName && normalizeArtist(t.artistName ?? '') === normalizeArtist(name) && !seen.has(t.trackName.toLowerCase()) && seen.add(t.trackName.toLowerCase()))
      .slice(0, 5).map(t => ({ title: t.trackName!, preview: t.previewUrl!, ...(t.collectionName ? { album: t.collectionName } : {}), ...(t.artworkUrl100 ? { cover: artProxyUrl(t.artworkUrl100) } : {}) }));
  } catch { return []; }
}

export interface ArtistDetails { id: number; name: string; poster?: string; fans?: number; albums: Array<{ title: string; year?: number; date?: string; cover?: string }> }

export async function artistDetails(id: number): Promise<ArtistDetails | null> {
  let artist: DeezerArtist;
  try { artist = await json<DeezerArtist>(`https://api.deezer.com/artist/${id}`); } catch { return null; }
  if (!artist.name) return null;
  const albums = [...await artistReleases(id, artist.name)].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  return {
    id, name: artist.name, ...(picture(artist) ? { poster: picture(artist)! } : {}), ...(artist.nb_fan ? { fans: artist.nb_fan } : {}),
    albums: albums.map(a => ({ title: a.title, date: a.date, ...(Number(a.date.slice(0, 4)) ? { year: Number(a.date.slice(0, 4)) } : {}), ...(a.cover ? { cover: a.cover } : {}) }))
  };
}

export interface RawRelease { title: string; date: string; cover?: string; type?: string }

/** An artist's albums and singles from Deezer, or from Apple's search when Deezer sends none. Empty when both are down. */
export async function artistReleases(id: number, name: string): Promise<RawRelease[]> {
  return cached(`releases:${id}`, async () => {
    try {
      const albums = await json<{ data?: Array<{ title: string; release_date?: string; record_type?: string; cover_medium?: string }> }>(`https://api.deezer.com/artist/${id}/albums?limit=50`);
      const out = (albums.data ?? []).filter(a => a.title && a.release_date).map(a => ({
        title: a.title, date: a.release_date!.slice(0, 10), ...(a.record_type ? { type: a.record_type } : {}), ...(a.cover_medium ? { cover: artProxyUrl(a.cover_medium) } : {})
      }));
      if (out.length) return out;
    } catch { /* try the next source */ }
    try {
      const found = await json<{ results?: Array<{ artistName?: string; collectionName?: string; releaseDate?: string; artworkUrl100?: string }> }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=album&attribute=artistTerm&limit=50`);
      return (found.results ?? []).filter(a => a.collectionName && a.releaseDate && normalizeArtist(a.artistName ?? '') === normalizeArtist(name))
        .map(a => ({ title: a.collectionName!, date: a.releaseDate!.slice(0, 10), ...(a.artworkUrl100 ? { cover: artProxyUrl(a.artworkUrl100) } : {}) }));
    } catch { return []; }
  });
}
