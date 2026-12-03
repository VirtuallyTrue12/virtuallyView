import { useEffect, useState, useSyncExternalStore } from 'react';

/** Artwork for the wash behind a page: a fanart picture, a blurred poster, or music art blurred harder. */
export type Ambient = { src: string; kind: 'backdrop' | 'poster' | 'music' };

type WithArt = { type?: string; artwork?: { poster?: string; backdrop?: string } };

export function ambientOf(item?: WithArt): Ambient | undefined {
  const a = item?.artwork;
  if (item?.type === 'artist') return a?.poster ? { src: a.poster, kind: 'music' } : undefined;
  // A faded wash does not need TMDB's 4K original (about 2 MB); its 1280 wide copy is a tenth of that.
  if (a?.backdrop) return { src: a.backdrop.replace('/t/p/original/', '/t/p/w1280/'), kind: 'backdrop' };
  return a?.poster ? { src: a.poster, kind: 'poster' } : undefined;
}

// The title under the pointer or D-pad focus, fed by MediaCard. Only the backdrop on a page reads it.
let focused: Ambient | undefined;
const listeners = new Set<() => void>();
export function focusAmbient(item?: WithArt) {
  const next = ambientOf(item);
  if (next?.src === focused?.src) return;
  focused = next;
  listeners.forEach(l => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/**
 * Fixed, faded artwork behind the page, following the title in focus and falling back to `art`
 * (the page's first title). Two image layers crossfade; changes are debounced so sweeping along
 * a rail does not flicker.
 */
export function AmbientBackdrop({ art }: { art?: Ambient | undefined }) {
  const focus = useSyncExternalStore(subscribe, () => focused);
  const want = focus ?? art;
  const [target, setTarget] = useState<Ambient | undefined>();
  const [layers, setLayers] = useState<[Ambient?, Ambient?]>([]);
  const [front, setFront] = useState<0 | 1 | null>(null);

  useEffect(() => { focusAmbient(); return () => focusAmbient(); }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setTarget(want), target ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [want?.src, want?.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!target) { setLayers([]); setFront(null); return; }
    const showing = front === null ? undefined : layers[front];
    if (showing?.src === target.src) return;
    // Going back to the picture on the hidden layer needs no load, only the fade.
    const held = layers[0]?.src === target.src ? 0 : layers[1]?.src === target.src ? 1 : null;
    if (held !== null) { setFront(held); return; }
    // The new picture loads into the layer that is not showing, then fades in over the other.
    const back = front === 0 ? 1 : 0;
    setLayers(l => { const n: [Ambient?, Ambient?] = [l[0], l[1]]; n[back] = target; return n; });
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!layers[0] && !layers[1]) return null;
  return (
    <div className="ambient" aria-hidden="true" data-ambient-src={front === null ? '' : layers[front]?.src}>
      {([0, 1] as const).map(i => layers[i] && (
        <img key={i} className={`ambient-img ambient-img--${layers[i]!.kind}${front === i ? ' is-front' : ''}`} src={layers[i]!.src} alt="" onLoad={() => setFront(i)} />
      ))}
    </div>
  );
}
