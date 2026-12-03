import { allWatchProgress } from './progress.js';
import { flagSignalRows } from './user-flags.js';
import type { MediaSignals } from './media-shelves.js';

/** What the current viewer watched, finished and thumbed, in the shape the shelves and Discover rank from. */
export function watchSignals(): MediaSignals {
  const progress = new Map<string, { percent: number; at: string }>();
  // Newest first, so the first row seen for a show (through its episodes) is the latest one.
  for (const r of allWatchProgress()) {
    const id = r.mediaType === 'movie' ? r.mediaId : r.mediaType === 'episode' ? r.context : null;
    if (id && !progress.has(id)) progress.set(id, { percent: r.percent, at: r.updatedAt });
  }
  const flags = flagSignalRows();
  return {
    progress,
    finished: new Map(flags.filter(r => r.watched).map(r => [r.mediaId, r.updatedAt])),
    thumbsUp: new Set(flags.filter(r => r.thumb === 1).map(r => r.mediaId)),
    thumbsDown: new Set(flags.filter(r => r.thumb === -1).map(r => r.mediaId))
  };
}
