import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import './Discover.css';
import PlyrPlayer from '../components/media/PlyrPlayer';
import { StatusPill } from '../components/media/StatusPill';
import { BackButton } from '../components/layout/BackButton';
import { HeroBackdrop } from '../components/media/HeroBackdrop';
import { WhyThis } from '../components/discover/WhyThis';
import { QualitySelect } from '../components/requests/QualitySelect';
import { SeasonModeSelect } from '../components/requests/SeasonModeSelect';
import type { SeasonMode } from '../lib/api';
import { SvgIcon } from '../components/ui/SvgIcon';
import { toast } from '../components/ui/Toast';
import { api, DISCOVER_CHANGED, type DiscoverDetails as Details, type DiscoverKind } from '../lib/api';
import { lookupRequestCandidates } from '../lib/request-selection';
import { useRequester } from '../lib/useRequester';

const isKind = (v: string | undefined): v is DiscoverKind => v === 'movie' || v === 'series' || v === 'artist';

/** One preview song at a time; the button shows what is playing. */
function Tracks({ tracks }: { tracks: NonNullable<Details['tracks']> }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => { audio.current?.pause(); }, []);
  const toggle = (src: string) => {
    audio.current?.pause();
    if (playing === src) { setPlaying(null); return; }
    const next = new Audio(src);
    next.onended = () => setPlaying(null);
    next.onerror = () => { setPlaying(null); toast('That preview could not be played.', { tone: 'err' }); };
    audio.current = next;
    setPlaying(src);
    void next.play().catch(() => setPlaying(null));
  };
  return (
    <ol className="dc-tracks">
      {tracks.map(t => (
        <li key={t.preview}>
          <button type="button" className="dc-track" onClick={() => toggle(t.preview)} aria-pressed={playing === t.preview} aria-label={`${playing === t.preview ? 'Stop' : 'Play a preview of'} ${t.title}`}>
            {t.cover ? <img src={t.cover} alt="" loading="lazy" /> : <span className="dc-track-art" aria-hidden="true" />}
            <span className="dc-track-text"><strong>{t.title}</strong>{t.album && <small>{t.album}</small>}</span>
            <span className="dc-track-icon" aria-hidden="true"><SvgIcon name={playing === t.preview ? 'pause' : 'play'} size={16} /></span>
          </button>
        </li>
      ))}
    </ol>
  );
}

