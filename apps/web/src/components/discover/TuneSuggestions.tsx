import { useEffect, useRef, useState } from 'react';
import { Section } from '../ui/Page';
import { api, type TasteTuning } from '../../lib/api';
import '../../pages/Discover.css';

const SLIDERS: Array<{ key: keyof TasteTuning; label: string; low: string; high: string }> = [
  { key: 'era', label: 'Newer or classics', low: 'Newer', high: 'Classics' },
  { key: 'region', label: 'Languages', low: "More from my country's languages", high: 'More from around the world' },
  { key: 'gems', label: 'Popular or hidden gems', low: 'Popular', high: 'Hidden gems' }
];

/** Tune my suggestions: three sliders for this profile, saved a moment after they stop moving, and a Reset. */
export function TuneSuggestions() {
  const [tuning, setTuning] = useState<TasteTuning | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number>();

  useEffect(() => {
    api.tasteTuning().then(setTuning).catch(err => setError((err as Error).message));
    return () => window.clearTimeout(timer.current);
  }, []);

  const move = (key: keyof TasteTuning, value: number) => {
    if (!tuning) return;
    const next = { ...tuning, [key]: value };
    setTuning(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { api.saveTasteTuning(next).catch(err => setError((err as Error).message)); }, 400);
  };

  const reset = () => {
    window.clearTimeout(timer.current);
    api.resetTasteTuning().then(setTuning).catch(err => setError((err as Error).message));
  };

  return (
    <Section title="Tune my suggestions" help="Nudge what Discover and your For you rows pick for this profile. The middle is the default."
      aside={<button type="button" className="btn btn-secondary btn-sm" onClick={reset} disabled={!tuning}>Reset</button>}>
      {error && <p role="alert">{error}</p>}
      {tuning && (
        <div className="tune">
          {SLIDERS.map(s => (
            <label key={s.key} className="tune-row">
              <span className="tune-ends"><span>{s.low}</span><span>{s.high}</span></span>
              <input type="range" min={-1} max={1} step={0.05} value={tuning[s.key]} aria-label={s.label} onChange={e => move(s.key, Number(e.target.value))} />
            </label>
          ))}
        </div>
      )}
    </Section>
  );
}
