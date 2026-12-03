import { useEffect, useState } from 'react';
import './Discover.css';
import { AmbientBackdrop, ambientOf } from '../components/media/AmbientBackdrop';
import { MediaRail } from '../components/media/MediaRail';
import { LoadError, SkeletonGrid } from '../components/home/Skeletons';
import { EmptyState, PageHeader, Seg } from '../components/ui/Page';
import { ComingSoonList } from '../components/discover/ComingSoonList';
import { MovieNight } from '../components/discover/MovieNight';
import { api, DISCOVER_CHANGED, type DiscoverKind, type DiscoverRows } from '../lib/api';

type Tab = DiscoverKind | 'soon';

const TABS: Array<{ value: Tab; label: string }> = [{ value: 'movie', label: 'Movies' }, { value: 'series', label: 'TV shows' }, { value: 'artist', label: 'Music' }, { value: 'soon', label: 'Coming soon' }];
const KEY = 'vv-discover-tab';

const remembered = (viewer: string): Tab | null => {
  try { const v = localStorage.getItem(`${KEY}:${viewer}`); return TABS.some(t => t.value === v) ? v as Tab : null; } catch { return null; }
};

export default function Discover() {
  const [viewer, setViewer] = useState('');
  // The first load waits for the remembered tab, so the wrong tab is never fetched first.
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('movie');
  const [data, setData] = useState<DiscoverRows | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    api.authStatus().then(st => {
      const id = st.user?.id ?? '';
      setViewer(id);
      const saved = remembered(id);
      if (saved) setTab(saved);
    }).catch(() => undefined).finally(() => setReady(true));
  }, []);

  const choose = (next: Tab) => {
    setTab(next);
    try { localStorage.setItem(`${KEY}:${viewer}`, next); } catch { /* the tab is just not remembered */ }
  };

  useEffect(() => {
    const again = () => setReload(n => n + 1);
    window.addEventListener(DISCOVER_CHANGED, again);
    return () => window.removeEventListener(DISCOVER_CHANGED, again);
  }, []);

  useEffect(() => {
    if (!ready || tab === 'soon') return;
    let live = true;
    setError(null);
    setData(null);
    api.discover(tab).then(r => { if (live) setData(r); }).catch(err => { if (live) { setData(null); setError(err.message); } });
    return () => { live = false; };
  }, [ready, tab, reload]);

  const loading = tab !== 'soon' && !data && !error;
  return (
    <main className="page browse-library discover">
      <AmbientBackdrop art={tab === 'soon' ? undefined : ambientOf(data?.rows[0]?.items[0])} />
      <PageHeader title="Discover" sub="Titles that are not in your library yet, picked for this profile" actions={tab === 'movie' || tab === 'series' ? <MovieNight kind={tab} /> : undefined} />
      <Seg<Tab> label="What to discover" value={tab} onChange={choose} options={TABS} />
      {ready && tab === 'soon' && <ComingSoonList />}
      {loading && <SkeletonGrid />}
      {tab !== 'soon' && error && <LoadError what="Discover" message={error} onRetry={() => setReload(n => n + 1)} />}
      {tab !== 'soon' && data?.notice && <p className="discover-notice" role="status">{data.notice}</p>}
      {tab !== 'soon' && data && data.rows.length === 0 && !data.notice && <EmptyState icon="sparkle" title="Nothing to suggest yet" text="Everything on offer is already in your library, requested or hidden." />}
      {tab !== 'soon' && data?.rows.map(r => <MediaRail key={`${tab}-${r.id}`} rail={{ id: r.id, title: r.title, items: r.items, kind: 'shelf' }} />)}
    </main>
  );
}
