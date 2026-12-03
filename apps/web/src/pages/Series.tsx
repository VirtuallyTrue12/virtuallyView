import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AmbientBackdrop, ambientOf } from '../components/media/AmbientBackdrop';
import { MediaCard } from '../components/media/MediaCard';
import { api, type SeriesItem } from '../lib/api';
import { ImportExisting } from '../components/media/ImportExisting';
import { EmptyState, PageHeader } from '../components/ui/Page';
import { SvgIcon } from '../components/ui/SvgIcon';
import { ScanButton } from '../components/media/ScanButton';
import { OpenMediaFolder } from '../components/media/OpenMediaFolder';
import { LibraryControls, useLibraryView } from '../components/media/LibraryControls';
import { MediaShelves, useShelves } from '../components/media/MediaShelves';
import { LoadError, SkeletonGrid } from '../components/home/Skeletons';

export default function Series() {
  const navigate = useNavigate();
  const [cached] = useState(() => api.cached.series());
  const [items, setItems] = useState<SeriesItem[]>(cached ?? []);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState<string | null>(null);

  const lib = useLibraryView(items, 'series');
  const shelves = useShelves(api.seriesShelves);
  // Shelves only show on the plain library; any search, filter or sort puts the grid first.
  const plain = !lib.filtered && lib.view.sort === 'title';
  const surprise = () => {
    const pool = lib.shown.filter(i => i.status === 'available');
    const pick = (pool.length ? pool : lib.shown)[Math.floor(Math.random() * (pool.length || lib.shown.length))];
    if (pick) navigate(`/series/${pick.id}`);
  };

  const load = () => {
    if (!cached) setLoading(true);
    setError(null);
    api.series()
      .then(setItems)
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="page browse-library">
      <AmbientBackdrop art={ambientOf(shelves[0]?.items[0] ?? lib.shown[0])} />

      <PageHeader
        title="TV shows"
        sub={!loading && !error ? `${items.length} in your library` : undefined}
        actions={<>
          <button className="btn btn-primary" type="button" onClick={() => navigate('/search')}><SvgIcon name="plus" size={17} /> Request a title</button>
          <ImportExisting kind="series" onImported={() => { api.series().then(setItems).catch(() => undefined); }} />
          <ScanButton type="series" />
          <OpenMediaFolder kind="tv" />
        </>}
      />

      {loading && <SkeletonGrid />}
      {error && <LoadError what="TV shows" message={error} onRetry={load} />}
      {!loading && !error && items.length === 0 && (
        <EmptyState icon="tv" title="No TV shows yet" text="Request a show and every episode is searched, downloaded and filed for you. Or connect an existing TV service." action={<button className="btn btn-primary" type="button" onClick={() => navigate('/search')}>Find a show</button>} />
      )}

      {!loading && !error && (items.length > 12 || lib.filtered) && (
        <LibraryControls view={lib.view} setView={lib.setView} genres={lib.genres} studios={lib.studios} studioLabel="Network" letters={lib.letters} total={items.length} shown={lib.shown.length} onSurprise={surprise} />
      )}

      {!loading && !error && items.length > 0 && lib.shown.length === 0 && (
        <EmptyState icon="search" title="Nothing matches these filters" action={<button className="btn btn-secondary" type="button" onClick={() => lib.setView(v => ({ ...v, query: '', state: 'all', genre: '', letter: '', studio: '', collection: '' }))}>Clear filters</button>} />
      )}

      {!loading && !error && plain && <MediaShelves shelves={shelves} allTitle="All TV shows" whyKind="series" />}

      {!loading && !error && lib.shown.length > 0 && (
        <div className="media-grid browse-grid">
          {lib.shown.map(item => (
            <MediaCard key={item.id} item={item} showStatus progress={item.watchProgress} to={`/series/${item.id}`} />
          ))}
        </div>
      )}
    </main>
  );
}
