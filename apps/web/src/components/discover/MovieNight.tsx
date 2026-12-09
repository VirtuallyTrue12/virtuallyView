import { useCallback, useState } from 'react';
import { Dialog } from '../ui/Dialog';
import { SvgIcon } from '../ui/SvgIcon';
import { MediaRail } from '../media/MediaRail';
import { ProfileBadge } from '../profiles/ProfileBadge';
import { api, type MovieNight as Night, type ProfileSummary } from '../../lib/api';
import '../profiles/profiles.css';
import '../../pages/Discover.css';

/** Movie night: pick two or more profiles of the household and see what suits all of them, in the library and to request. */
export function MovieNight({ kind }: { kind: 'movie' | 'series' }) {
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<ProfileSummary[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [night, setNight] = useState<Night | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = () => {
    setOpen(true);
    setNight(null);
    setError(null);
    api.profiles().then(r => {
      setProfiles(r.profiles);
      setPicked(p => (p.length ? p : r.currentId ? [r.currentId] : []));
    }).catch(err => setError((err as Error).message));
  };

  // The profiles arrive after the dialog opens, so the first one takes the focus when it appears (a remote starts there).
  const focusFirst = useCallback((el: HTMLButtonElement | null) => el?.focus({ preventScroll: true }), []);

  const toggle = (id: string) => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]));
  const go = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    api.movieNight(kind, picked).then(setNight).catch(err => setError((err as Error).message)).finally(() => setBusy(false));
  };

  // A Kids profile cannot reach Discover, so it has no Movie night either.
  if (document.documentElement.classList.contains('kids')) return null;
  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={show} aria-label="Movie night"><SvgIcon name="users" size={17} /> <span className="btn-label">Movie night</span></button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Movie night" wide>
        <div className="mn">
          <p className="mn-help">Who is watching? Titles are picked so everyone is happy, not just one person. Kids profiles only get titles that suit them.</p>
          <div className="mn-people" role="group" aria-label="Profiles watching">
            {(profiles ?? []).map((p, i) => (
              <button key={p.id} type="button" className="mn-person" aria-pressed={picked.includes(p.id)} onClick={() => toggle(p.id)} {...(i === 0 ? { ref: focusFirst, 'data-autofocus': true } : {})}>
                <ProfileBadge name={p.name} avatar={p.avatar} size="large" />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-primary" onClick={go} disabled={picked.length < 2} aria-busy={busy}>{busy ? 'Picking…' : 'Show picks'}</button>
          {picked.length < 2 && <p className="mn-help">Pick at least two profiles.</p>}
          {error && <p role="alert">{error}</p>}
          {night?.notice && <p className="discover-notice" role="status">{night.notice}</p>}
          {night && night.library.length === 0 && night.request.length === 0 && <p role="status">Nothing suits everyone yet.</p>}
          {night && <MediaRail rail={{ id: 'mn-library', title: 'In your library', items: night.library, kind: 'shelf' }} />}
          {night && <MediaRail rail={{ id: 'mn-request', title: 'To request', items: night.request, kind: 'shelf' }} />}
        </div>
      </Dialog>
    </>
  );
}
