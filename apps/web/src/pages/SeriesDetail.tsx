import { itemDownloadLabel, isArriving } from '../lib/item-download';
import { DownloadPanel } from '../components/media/DownloadPanel';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SearchAgain } from '../components/media/SearchAgain';
import { MediaCard } from '../components/media/MediaCard';
import { SourceCheck } from '../components/media/SourceCheck';
import { StatusPill } from '../components/media/StatusPill';
import { BackButton } from '../components/layout/BackButton';
import { Dialog } from '../components/ui/Dialog';
import { MenuDivider, MenuItem, MoreMenu } from '../components/ui/MoreMenu';
import { CastRow } from '../components/media/CastRow';
import { TitleQuality } from '../components/media/TitleQuality';
import { FavoriteButton } from '../components/media/UserFlagButtons';
import { api, type PersonInfo, type EpisodeItem, type MediaDescription, type SeriesItem } from '../lib/api';
import { SvgIcon } from '../components/ui/SvgIcon';
import DownloadButton from '../components/offline/DownloadButton';
import DownloadSeason from '../components/offline/DownloadSeason';
import { ScoreChips, ThumbRating } from '../components/media/RatingControls';
import { HeroBackdrop } from '../components/media/HeroBackdrop';
import { whereYouLeftOff } from '../lib/details';
import { RelatedVideos } from '../components/videos/RelatedVideos';

