import { DownloadPanel } from '../components/media/DownloadPanel';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { MediaCard } from '../components/media/MediaCard';
import PlyrPlayer from '../components/media/PlyrPlayer';
import { SourceCheck } from '../components/media/SourceCheck';
import { BackButton } from '../components/layout/BackButton';
import { api, type MediaDescription, type MediaItem, type MediaPlaybackInfo } from '../lib/api';
import { useRequester } from '../lib/useRequester';
import { FavoriteButton, WatchedButton } from '../components/media/UserFlagButtons';
import { MediaInfoPanel } from '../components/media/MediaInfoPanel';
import { QualitySelect } from '../components/requests/QualitySelect';
import { Dialog } from '../components/ui/Dialog';
import { MenuDivider, MenuItem, MoreMenu } from '../components/ui/MoreMenu';
import { CastRow } from '../components/media/CastRow';
import { TitleQuality } from '../components/media/TitleQuality';
import { SvgIcon } from '../components/ui/SvgIcon';
import DownloadButton from '../components/offline/DownloadButton';
import { ScoreChips, ThumbRating } from '../components/media/RatingControls';
import { HeroBackdrop } from '../components/media/HeroBackdrop';
import { collectionParts } from '../lib/details';
import { RelatedVideos } from '../components/videos/RelatedVideos';
import { useTitleDownload } from '../lib/useDownloadProgress';

