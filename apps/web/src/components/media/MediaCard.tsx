import { Link } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { StatusPill } from './StatusPill';
import type { MediaItem, SeriesSeason } from '../../lib/api';
import { focusAmbient } from './AmbientBackdrop';
import { SvgIcon } from '../ui/SvgIcon';
import { downloadLabel, showsAsPending, useTitleDownload } from '../../lib/useDownloadProgress';

type Props = {
  item: MediaItem;
  showStatus?: boolean;
  progress?: number;
  to?: string;
  /** Small type label on the artwork, used where kinds are mixed. */
  typeBadge?: string;
};

/**
 * Library tile. The watch-progress bar sits on the bottom edge of the artwork
 * like a streaming service, so "how far am I" is readable at a glance.
 *
 * When the item has a local stream URL, hovering or focusing the tile waits a
 * moment and then plays a muted, loopless preview of the actual file over the
 * artwork. The preview is deliberately opt-in per gesture: it only appears
 * after the pointer has been resting on the tile, never on a quick swipe.
 */
export function MediaCard({ item, showStatus = false, progress, to, typeBadge }: Props) {
  const [broken, setBroken] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const download = useTitleDownload(/^(radarr|sonarr|lidarr)-/.test(item.id) ? item.id : undefined);
  const showImage = !!item.artwork?.poster && !broken;
  const percent = typeof progress === 'number' && progress > 0 ? Math.max(0, Math.min(100, progress)) : 0;
  // A series is "available" the moment one episode has a file; show "partial" here instead of a
  // misleading green "available" when seasons prove most episodes are still missing.
  const seasons = (item as { seasons?: SeriesSeason[] }).seasons;
  const seasonTotals = seasons?.reduce((sum, s) => sum + s.episodes, 0) ?? 0;
  const seasonHave = seasons?.reduce((sum, s) => sum + (s.availableEpisodes ?? 0), 0) ?? 0;
  const displayStatus = item.status === 'available' && seasonTotals > 0 && seasonHave < seasonTotals
    ? 'partial' : item.status;
  // Nothing left missing: a movie's file either exists or it doesn't, a show has every episode, an
  // artist has every track. Only then does a leftover "queued" row (a redundant background grab, not
  // a first-time download) stop being shown as "Waiting to download" - confirmed live, a movie playing
  // fine still showed that label because of exactly such a row.
  const complete = item.type === 'movie' ? item.status === 'available'
    : item.type === 'series' ? seasonTotals > 0 && seasonHave >= seasonTotals
    : item.type === 'artist' ? !!item.totalTrackCount && (item.trackFileCount ?? 0) >= item.totalTrackCount
    : false;
  const activeDownload = download && showsAsPending(download, complete) ? download : undefined;

  const armPreview = () => {
    if (!item.streamUrl || previewFailed || timerRef.current) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setPreviewing(true);
    }, 1200);
  };

  const disarmPreview = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (previewing) {
      setPreviewing(false);
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    }
  };

  // Clear any pending preview timer if the card unmounts mid-gesture.
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const card = (
    <article
      className="media-card"
      aria-label={item.title}
      onPointerEnter={() => { armPreview(); focusAmbient(item); }}
      onPointerLeave={() => { disarmPreview(); focusAmbient(); }}
      onFocus={() => { armPreview(); focusAmbient(item); }}
      onBlur={() => { disarmPreview(); focusAmbient(); }}
    >
      <div className="media-card-artwork">
        {/* A video's thumbnail is wide: shown whole on a blurred copy of itself, not cropped to a sliver. */}
        {showImage && item.type === 'video' && <img className="media-card-fill" src={item.artwork!.poster} alt="" aria-hidden="true" loading="lazy" />}
        {showImage && (
          <img
            className={item.type === 'video' ? 'media-card-wide' : undefined}
            src={item.artwork!.poster}
            alt={`${item.title} poster`}
            loading="lazy"
            onError={() => setBroken(true)}
          />
        )}
        {previewing && !previewFailed && (
          <video
            ref={videoRef}
            className="media-card-preview"
            src={item.streamUrl}
            muted
            autoPlay
            playsInline
            onError={() => {
              setPreviewing(false);
              setPreviewFailed(true);
            }}
          />
        )}
        {typeBadge && <span className="media-card-type">{typeBadge}</span>}
        {showStatus && item.status && !activeDownload && (
          <div className="media-card-badge"><StatusPill status={displayStatus} /></div>
        )}
        {(item.favorite || item.watched) && (
          <div className="media-card-flags" aria-hidden="true">
            {item.favorite && <span title="In My List"><SvgIcon name="heart" size={12} /></span>}
            {item.watched && <span title="Watched"><SvgIcon name="check" size={12} /></span>}
          </div>
        )}
        {activeDownload && (
          <div className={`media-card-dl media-card-dl--${activeDownload.state}`} role="status" aria-label={`${item.title}: ${downloadLabel(activeDownload)}`}>
            <span className="media-card-dl-label">
              {activeDownload.state === 'failed' ? <SvgIcon name="close" size={11} /> : <span className="media-card-dl-dot" aria-hidden="true" />}
              {downloadLabel(activeDownload)}
            </span>
            {activeDownload.state !== 'failed' && (
              <div className="media-card-dl-track"><div className="media-card-dl-fill" style={{ width: `${activeDownload.state === 'importing' ? 100 : Math.max(2, activeDownload.progress)}%` }} /></div>
            )}
          </div>
        )}
        {percent > 0 && !activeDownload && (
          <div
            className="media-card-progress-track"
            role="progressbar"
            aria-label={`${item.title} watched ${Math.round(percent)}%`}
            aria-valuenow={Math.round(percent)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="media-card-progress-fill" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <div className="media-card-info">
        <h3 className="media-card-title" title={item.title}>{item.title}</h3>
        <p className="media-card-sub">
          {/* A reason may run to a second line (the release radar names the artist, then who it is like). */}
          {(item.reason ?? [item.year, item.quality].filter(Boolean).join(' · ')).split('\n').map((line, i) => <span key={i} className="media-card-sub-line">{line}</span>)}
        </p>
      </div>
    </article>
  );

  if (to) {
    return (
      <Link className="media-card-link" to={to} aria-label={`View ${item.title}`}>
        {card}
      </Link>
    );
  }
  return card;
}