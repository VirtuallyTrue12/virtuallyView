import { useState } from 'react';
import { Dialog } from '../ui/Dialog';
import type { WhyThis as Why } from '../../lib/api';

/** A "Why this?" link that opens a small sheet: the reason, what matched, where it came from and taste against popularity. */
export function WhyThis({ title, load, className = 'btn btn-ghost btn-sm' }: { title: string; load: () => Promise<Why>; className?: string }) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<Why | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = () => {
    setOpen(true);
    setWhy(null);
    setError(null);
    load().then(setWhy).catch(err => setError((err as Error).message));
  };

  return (
    <>
      <button type="button" className={className} onClick={show} aria-label={`Why this? ${title}`}>Why this?</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Why this?">
        <div className="why-sheet">
          {error && <p role="alert">{error}</p>}
          {!error && !why && <p role="status">Working it out…</p>}
          {why && (
            <>
              <p className="why-reason">{why.reason}</p>
              {why.matched.length > 0 && (
                <section aria-label="What matched">
                  <h3>What matched</h3>
                  <ul className="why-chips">{why.matched.map(m => <li key={m}>{m}</li>)}</ul>
                </section>
              )}
              {why.from.length > 0 && (
                <section aria-label="Where it came from">
                  <h3>From what you watched</h3>
                  <p>{why.from.join(', ')}</p>
                </section>
              )}
              <section aria-label="Taste or popularity">
                <h3>Your taste or what is popular</h3>
                <div className="why-bar" role="img" aria-label={`${why.tastePct} percent your taste, ${why.popularityPct} percent popularity and ratings`}>
                  <span style={{ width: `${why.tastePct}%` }} />
                </div>
                <p className="why-split"><strong>{why.tastePct}%</strong> your taste · <strong>{why.popularityPct}%</strong> how well liked and popular it is</p>
              </section>
            </>
          )}
        </div>
      </Dialog>
    </>
  );
}
