import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AmbientBackdrop, ambientOf } from '../components/media/AmbientBackdrop';
import { MediaCard } from '../components/media/MediaCard';
import { api, type MediaItem } from '../lib/api';
import { ImportExisting } from '../components/media/ImportExisting';
import { OpenMediaFolder } from '../components/media/OpenMediaFolder';
import { EmptyState, PageHeader } from '../components/ui/Page';
import { SvgIcon } from '../components/ui/SvgIcon';
import { ScanButton } from '../components/media/ScanButton';
import { LibraryControls, useLibraryView } from '../components/media/LibraryControls';
import { MediaShelves, useShelves } from '../components/media/MediaShelves';
import { LoadError, SkeletonGrid } from '../components/home/Skeletons';
import { MovieNight } from '../components/discover/MovieNight';

export default function Movies() {
  const navigate = useNavigate();
  const [cached] = useState(() => api.cached.movies());
  const [items, setItems] = useState<MediaItem[]>(cached ?? []);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState<string | null>(null);

  const lib = useLibraryView(items, 'movies');
  const shelves = useShelves(api.movieShelves);
  // Shelves only show on the plain library; any search, filter or sort puts the grid first.
  const plain = !lib.filtered && lib.view.sort === 'title';
  const surprise = () => {
    const pool = lib.shown.filter(i => i.status === 'available');
    const pick = (pool.length ? pool : lib.shown)[Math.floor(Math.random() * (pool.length || lib.shown.length))];
    if (pick) navigate(`/movies/${pick.id}`);
  };

  const load = () => {
    if (!cached) setLoading(true);
    setError(null);
    api.movies()
      .then(setItems)
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="page browse-library">
      <AmbientBackdrop art={ambientOf(shelves[0]?.items[0] ?? lib.shown[0])} />

      <PageHeader
        title="Movies"
        sub={!loading && !error ? `${items.length} in your library` : undefined}
        actions={<>
          <button className="btn btn-primary" type="button" onClick={() => navigate('/search')}><SvgIcon name="plus" size={17} /> Request a title</button>
          <MovieNight kind="movie" />
          <ImportExisting kind="movies" onImported={() => { api.movies().then(setItems).catch(() => undefined); }} />
          <ScanButton type="movie" />
          <OpenMediaFolder kind="movies" />
        </>}
      />

      {loading && <SkeletonGrid />}
      {error && <LoadError what="Movies" message={error} onRetry={load} />}
      {!loading && !error && items.length === 0 && (
        <EmptyState icon="film" title="No movies yet" text="Request a title and it will search, download and appear here by itself. Or connect an existing Movies service." action={<button className="btn btn-primary" type="button" onClick={() => navigate('/search')}>Find a movie</button>} />
      )}

      {!loading && !error && (items.length > 12 || lib.filtered) && (
        <LibraryControls view={lib.view} setView={lib.setView} genres={lib.genres} studios={lib.studios} collections={lib.collections} letters={lib.letters} total={items.length} shown={lib.shown.length} onSurprise={surprise} />
      )}

      {!loading && !error && items.length > 0 && lib.shown.length === 0 && (
        <EmptyState icon="search" title="Nothing matches these filters" action={<button className="btn btn-secondary" type="button" onClick={() => lib.setView(v => ({ ...v, query: '', state: 'all', genre: '', letter: '', studio: '', collection: '' }))}>Clear filters</button>} />
      )}

      {!loading && !error && plain && <MediaShelves shelves={shelves} allTitle="All movies" whyKind="movies" />}

      {!loading && !error && lib.shown.length > 0 && (
        <div className="media-grid browse-grid">
          {lib.shown.map(item => (
            <MediaCard key={item.id} item={item} showStatus progress={item.watchProgress} to={`/movies/${item.id}`} />
          ))}
        </div>
      )}
    </main>
  );
}