const fmtClock = (sec: number) => {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

export default function MovieDetails() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [movie, setMovie] = useState<MediaItem | null>(() => (id && api.cached.movie(id)) || null);
  const [library, setLibrary] = useState<MediaItem[]>(() => api.cached.movies() ?? []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const requester = useRequester(outcome => {
    setNotice({ tone: outcome.kind === 'ok' ? 'ok' : 'err', text: outcome.message });
    setQuality('');
  });
  const requestBusy = requester.busy;
  const [description, setDescription] = useState<MediaDescription | null>(null);
  // When the request lookup finds several titles, the server returns them with
  // a 409 so the user picks the exact release instead of guessing.
  const [watchProgress, setWatchProgress] = useState<{ positionSeconds: number; durationSeconds: number; percent: number } | null>(null);
  const [quality, setQuality] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [dialog, setDialog] = useState<null | 'checks' | 'remove'>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [castLoading, setCastLoading] = useState(false);
  // Already on its way (Radarr found it before anyone asked here): the download panel says so, Request would only confuse.
  const download = useTitleDownload(/^radarr-/.test(id ?? '') ? id : undefined);
  const arriving = !!download && download.state !== 'failed';

  // Asked once: the file-details panel shows it, and the preview only plays a file this browser can play as it is.
  const [info, setInfo] = useState<MediaPlaybackInfo | null>(null);
  const loadInfo = useCallback(() => (info ? Promise.resolve(info) : Promise.reject(new Error('not loaded'))), [info]);

  // On a TV the remote needs somewhere to start: the primary action (an open "More" menu would otherwise swallow the first key).
  const loaded = !!movie;
  useEffect(() => {
    if (!loaded || !document.documentElement.classList.contains('tv')) return;
    document.querySelector<HTMLElement>('.detail-hero .hero-actions .btn-primary:not([disabled])')?.focus({ preventScroll: true });
  }, [loaded]);

  useEffect(() => { api.authStatus().then(st => setIsAdmin(st.user?.role === 'admin')).catch(() => {}); }, []);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setError(null);
    setDescription(null);
    // Nothing from the previous movie may carry over (a "More like this" click keeps this page mounted).
    setWatchProgress(null);
    setInfo(null);
    api.movie(id)
      .then(m => {
        if (cancelled) return;
        setMovie(m);
        if (m.status === 'available') api.mediaInfo(id).then(i => { if (!cancelled) setInfo(i); }).catch(() => {});
        // The server answers from Radarr's own credits first, then the TMDB page, and remembers the answer.
        setCastLoading(true);
        api.movieCast(id)
          .then(cast => {
            if (cancelled) return;
            setMovie(prev => prev ? { ...prev, cast } : prev);
          })
          .catch(() => {})
          .finally(() => { if (!cancelled) setCastLoading(false); });
      })
      .catch(err => { if (!cancelled) setError(err.message); });
    api.movies()
      .then(items => { if (!cancelled) setLibrary(items); })
      .catch(() => {});
    api.mediaDescription(id)
      .then(desc => { if (!cancelled) setDescription(desc); })
      .catch(() => {});
    api.progress('movie', id)
      .then(p => {
        // Only meaningful progress (past the first minute, not near the end)
        // offers a resume point worth showing.
        if (!cancelled && p.percent > 1 && p.percent < 96) setWatchProgress(p);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [id]);

  if (error) {
    return (
      <main className="page">
        <div className="error-state" role="alert">
          <p>Could not load this movie: {error}</p>
          <Link to="/movies" className="btn btn-secondary" style={{ alignSelf: 'flex-start', marginTop: 'var(--spacing-md)' }}>Back to Movies</Link>
        </div>
      </main>
    );
  }

  if (!movie) {
    return <main className="detail"><div className="watch-skel" role="status" aria-label="Loading movie"><div className="skeleton watch-skel-poster" /><div className="watch-skel-lines"><div className="skeleton skeleton-line" style={{ height: 40, width: '60%' }} /><div className="skeleton skeleton-line skeleton-line--short" /><div className="skeleton skeleton-line skeleton-line--full" /><div className="skeleton skeleton-line skeleton-line--full" /></div></div></main>;
  }

  const similar = library
    .filter(m => m.id !== movie.id)
    .filter(m => m.genres?.some(g => movie.genres?.includes(g)) ?? false)
    .slice(0, 8);
  const parts = collectionParts(movie, library);
  const sharedGenres = movie.genres?.length ? (movie.genres.length > 3 ? movie.genres.slice(0, 3) : movie.genres) : [];
  const inLibrary = movie.status === 'available' || movie.status === 'downloading';
  const isRadarr = /^radarr-/.test(movie.id);
  const showStory = !!description?.description && description.source !== 'library' && description.description.trim() !== (movie.overview ?? '').trim();
  const searchAgain = async () => {
    try { const r = await api.searchMovie(movie.id); setNotice({ tone: r.success ? 'ok' : 'err', text: r.message }); } catch (err) { setNotice({ tone: 'err', text: (err as Error).message }); }
  };

  const addToLibrary = () => {
    if (inLibrary) {
      setNotice({ tone: 'ok', text: `"${movie.title}" is already available in your library.` });
      return;
    }
    // A movie already tracked by Radarr carries its exact TMDB id, so the
    // request cannot fail on title ambiguity.
    const tmdb = (movie as { tmdbId?: number | string }).tmdbId;
    setNotice({ tone: 'ok', text: `Looking up "${movie.title}"…` });
    void requester.submit({
      title: movie.title, mediaType: 'movie',
      ...(movie.year ? { year: movie.year } : {}),
      ...(tmdb ? { selectedProviderId: String(tmdb) } : {}),
      ...(quality ? { qualityProfile: quality } : {})
    });
  };

  const replaceFile = async () => {
    setReplacing(true);
    try {
      const result = await api.replaceMovieFile(movie.id);
      setNotice({ tone: 'ok', text: result.message });
    } catch (err) {
      setNotice({ tone: 'err', text: (err as Error).message });
    } finally {
      setReplacing(false);
    }
  };

  // Deleting a movie needs a deliberate two-step confirmation so one stray
  // click cannot wipe a download the user has waited hours for.
  const removeMovie = async (deleteFiles: boolean) => {
    setDeleting(true);
    setNotice({ tone: 'ok', text: deleteFiles ? `Removing "${movie.title}" from the library and deleting its files…` : `Removing "${movie.title}" from the library…` });
    try {
      await api.deleteMovie(movie.id, deleteFiles);
      setNotice({ tone: 'ok', text: `"${movie.title}" was removed from your library.` });
      window.setTimeout(() => navigate('/movies'), 900);
    } catch (err) {
      setNotice({ tone: 'err', text: (err as Error).message });
      setDeleting(false);
    }
  };

  return (
    <main className="detail">
      <section className="detail-hero">
        <HeroBackdrop backdrop={movie.artwork?.backdrop} poster={movie.artwork?.poster} />
        <div className="detail-overlay" aria-hidden="true" />

        <div className="detail-body">
          <BackButton to="/movies" label="Movies" />
          <div className="detail-main">
            <div className="detail-poster">
              {movie.artwork?.poster && (
                <img src={movie.artwork.poster} alt={`${movie.title} poster`} />
              )}
            </div>
            <div className="detail-info">
              <h1 className="detail-title">{movie.title}</h1>
              {movie.tagline && <p className="detail-tagline">{movie.tagline}</p>}

              <div className="detail-meta">
                {movie.year && <span>{movie.year}</span>}
                {movie.runtime && <span>{movie.runtime} min</span>}
                {movie.rating ? <span className="rating"><SvgIcon name="star" size={14} /> {movie.rating.toFixed(1)}</span> : null}
                {movie.certification && <span className="cert-badge">{movie.certification}</span>}
              </div>
              <div className="detail-meta detail-chips">
                <ScoreChips ratings={movie.ratings} />
                {movie.quality && <span>{movie.quality}</span>}
                {movie.language && <span>{movie.language}</span>}
                {movie.studio && <Link to={`/movies?studio=${encodeURIComponent(movie.studio)}`}>{movie.studio}</Link>}
                {movie.collection && <Link to={`/movies?collection=${encodeURIComponent(movie.collection)}`}>{movie.collection}</Link>}
              </div>

              {sharedGenres.length > 0 && (
                <div className="genres">
                  {sharedGenres.map(g => <span key={g}>{g}</span>)}
                </div>
              )}

              {movie.overview && <p className="detail-overview">{movie.overview}</p>}
              {/^radarr-/.test(movie.id) && <DownloadPanel mediaId={movie.id} available={movie.status === 'available'} />}

              <div className="hero-actions">
                {movie.status === 'available' && (
                  <button className="btn btn-primary btn-lg" type="button" onClick={() => navigate(`/movies/${movie.id}/play`)}>
                    <SvgIcon name="play" size={18} /> {watchProgress ? `Resume at ${fmtClock(watchProgress.positionSeconds)}` : 'Play'}
                  </button>
                )}
                {(movie.status === 'missing' || movie.status === 'requested') && !arriving && <QualitySelect mediaType="movie" value={quality} onChange={setQuality} compact />}
                {(movie.status === 'missing' || movie.status === 'requested') && !arriving && (
                  <button className="btn btn-primary btn-lg" type="button" onClick={addToLibrary} disabled={requestBusy}>
                    <SvgIcon name={movie.status === 'requested' ? 'check' : 'plus'} size={18} /> {requestBusy ? 'Looking it up…' : movie.status === 'requested' ? 'Requested' : 'Request'}
                  </button>
                )}
                <div className="hero-secondary">
                <FavoriteButton mediaType="movie" mediaId={movie.id} initial={(movie as { favorite?: boolean }).favorite} />
                {movie.status === 'available' && (
                  <DownloadButton kind="movie" id={movie.id} title={movie.title} subtitle={movie.year ? String(movie.year) : undefined} posterUrl={movie.artwork?.poster} durationSeconds={movie.runtime ? movie.runtime * 60 : null} />
                )}
                <ThumbRating mediaType="movie" mediaId={movie.id} initial={movie.myThumb} />
                {movie.status === 'available' && (
                  <WatchedButton mediaType="movie" mediaId={movie.id} initial={(movie as { watched?: boolean }).watched} onChange={w => { if (w) setWatchProgress(null); }} />
                )}
                <MoreMenu label="More for this movie">
                  {movie.status === 'available' && watchProgress && <MenuItem icon="play" label="Play from the start" onSelect={() => navigate(`/movies/${movie.id}/play?from=start`)} />}
                  {isRadarr && isAdmin && movie.status !== 'available' && <MenuItem icon="search" label="Search again" hint="Look for a better release" onSelect={() => void searchAgain()} />}
                  {isRadarr && isAdmin && <MenuItem icon="sliders-h" label="Download quality and checks" onSelect={() => setDialog('checks')} />}
                  {isAdmin && <><MenuDivider /><MenuItem icon="trash" label={inLibrary ? 'Delete movie' : 'Remove title'} danger onSelect={() => setDialog('remove')} /></>}
                  {!isAdmin && movie.status !== 'available' && <MenuItem icon="info" label="Nothing else here yet" hint="Ask an administrator for more options" onSelect={() => undefined} disabled />}
                </MoreMenu>
                </div>
              </div>
              {movie.warnings?.map(warning => (
                <div key={warning.code + warning.message} className="notice notice--err title-warning" role="alert">
                  <span>{warning.message}</span>
                  {warning.code === 'suspect-file' && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void replaceFile()} disabled={replacing}>
                      {replacing ? 'Replacing...' : 'Replace this file'}
                    </button>
                  )}
                </div>
              ))}
              {notice && <div className={`notice notice--${notice.tone}`}>{notice.text}</div>}

              {requester.picker}
            </div>
          </div>
        </div>
      </section>

      {/* A file that needs converting (MKV, HEVC, Dolby audio) gave a black picture or no sound here: Play converts it. */}
      {movie.streamUrl && info?.playable && (
        <section className="page detail-trailer-section">
          <div className="rail-head">
            <h2 className="rail-title">Preview</h2>
          </div>
          <div className="detail-trailer-embed">
            <PlyrPlayer
              source={{ type: 'video', src: movie.streamUrl, poster: movie.artwork?.backdrop }}
              className="detail-trailer-video"
              preload="none"
              controls
            />
          </div>
        </section>
      )}

      {showStory && (
        <section className="page detail-story-section">
          <div className="rail-head"><h2 className="rail-title">Storyline</h2></div>
          <p className="detail-story">{description?.description}</p>
          <span className="detail-story-source">Description pulled from {description?.source}</span>
        </section>
      )}

      <CastRow title="Cast" people={movie.cast ?? []} loading={castLoading} link inPage />
      <RelatedVideos title={movie.title} year={movie.year} />

      {(movie.status === 'available' || movie.releaseDate || (movie.director && movie.director.length > 0)) && (
        <section className="page">
          <div className="rail-head"><h2 className="rail-title">Details</h2></div>
          <dl className="detail-facts">
            {movie.director && movie.director.length > 0 && <div><dt>Director{movie.director.length > 1 ? 's' : ''}</dt><dd>{movie.director.map(d => d.name).join(', ')}</dd></div>}
            {movie.releaseDate && <div><dt>Released</dt><dd>{movie.releaseDate}</dd></div>}
            {movie.studio && <div><dt>Studio</dt><dd>{movie.studio}</dd></div>}
            {movie.language && <div><dt>Language</dt><dd>{movie.language}</dd></div>}
          </dl>
          {movie.status === 'available' && info && <MediaInfoPanel load={loadInfo} />}
        </section>
      )}

      {parts.length > 0 && (
        <section className="page">
          <div className="rail-head"><h2 className="rail-title">Watch next</h2><span className="page-count">{movie.collection}</span></div>
          <div className="rail-scroll">
            {parts.map(m => <MediaCard key={m.id} item={m} showStatus to={`/movies/${m.id}`} />)}
          </div>
        </section>
      )}

      {similar.length > 0 && (
        <section className="page">
          <div className="rail-head">
            <h2 className="rail-title">More Like This</h2>
          </div>
          <div className="rail-scroll">
            {similar.map(m => (
              <MediaCard key={m.id} item={m} to={`/movies/${m.id}`} />
            ))}
          </div>
        </section>
      )}
      <Dialog open={dialog === 'checks'} onClose={() => setDialog(null)} title="Download quality and checks" wide>
        <TitleQuality mediaType="movie" id={movie.id} bare />
        <SourceCheck id={movie.id} />
      </Dialog>

      <Dialog open={dialog === 'remove'} onClose={() => !deleting && setDialog(null)} title={inLibrary ? 'Delete this movie?' : 'Remove this title?'}>
        <p className="dlg-help">{inLibrary ? `"${movie.title}" will leave your library. You can keep the files on disk or delete them too.` : `"${movie.title}" will be taken off your list.`}</p>
        <div className="dlg-actions">
          <button type="button" className="btn btn-danger" disabled={deleting} onClick={() => { setDialog(null); void removeMovie(false); }}>{inLibrary ? 'Remove, keep files' : 'Remove from list'}</button>
          {inLibrary && <button type="button" className="btn btn-danger" disabled={deleting} onClick={() => { setDialog(null); void removeMovie(true); }}>Remove and delete files</button>}
          <button type="button" className="btn btn-secondary" disabled={deleting} onClick={() => setDialog(null)}>Cancel</button>
        </div>
      </Dialog>
    </main>
  );
}