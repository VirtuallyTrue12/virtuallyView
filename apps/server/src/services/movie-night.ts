import type { Media } from '@virtuallyview/types';
import { listUsers } from './auth.js';
import { rankGroup, type DiscoverCandidate, type Taster } from './discover-rank.js';
import { tasteContext, videoCandidates, type DiscoverCard, type VideoCandidate } from './discover.js';
import { engagementOf } from './media-shelves.js';
import { ratingAllowed } from './parental.js';
import { getTuning } from './tuning-store.js';
import { runAsActor, type Actor } from './user-context.js';
import { watchSignals } from './watch-signals.js';

// Movie night: titles for several profiles at once. Each profile's taste is read here on the server, as that profile;
// only the ranked titles and the profiles' names go back to the page, never anyone's history.

export const MAX_PICKED = 8;
export interface MovieNight { library: DiscoverCard[]; request: DiscoverCard[]; notice?: string }
export type MovieNightResult = MovieNight | { error: string };

type Lib = Media & { studio?: string; language?: string };

export async function movieNight(kind: 'movie' | 'series', ids: string[]): Promise<MovieNightResult> {
  const shown = new Map(listUsers().filter(u => u.shown).map(u => [u.id, u]));
  const people = [...new Set(ids)].map(id => shown.get(id)).filter((u): u is NonNullable<typeof u> => !!u);
  if (people.length < 2) return { error: 'Pick at least two profiles from this household.' };
  if (people.length > MAX_PICKED) return { error: `Pick at most ${MAX_PICKED} profiles.` };

  const { candidates, notice } = await videoCandidates(kind);
  const actors = people.map((u): Actor => ({ userId: u.id, username: u.username, role: u.role, ...(u.maxRating ? { maxRating: u.maxRating } : {}), ...(u.isKid ? { kid: true } : {}) }));
  const reads = await Promise.all(actors.map(actor => runAsActor(actor, async () => {
    const ctx = await tasteContext(kind, candidates);
    const signals = watchSignals();
    const { isFinished } = engagementOf<Lib>(kind, signals);
    // Not finished by this profile and not thumbed down by it: still fresh for movie night.
    const unavailable = new Set(ctx.library.filter(i => isFinished(i) || signals.thumbsDown.has(i.id)).map(i => i.id));
    return { taster: { name: actor.username, taste: ctx.taste, tuning: getTuning() } satisfies Taster, exclude: ctx.exclude, unavailable, library: ctx.library };
  })));

  // A title must be fine for the youngest picked profile: every profile's age limit has to allow it.
  const allowed = (c: DiscoverCandidate) => actors.every(a => runAsActor(a, () => ratingAllowed(c.certification)));
  const tasters = reads.map(r => r.taster);
  const exclude = new Set(reads.flatMap(r => [...r.exclude]));
  const unavailable = new Set(reads.flatMap(r => [...r.unavailable]));

  const href = kind === 'movie' ? '/movies' : '/series';
  const owned = (reads[0]?.library ?? []).filter(i => i.status === 'available' && !unavailable.has(i.id)).map((i): DiscoverCandidate & { item: Lib } => ({
    key: i.id, title: i.title, ...(i.year ? { year: i.year } : {}), genres: i.genres ?? [], ...(i.language ? { language: i.language } : {}),
    ...(i.studio ? { studio: i.studio } : {}), ...(i.collection ? { collection: i.collection } : {}), ...(i.rating ? { rating: i.rating } : {}),
    ...(i.certification ? { certification: i.certification } : {}), popularity: 0.5, item: i
  }));
  const card = (id: string, c: DiscoverCandidate & { reason: string; poster?: string }, to: string, poster?: string): DiscoverCard => ({
    id, type: kind, title: c.title, ...(c.year ? { year: c.year } : {}), artwork: { ...(poster ? { poster } : {}) }, reason: c.reason, href: to
  });
  return {
    library: rankGroup(owned, tasters, { allowed }).map(c => card(c.key, c, `${href}/${c.key}`, c.item.artwork?.poster)),
    request: rankGroup<VideoCandidate>(candidates, tasters, { exclude, allowed }).map(c => card(c.key, c, `/discover/${c.key.replace(':', '/')}`, c.poster)),
    ...(notice ? { notice } : {})
  };
}