export default function DiscoverDetails() {
  const { kind, id = '' } = useParams<{ kind: string; id: string }>();
  const navigate = useNavigate();
  const wanted = useSearchParams()[0].get('release');
  const [item, setItem] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trailer, setTrailer] = useState<string | null>(null);
  const [quality, setQuality] = useState('');
  const [seasonMode, setSeasonMode] = useState<SeasonMode | ''>('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const requester = useRequester((outcome, base) => {
    // A film or show whose exact id did not match the lookup is asked about, instead of failing the same way again.
    if (outcome.kind === 'error' && (outcome.code === 'invalid_selection' || outcome.code === 'no_match')) {
      void lookupRequestCandidates(base.title, base.mediaType).then(({ candidates }) => {
        if (candidates.length) requester.openPicker({ title: base.title, mediaType: base.mediaType }, candidates, 'Pick the exact title to request.');
        else setNotice({ tone: 'err', text: outcome.message });
      }).catch(() => setNotice({ tone: 'err', text: outcome.message }));
      return;
    }
    setNotice({ tone: outcome.kind === 'ok' ? 'ok' : 'err', text: outcome.message });
    if (outcome.kind === 'ok') setItem(prev => prev && { ...prev, request: { id: outcome.request?.id ?? '', status: outcome.request?.status ?? 'pending' } });
  });

  const valid = isKind(kind);
  useEffect(() => {
    if (!valid) return;
    let live = true;
    setItem(null); setError(null); setTrailer(null); setNotice(null);
    api.discoverDetails(kind, id).then(d => {
      if (!live) return;
      setItem(d);
      if (d.youtubeId) setTrailer(d.youtubeId);
      else api.discoverTrailer(kind, id).then(r => { if (live) setTrailer(r.youtubeId); }).catch(() => undefined);
    }).catch(err => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [valid, kind, id]);

  // Coming from the release radar: bring the release into view.
  const pickedRelease = useCallback((el: HTMLLIElement | null) => el?.scrollIntoView({ block: 'center' }), []);

  // On a TV the remote needs somewhere to start: the primary action.
  const loaded = !!item;
  useEffect(() => {
    if (!loaded || !document.documentElement.classList.contains('tv')) return;
    document.querySelector<HTMLElement>('.detail-hero .hero-actions .btn-primary:not([disabled])')?.focus({ preventScroll: true });
  }, [loaded]);

  const request = useCallback(() => {
    if (!item || !isKind(kind)) return;
    setNotice({ tone: 'ok', text: `Looking up "${item.title}"…` });
    void requester.submit({
      title: item.title, mediaType: kind, ...(item.providerId ? { selectedProviderId: item.providerId } : item.year ? { year: item.year } : {}), ...(item.poster ? { poster: item.poster } : {}), ...(quality ? { qualityProfile: quality } : {}),
      ...(kind === 'series' && seasonMode ? { seasonMode } : {})
    });
  }, [item, kind, quality, seasonMode, requester]);

  const toggleSaved = async () => {
    if (!item || !isKind(kind)) return;
    try {
      if (item.saved) await api.discoverUnsave(kind, id); else await api.discoverSave(kind, id);
      setItem({ ...item, saved: !item.saved });
      toast(item.saved ? `Removed from My list: ${item.title}` : `Saved to My list: ${item.title} is requested for you when it is out.`);
    } catch (err) {
      setNotice({ tone: 'err', text: (err as Error).message });
    }
  };

  const notInterested = async () => {
    if (!item || !isKind(kind)) return;
    try {
      if (item.hidden) {
        await api.discoverUndismiss(kind, id);
        setItem({ ...item, hidden: false });
        toast(`"${item.title}" is back in Discover.`);
        return;
      }
      await api.discoverDismiss(kind, id);
      toast(`Hidden from Discover: ${item.title}`, {
        action: { label: 'Undo', run: () => { void api.discoverUndismiss(kind, id).then(() => window.dispatchEvent(new Event(DISCOVER_CHANGED))); } }
      });
      navigate('/discover');
    } catch (err) {
      setNotice({ tone: 'err', text: (err as Error).message });
    }
  };

  if (!valid || error) {
    return (
      <main className="page">
        <div className="error-state" role="alert">
          <p>{error ?? 'This is not a title Discover knows.'}</p>
          <Link to="/discover" className="btn btn-secondary" style={{ alignSelf: 'flex-start', marginTop: 'var(--spacing-md)' }}>Back to Discover</Link>
        </div>
      </main>
    );
  }
  if (!item) {
    return <main className="detail"><div className="watch-skel" role="status" aria-label="Loading"><div className="skeleton watch-skel-poster" /><div className="watch-skel-lines"><div className="skeleton skeleton-line" style={{ height: 40, width: '60%' }} /><div className="skeleton skeleton-line skeleton-line--short" /><div className="skeleton skeleton-line skeleton-line--full" /></div></div></main>;
  }

  const genres = item.genres.slice(0, 4);
  return (
    <main className="detail">
      <section className="detail-hero">
        <HeroBackdrop {...(item.backdrop ? { backdrop: item.backdrop } : {})} {...(item.poster ? { poster: item.poster } : {})} />
        <div className="detail-overlay" aria-hidden="true" />
        <div className="detail-body">
          <BackButton to="/discover" label="Discover" />
          <div className="detail-main">
            <div className="detail-poster">{item.poster && <img src={item.poster} alt={`${item.title} poster`} />}</div>
            <div className="detail-info">
              <h1 className="detail-title">{item.title}</h1>
              <div className="detail-meta">
                {item.year && <span>{item.year}</span>}
                {item.runtime && <span>{item.runtime} min</span>}
                {item.seasons && <span>{item.seasons} season{item.seasons === 1 ? '' : 's'}</span>}
                {item.rating ? <span className="rating"><SvgIcon name="star" size={14} /> {item.rating.toFixed(1)}</span> : null}
                {item.certification && <span className="cert-badge">{item.certification}</span>}
                {item.fans ? <span>{item.fans.toLocaleString()} fans</span> : null}
              </div>
              <div className="detail-meta detail-chips">
                {item.network && <span>{item.network}</span>}
                {item.studio && <span>{item.studio}</span>}
                {item.language && <span>{item.language}</span>}
                {item.status && <span>{item.status}</span>}
              </div>
              {genres.length > 0 && <div className="genres">{genres.map(g => <span key={g}>{g}</span>)}</div>}
              {item.overview && <p className="detail-overview">{item.overview}</p>}

              <div className="hero-actions">
                {item.request ? (
                  // A link, not a greyed-out button: the status pill could not be read on it, and a TV remote could not land on it.
                  <Link className="btn btn-secondary btn-lg" to="/requests" aria-label={`Requested: ${item.request.status}. Open Requests`}>
                    <SvgIcon name="check" size={18} /> Requested <StatusPill status={item.request.status} />
                  </Link>
                ) : (
                  <>
                    <QualitySelect mediaType={item.kind} value={quality} onChange={setQuality} compact />
                    {item.kind === 'series' && <SeasonModeSelect value={seasonMode} onChange={setSeasonMode} seasons={item.seasons} compact />}
                    <button className="btn btn-primary btn-lg" type="button" onClick={request} disabled={requester.busy}>
                      <SvgIcon name="plus" size={18} /> {requester.busy ? 'Looking it up…' : 'Request'}
                    </button>
                  </>
                )}
                {!item.request && item.kind !== 'artist' && (item.upcoming || item.saved) && (
                  <button className="btn btn-secondary btn-lg" type="button" onClick={() => void toggleSaved()} aria-pressed={!!item.saved}>
                    <SvgIcon name={item.saved ? 'check' : 'bell'} size={18} /> {item.saved ? 'Remove from My list' : 'Save to My list'}
                  </button>
                )}
                <button className="btn btn-secondary btn-lg" type="button" onClick={() => void notInterested()}>
                  <SvgIcon name="eye-off" size={18} /> {item.hidden ? 'Show in Discover again' : 'Not interested'}
                </button>
              </div>
              {kind && <WhyThis title={item.title} load={() => api.discoverWhy(kind, id)} />}
              {notice && <div className={`notice notice--${notice.tone}`} role="status">{notice.text}</div>}
              {requester.picker}
            </div>
          </div>
        </div>
      </section>

      {item.kind === 'artist' && (
        <section className="page detail-story-section">
          <div className="rail-head"><h2 className="rail-title">Popular songs</h2></div>
          {item.tracks && item.tracks.length > 0
            ? <Tracks tracks={item.tracks} />
            : <p className="detail-story">Song previews are not available for this artist right now.</p>}
          {item.albums && item.albums.length > 0 && (
            <>
              <div className="rail-head"><h2 className="rail-title">Albums and singles</h2></div>
              <ul className="dc-albums">
                {item.albums.map(a => (
                  <li key={`${a.title}-${a.date ?? a.year}`} ref={wanted === a.title ? pickedRelease : undefined} className={wanted === a.title ? 'dc-album dc-album--picked' : 'dc-album'}>
                    {a.cover ? <img src={a.cover} alt="" loading="lazy" /> : <span className="dc-track-art" aria-hidden="true" />}
                    <span className="dc-track-text"><strong>{a.title}</strong><small>{a.date ? new Date(`${a.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : a.year}</small></span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {trailer && (
        <section className="page detail-trailer-section">
          <div className="rail-head"><h2 className="rail-title">{item.kind === 'artist' ? 'Music video' : 'Trailer'}</h2></div>
          <div className="detail-trailer-embed">
            <PlyrPlayer source={{ type: 'youtube', videoId: trailer }} className="detail-trailer-video" controls />
          </div>
        </section>
      )}
    </main>
  );
}
