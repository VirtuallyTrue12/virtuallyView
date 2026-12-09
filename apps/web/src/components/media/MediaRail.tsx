import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MediaCard } from './MediaCard';
import { StatusPill } from './StatusPill';
import type { Rail, DownloadItem, MediaItem, WhyThis as WhyAnswer } from '../../lib/api';
import { SvgIcon } from '../ui/SvgIcon';
import { RankedCard } from '../home/RankedCard';
import { WhyThis } from '../discover/WhyThis';

const TYPE_LABEL: Record<string, string> = { movie: 'Movie', series: 'TV show', artist: 'Music', video: 'Video' };

const detailPath = (item: Pick<MediaItem, 'id' | 'type'>) =>
  item.type === 'series' ? `/series/${item.id}`
    : item.type === 'artist' ? `/music/${item.id}`
      : `/movies/${item.id}`;

/** `why` puts a "Why this?" link under each card (the For you shelves). */
export function MediaRail({ rail, why }: { rail: Rail; why?: (item: MediaItem) => Promise<WhyAnswer> }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const check = () => {
      setCanScrollLeft(el.scrollLeft > 10);
      setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 10);
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', check); ro.disconnect(); };
  }, [rail.items?.length]);

  const scrollBy = (dir: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' });
  };

  // Apple-TV style keyboard rail control: arrow keys move the focused rail
  // horizontally (events bubble up from focused cards inside the rail).
  const handleRailKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      scrollBy(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      scrollBy(1);
    }
  };

  if (!rail.items || rail.items.length === 0) return null;

  return (
    <section className="rail" aria-label={rail.title}>
      <div className="rail-head">
        {rail.href ? (
          <Link to={rail.href} className="rail-title rail-title--link">{rail.title}</Link>
        ) : (
          <h2 className="rail-title">{rail.title}</h2>
        )}
        <div className="rail-arrows">
          {canScrollLeft && <button className="rail-arrow" onClick={() => scrollBy(-1)} aria-label="Scroll left"><SvgIcon name="chevron-left" size={16} /></button>}
          {canScrollRight && <button className="rail-arrow" onClick={() => scrollBy(1)} aria-label="Scroll right"><SvgIcon name="chevron-right" size={16} /></button>}
        </div>
      </div>
      <div className="rail-scroll" ref={scrollRef} tabIndex={0} onKeyDown={handleRailKeyDown} aria-label={`${rail.title} (use arrow keys to scroll)`}>
        {rail.items.map(item => {
          if (rail.kind === 'download') return <DownloadCard key={item.id} item={item as DownloadItem} />;
          const card = (
            <MediaCard
              key={item.id}
              item={item as MediaItem}
              showStatus={rail.kind !== 'foryou' && rail.kind !== 'shelf'}
              typeBadge={rail.kind === 'foryou' ? TYPE_LABEL[(item as MediaItem).type ?? ''] : undefined}
              progress={(item as MediaItem).watchProgress}
              to={(item as MediaItem & { href?: string }).href ?? detailPath(item as MediaItem)}
            />
          );
          const rank = (item as MediaItem).rank;
          if (why) return <div key={item.id} className="rail-why">{card}<WhyThis title={(item as MediaItem).title} load={() => why(item as MediaItem)} /></div>;
          return rank ? <RankedCard key={item.id} rank={rank}>{card}</RankedCard> : card;
        })}
      </div>
    </section>
  );
}

function DownloadCard({ item }: { item: DownloadItem }) {
  // Opens the title's page (Downloads when the title is not known): it was a focus stop that did nothing on OK or click.
  const to = item.mediaId && ['movie', 'series', 'artist'].includes(item.mediaType ?? '') ? detailPath({ id: item.mediaId, type: item.mediaType }) : '/downloads';
  return (
    <Link className="media-card-link" to={to} aria-label={`View ${item.title}`}>
      <article className="media-card">
        <div className="media-card-artwork media-card-download">
          {item.artwork?.poster ? (
            <img src={item.artwork!.poster} alt="" className="media-card-art-img" />
          ) : (
            <StatusPill status={item.status} />
          )}
        </div>
        <div className="media-card-info">
          <h3 className="media-card-title">{item.title}</h3>
          <p className="media-card-sub">
            {[item.year, item.size].filter(Boolean).join(' · ')}
          </p>
          {typeof item.progress === 'number' && (
            <div
              className="media-card-progress"
              role="progressbar"
              aria-valuenow={item.progress}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div style={{ width: `${item.progress}%` }} />
            </div>
          )}
        </div>
      </article>
    </Link>
  );
}