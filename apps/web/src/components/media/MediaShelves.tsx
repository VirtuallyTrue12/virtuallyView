import { useEffect, useState } from 'react';
import { MediaRail } from './MediaRail';
import type { MediaShelf } from '../../lib/api';

/** Loads the personal shelves next to the library list. A failed or slow call just leaves them out. */
export function useShelves(load: () => Promise<{ shelves: MediaShelf[] }>): MediaShelf[] {
  const [shelves, setShelves] = useState<MediaShelf[]>([]);
  useEffect(() => { load().then(r => setShelves(r.shelves ?? [])).catch(() => undefined); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return shelves;
}

/** The shelves as rails, with a heading above the full grid that follows them. */
export function MediaShelves({ shelves, allTitle }: { shelves: MediaShelf[]; allTitle: string }) {
  if (shelves.length === 0) return null;
  return (
    <>
      {shelves.map(s => <MediaRail key={s.id} rail={{ id: s.id, title: s.title, items: s.items, kind: 'shelf' }} />)}
      <h2 className="rail-title shelves-all">{allTitle}</h2>
    </>
  );
}