export default function SeriesDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [series, setSeries] = useState<SeriesItem | null>(() => (id && api.cached.serie(id)) || null);
  const [library, setLibrary] = useState<SeriesItem[]>(() => api.cached.series() ?? []);
  const [error, setError] = useState<string | null>(null);
  const [description, setDescription] = useState<MediaDescription | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeItem[]>([]);
  const [episodesLoading, setEpisodesLoading] = useState(true);
  const [episodesError, setEpisodesError] = useState<string | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [plan, setPlan] = useState<NonNullable<Awaited<ReturnType<typeof api.serieEpisodes>>['seasons']>>([]);
  const [fetchingAll, setFetchingAll] = useState(false);
  const [cast, setCast] = useState<PersonInfo[]>([]);
  const [castLoading, setCastLoading] = useState(false);
  const [dialog, setDialog] = useState<null | 'checks' | 'remove'>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  // On a TV the remote needs somewhere to start: the primary action (an open "More" menu would otherwise swallow the first key).
  const loaded = !!series;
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
    setEpisodes([]);
    setEpisodesError(null);
    setEpisodesLoading(true);
    setSeason(null);
    setCast([]);
    setCastLoading(true);
    api.seriesCast(id).then(c => { if (!cancelled) setCast(c); }).catch(() => {}).finally(() => { if (!cancelled) setCastLoading(false); });
    api.serie(id).then(s => { if (!cancelled) setSeries(s); }).catch(err => { if (!cancelled) setError(err.message); });
    api.series().then(items => { if (!cancelled) setLibrary(items); }).catch(() => {});
    api.mediaDescription(id).then(desc => { if (!cancelled) setDescription(desc); }).catch(() => {});
    api.serieEpisodes(id)
      .then(res => { if (!cancelled) { setEpisodes(res.episodes); setPlan(res.seasons ?? []); } })
      .catch(err => { if (!cancelled) setEpisodesError((err as Error).message); })
      .finally(() => { if (!cancelled) setEpisodesLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  // While anything is on its way, look again now and then so each episode flips to playable by itself.
  const anyArriving = episodes.some(e => !e.hasFile && isArriving(e.download));
  useEffect(() => {
    if (!id || !anyArriving) return;
    const timer = window.setInterval(() => { api.serieEpisodes(id).then(res => { setEpisodes(res.episodes); setPlan(res.seasons ?? []); }).catch(() => {}); }, 10_000);
    return () => window.clearInterval(timer);
  }, [id, anyArriving]);

  const ordered = useMemo(
    () => [...episodes].sort((a, b) => (a.seasonNumber || 999) - (b.seasonNumber || 999) || a.episodeNumber - b.episodeNumber),
    [episodes]
  );
  const seasonNumbers = useMemo(
    () => [...new Set(ordered.map(e => e.seasonNumber))],
    [ordered]
  );
  useEffect(() => {
    if (season === null && seasonNumbers.length) {
      // Open on the season of the next thing to watch.
      const next = ordered.find(e => e.hasFile && (e.watchProgress ?? 0) < 96) ?? ordered.find(e => e.hasFile);
      setSeason(next?.seasonNumber ?? seasonNumbers.find(n => n > 0) ?? seasonNumbers[0]);
    }
  }, [season, seasonNumbers, ordered]);

  const watch = (episode: EpisodeItem) =>
    navigate(`/series/${encodeURIComponent(series?.id ?? id ?? '')}/watch/${encodeURIComponent(episode.id)}`);

  if (error) {
    return (
      <main className="page">
        <div className="error-state" role="alert">
          <p>Could not load this series: {error}</p>
          <Link to="/series" className="btn btn-secondary" style={{ alignSelf: 'flex-start', marginTop: 'var(--spacing-md)' }}>Back to TV Shows</Link>
        </div>
      </main>
    );
  }

  if (!series) {
    return <main className="detail"><div className="watch-skel" role="status" aria-label="Loading show"><div className="skeleton watch-skel-poster" /><div className="watch-skel-lines"><div className="skeleton skeleton-line" style={{ height: 40, width: '60%' }} /><div className="skeleton skeleton-line skeleton-line--short" /><div className="skeleton skeleton-line skeleton-line--full" /><div className="skeleton skeleton-line skeleton-line--full" /></div></div></main>;
  }

  const isSonarr = /^sonarr-/.test(series.id);
  const showStory = !!description?.description && description.source !== 'library' && description.description.trim() !== (series.overview ?? '').trim();
  const searchMissing = async () => {
    try { const r = await api.searchSeries(series.id); setNotice({ tone: r.success ? 'ok' : 'err', text: r.message }); } catch (err) { setNotice({ tone: 'err', text: (err as Error).message }); }
  };
  const detectIntros = async () => {
    try { const r = await api.detectIntros(series.id); setNotice({ tone: r.success ? 'ok' : 'err', text: r.message }); } catch (err) { setNotice({ tone: 'err', text: (err as Error).message }); }
  };
  const removeSeries = async (deleteFiles: boolean) => {
    setRemoving(true);
    try { await api.deleteSeries(series.id, deleteFiles); setDialog(null); navigate('/series'); } catch (err) { setDialog(null); setNotice({ tone: 'err', text: (err as Error).message }); setRemoving(false); }
  };
  const similar = library
    .filter(s => s.id !== series.id)
    .filter(s => s.genres?.some(g => series.genres?.includes(g)) ?? false)
    .slice(0, 6);
  const sharedGenres = series.genres?.length
    ? series.genres.length > 3
      ? series.genres.slice(0, 3)
      : series.genres
    : [];
  const totalEpisodes = (series.seasons ?? []).reduce((sum, s) => sum + s.episodes, 0);
  const availableEpisodes = (series.seasons ?? []).reduce((sum, s) => sum + (s.availableEpisodes ?? 0), 0);
  // The backend marks a show "available" the moment it has one episode file, so the pill said "available"
  // for a show sitting at 54/221 - show "partial" here instead whenever real episode counts disagree.
  const displayStatus = series.status === 'available' && totalEpisodes > 0 && availableEpisodes < totalEpisodes
    ? 'partial' : series.status;

  const playable = ordered.filter(e => e.hasFile);
  // Continue where the viewer left off: first partly-watched, else first unwatched.
  const where = whereYouLeftOff(episodes);
  const nextEpisode = where?.episode;
  const tag = nextEpisode ? `S${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber}` : '';
  const seasonEpisodes = ordered.filter(e => e.seasonNumber === season);

  return (
    <main className="detail">
      <section className="detail-hero">
        <HeroBackdrop backdrop={series.artwork?.backdrop} poster={series.artwork?.poster} />
        <div className="detail-overlay" aria-hidden="true" />

        <div className="detail-body">
          <BackButton to="/series" label="TV Shows" />
          <div className="detail-main">
            <div className="detail-poster">
              {series.artwork?.poster && (
                <img src={series.artwork.poster} alt={`${series.title} poster`} />
              )}
            </div>
            <div className="detail-info">
              <h1 className="detail-title">{series.title}</h1>

              <div className="detail-meta">
                {series.year && <span>{series.year}</span>}
                {series.seasons?.length ? <span>{series.seasons.filter(s => s.number > 0).length} {series.seasons.filter(s => s.number > 0).length === 1 ? 'season' : 'seasons'}</span> : null}
                {totalEpisodes > 0 && <span>{availableEpisodes}/{totalEpisodes} episodes</span>}
                {series.rating ? <span className="rating"><SvgIcon name="star" size={14} /> {series.rating.toFixed(1)}</span> : null}
                {series.certification && <span className="cert-badge">{series.certification}</span>}
              </div>
              <div className="detail-meta detail-chips">
                <ScoreChips ratings={series.ratings} />
                {series.quality && <span>{series.quality}</span>}
                {series.studio && <Link to={`/series?studio=${encodeURIComponent(series.studio)}`}>{series.studio}</Link>}
                <StatusPill status={displayStatus} />
              </div>

              {sharedGenres.length > 0 && (
                <div className="genres">
                  {sharedGenres.map(g => <span key={g}>{g}</span>)}
                </div>
              )}

              {series.overview && <p className="detail-overview">{series.overview}</p>}
              {/^sonarr-/.test(series.id) && (
                <DownloadPanel mediaId={series.id} available={totalEpisodes > 0 && availableEpisodes >= totalEpisodes} />
              )}

              {where && (
                <p className="where-left" aria-live="polite">
                  <strong>{where.kind === 'resume' ? `${tag} · ${where.minutesLeft} min left` : where.kind === 'next' ? `Next: ${tag}` : `Start with ${tag}`}</strong>
                  <span>{where.episode.title}</span>
                </p>
              )}
              <div className="hero-actions">
                {nextEpisode ? (
                  <button className="btn btn-primary btn-lg" type="button" onClick={() => watch(nextEpisode)}>
                    <SvgIcon name="play" size={18} /> {where?.kind === 'resume' ? 'Resume' : 'Play'} {tag}
                  </button>
                ) : (
                  <button className="btn btn-primary btn-lg" type="button" disabled title={episodesError ?? 'No episodes are downloaded yet'}>
                    {episodesLoading ? 'Loading episodes...' : episodesError ? 'Episodes unavailable' : 'No episodes downloaded'}
                  </button>
                )}
                <div className="hero-secondary">
                <FavoriteButton mediaType="series" mediaId={series.id} initial={series.favorite} />
                <ThumbRating mediaType="series" mediaId={series.id} initial={series.myThumb} />
                {isAdmin && (
                  <MoreMenu label="More for this show">
                    {/* `series.status` turns 'available' the moment a single episode has a file, so it can't be
                        trusted to mean "fully downloaded" - a show stuck at 54/221 episodes stayed stuck forever
                        with no way to ask for the rest, because this used to hide on status alone. */}
                    {isSonarr && (series.status !== 'available' || (totalEpisodes > 0 && availableEpisodes < totalEpisodes)) && (
                      <MenuItem icon="search" label="Search for missing episodes" onSelect={() => void searchMissing()} />
                    )}
                    {isSonarr && <MenuItem icon="sliders-h" label="Download quality and checks" onSelect={() => setDialog('checks')} />}
                    {isSonarr && availableEpisodes > 0 && <MenuItem icon="next" label="Detect intros and credits" onSelect={() => void detectIntros()} />}
                    <MenuDivider />
                    <MenuItem icon="trash" label="Remove show" danger onSelect={() => setDialog('remove')} />
                  </MoreMenu>
                )}
                </div>
                {notice && <div className={`notice notice--${notice.tone}`}>{notice.text}</div>}
              </div>
            </div>
          </div>
        </div>
      </section>

      {showStory && (
        <section className="page detail-story-section">
          <div className="rail-head"><h2 className="rail-title">Storyline</h2></div>
          <p className="detail-story">{description?.description}</p>
          <span className="detail-story-source">Description pulled from {description?.source}</span>
        </section>
      )}

      <CastRow title="Cast" people={cast} loading={castLoading} link inPage />
      <RelatedVideos title={series.title} year={series.year} kind="series" />

      {(ordered.length > 0 || episodesError) && (
        <section className="page">
          <div className="rail-head">
            <h2 className="rail-title">Episodes</h2>
            {playable.length > 0 && <span className="page-count">{playable.length} of {ordered.length} ready to play</span>}
          </div>
          {episodesError && <div className="error-state" role="alert">Could not load episodes: {episodesError}</div>}
          <div className="season-tabs" role="tablist" aria-label="Seasons">
            {seasonNumbers.map(n => (
              <button
                key={n} type="button" role="tab" aria-selected={season === n}
                className={`season-tab${season === n ? ' is-active' : ''}`}
                onClick={() => setSeason(n)}
              >{n === 0 ? 'Specials' : `Season ${n}`}</button>
            ))}
          </div>
          {plan.some(p => p.state === 'later') && (() => {
            const later = plan.filter(p => p.state === 'later').map(p => p.number);
            return (
              <div className="season-plan">
                <p>
                  Season {later[0]} comes when you reach the end of season {later[0]! - 1}.
                  {later.length > 1 ? ' The seasons after it follow the same way.' : ''}
                </p>
                <button
                  className="btn btn-secondary btn-sm" type="button" disabled={fetchingAll}
                  onClick={() => {
                    setFetchingAll(true);
                    api.getWholeShow(series.id).then(r => setNotice({ tone: 'ok', text: r.message })).catch(err => setNotice({ tone: 'err', text: (err as Error).message }))
                      .finally(() => { setFetchingAll(false); api.serieEpisodes(series.id).then(res => { setEpisodes(res.episodes); setPlan(res.seasons ?? []); }).catch(() => {}); });
                  }}
                >{fetchingAll ? 'Asking…' : 'Get the whole show now'}</button>
              </div>
            );
          })()}
          <DownloadSeason seriesId={series.id} seriesTitle={series.title} seasonLabel={season === 0 ? 'Specials' : `Season ${season}`} episodes={seasonEpisodes} />
          {seasonEpisodes.some(e => !e.hasFile) && (
            <div className="episode-search">
              {season === 0
                ? <SearchAgain label={`Find ${seasonEpisodes.filter(e => !e.hasFile).length} missing specials online`} run={() => api.findSpecials(series.id)} />
                : <SearchAgain label={`Search for ${seasonEpisodes.filter(e => !e.hasFile).length} missing`} run={() => api.searchSeries(series.id)} />}
            </div>
          )}
          <div className="episode-grid">
            {seasonEpisodes.map(episode => {
              const progress = Math.min(100, Math.round(episode.watchProgress ?? 0));
              return (
                <div className="episode-wrap" key={episode.id}>
                <button
                  type="button" className="episode-card"
                  disabled={!episode.hasFile}
                  onClick={() => watch(episode)}
                  aria-label={`${episode.hasFile ? 'Play' : 'Not downloaded:'} episode ${episode.episodeNumber}, ${episode.title}`}
                >
                  <div
                    className="episode-card-art"
                    style={{ backgroundImage: series.artwork?.backdrop ? `url(${series.artwork.backdrop})` : undefined }}
                  >
                    <span className="episode-card-num">E{episode.episodeNumber}</span>
                    {episode.hasFile && <span className="episode-card-play" aria-hidden="true"><SvgIcon name="play" size={18} /></span>}
                    {episode.watched && <span className="episode-card-watched">Watched</span>}
                    {progress > 0 && <div className="episode-card-progress"><span style={{ width: `${progress}%` }} /></div>}
                    {!episode.hasFile && isArriving(episode.download) && <div className="episode-card-progress is-download" role="progressbar" aria-label="Download progress" aria-valuenow={episode.download.progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.max(4, episode.download.progress)}%` }} /></div>}
                  </div>
                  <div className="episode-card-body">
                    <span className="episode-card-title">{episode.title}</span>
                    <span className="episode-card-sub">
                      {[
                        episode.hasFile ? '' : isArriving(episode.download) ? itemDownloadLabel(episode.download) : 'Not downloaded',
                        episode.airDate ?? '',
                        episode.runtime ? `${episode.runtime} min` : '',
                        progress > 0 ? `${progress}% watched` : ''
                      ].filter(Boolean).join(' · ')}
                    </span>
                    {episode.overview && <span className="episode-card-overview">{episode.overview}</span>}
                  </div>
                </button>
                {!episode.hasFile && !isArriving(episode.download) && (
                  <div className="episode-search">
                    <SearchAgain label="Search for this episode" run={() => api.searchSeries(series.id, episode.id, `S${String(episode.seasonNumber).padStart(2, '0')}E${String(episode.episodeNumber).padStart(2, '0')}${episode.title ? ` · ${episode.title}` : ''}`)} />
                  </div>
                )}
                {episode.hasFile && (
                  <button
                    type="button"
                    className={`episode-watch-toggle${episode.watched ? ' is-on' : ''}`}
                    aria-pressed={episode.watched === true}
                    title={episode.watched ? 'Mark as unwatched' : 'Mark as watched'}
                    onClick={async () => {
                      const next = !episode.watched;
                      try {
                        await api.setFlags('episode', episode.id, { watched: next });
                        setEpisodes(list => list.map(e => (e.id === episode.id ? { ...e, watched: next, ...(next ? { watchProgress: 0 } : {}) } : e)));
                      } catch (err) { setNotice({ tone: 'err', text: (err as Error).message }); }
                    }}
                  ><SvgIcon name="check" size={14} /></button>
                )}
                {episode.hasFile && (
                  <DownloadButton kind="episode" id={episode.id} title={episode.title} subtitle={series?.title} seriesId={series?.id} durationSeconds={episode.runtime ? episode.runtime * 60 : null} compact />
                )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {series.seasons && series.seasons.length > 0 && ordered.length === 0 && !episodesError && !episodesLoading && (
        <section className="page">
          <div className="rail-head">
            <h2 className="rail-title">Seasons</h2>
          </div>
          <div className="season-list">
            {series.seasons.map(s => (
              <article className="season-card" key={s.number}>
                <h3>Season {s.number}</h3>
                <span className="season-meta">{s.availableEpisodes ?? 0}/{s.episodes} episodes</span>
                {s.overview && <p className="season-overview">{s.overview}</p>}
              </article>
            ))}
          </div>
        </section>
      )}

      {similar.length > 0 && (
        <section className="page">
          <div className="rail-head">
            <h2 className="rail-title">More Like This</h2>
          </div>
          <div className="rail-scroll">
            {similar.map(s => (
              <MediaCard key={s.id} item={s} to={`/series/${s.id}`} />
            ))}
          </div>
        </section>
      )}
      <Dialog open={dialog === 'checks'} onClose={() => setDialog(null)} title="Download quality and checks" wide>
        <TitleQuality mediaType="series" id={series.id} bare />
        <SourceCheck id={series.id} />
      </Dialog>

      <Dialog open={dialog === 'remove'} onClose={() => !removing && setDialog(null)} title="Remove this show?">
        <p className="dlg-help">{`"${series.title}" will leave your library. You can keep the files on disk or delete them too.`}</p>
        <div className="dlg-actions">
          <button type="button" className="btn btn-danger" disabled={removing} onClick={() => void removeSeries(false)}>Remove, keep files</button>
          <button type="button" className="btn btn-danger" disabled={removing} onClick={() => void removeSeries(true)}>Remove and delete files</button>
          <button type="button" className="btn btn-secondary" disabled={removing} onClick={() => setDialog(null)}>Cancel</button>
        </div>
      </Dialog>
    </main>
  );
}
