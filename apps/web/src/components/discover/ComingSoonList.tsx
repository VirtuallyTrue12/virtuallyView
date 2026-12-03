import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AmbientBackdrop, ambientOf } from '../media/AmbientBackdrop';
import { LoadError, SkeletonList } from '../home/Skeletons';
import { EmptyState } from '../ui/Page';
import { SvgIcon } from '../ui/SvgIcon';
import { toast } from '../ui/Toast';
import { api, type ComingItem, type ComingSoon } from '../../lib/api';

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const idOf = (item: ComingItem) => item.id.split(':')[1] ?? '';

/** The Coming soon tab: what is about to come out, by week, with Notify me (saves to My list, requested on release). */
export function ComingSoonList() {
  const [data, setData] = useState<ComingSoon | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    api.comingSoon().then(r => { if (live) setData(r); }).catch(err => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [reload]);

  const setSaved = (id: string, saved: boolean) =>
    setData(d => d && { ...d, groups: d.groups.map(g => ({ ...g, items: g.items.map(i => (i.id === id ? { ...i, saved } : i)) })) });

  const toggle = async (item: ComingItem) => {
    setBusy(item.id);
    try {
      if (item.saved) {
        await api.discoverUnsave(item.type, idOf(item));
        toast(`Removed from My list: ${item.title}`);
      } else {
        await api.discoverSave(item.type, idOf(item));
        toast(`Saved to My list: ${item.title} is requested for you when it is out.`);
      }
      setSaved(item.id, !item.saved);
    } catch (err) { toast((err as Error).message, { tone: 'err' }); }
    setBusy(null);
  };

  if (error) return <LoadError what="Coming soon" message={error} onRetry={() => setReload(n => n + 1)} />;
  if (!data) return <SkeletonList />;
  return (
    <>
      <AmbientBackdrop art={ambientOf(data.groups[0]?.items[0])} />
      {data.notice && <p className="discover-notice" role="status">{data.notice}</p>}
      {data.groups.length === 0 && !data.notice && <EmptyState icon="calendar" title="Nothing coming soon" text="Nothing you would probably like comes out in the next 90 days." />}
      {data.groups.map(g => (
        <section key={g.id} className="soon-group" aria-label={g.title}>
          <h2 className="rail-title">{g.title}</h2>
          <ul className="soon-list">
            {g.items.map(item => (
              <li key={item.id} className="soon-item">
                <Link to={item.href} className="soon-poster" aria-label={`${item.title}, details`} tabIndex={-1}>
                  {item.artwork.poster ? <img src={item.artwork.poster} alt="" loading="lazy" /> : <span aria-hidden="true" />}
                </Link>
                <div className="soon-text">
                  <Link to={item.href} className="soon-title">{item.title}{item.year ? <small> {item.year}</small> : null}</Link>
                  <span className="soon-when"><time dateTime={item.date}>{dayLabel(item.date)}</time> · {item.what}</span>
                </div>
                {item.inLibrary
                  ? <span className="soon-lib"><SvgIcon name="check" size={14} /> In your library</span>
                  : (
                    <button type="button" className={`btn btn-sm ${item.saved ? 'btn-secondary' : 'btn-primary'}`} onClick={() => void toggle(item)} disabled={busy === item.id} aria-pressed={item.saved} aria-label={`${item.saved ? 'Remove from My list' : 'Notify me about'} ${item.title}`}>
                      <SvgIcon name={item.saved ? 'check' : 'bell'} size={14} /> {item.saved ? 'On My list' : 'Notify me'}
                    </button>
                  )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
