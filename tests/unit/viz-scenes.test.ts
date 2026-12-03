import { describe, expect, it, vi } from 'vitest';
import { SCENE_LIST, type Frame, type Variant } from '../../apps/web/src/components/music/viz-scenes';

const NEW = ['mirror', 'skyline', 'helix', 'lasers', 'swarm', 'lava', 'glass', 'nebula', 'hyperspace', 'chrome'];

// A canvas that accepts every call, so a scene's drawing code runs end to end without a browser.
const noop: any = new Proxy(function () { /* any call */ }, { get: (_t, k) => (k === 'addColorStop' ? () => undefined : noop), apply: () => noop, set: () => true });
const FakePath2D = function () { return noop; } as unknown;
vi.stubGlobal('Path2D', FakePath2D);

function frame(variant: Variant, level: number, beat: boolean, t: number): Frame {
  const f: Frame = {
    ctx: noop, w: 640, h: 360, dpr: 1, variant, t, step: 1, freq: new Uint8Array(1024).fill(level * 255), wave: new Uint8Array(1024).fill(128),
    bass: level, mids: level, treble: level, level, hue: 200, beat, tint: [196, 92, 64],
    band: () => level, ring: () => level
  };
  return f;
}

describe('visualizer scene list', () => {
  it('has unique ids and names, and every new scene is listed', () => {
    const ids = SCENE_LIST.map(s => s.id), names = SCENE_LIST.map(s => s.name);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
    for (const id of NEW) expect(ids).toContain(id);
    expect(NEW.filter(id => SCENE_LIST.find(s => s.id === id)?.gl).length).toBeGreaterThanOrEqual(4);
    expect(NEW.filter(id => SCENE_LIST.find(s => s.id === id)?.draw).length).toBeGreaterThanOrEqual(4);
  });

  it('draws every 2D scene on loud, quiet and beat input in every size', () => {
    for (const scene of SCENE_LIST.filter(s => NEW.includes(s.id) && s.draw)) {
      for (const variant of ['full', 'strip', 'tile'] as const) {
        const state = scene.setup?.(frame(variant, 0, false, 0));
        for (let t = 0; t < 30; t++) {
          const [level, beat] = t % 10 === 0 ? [1, true] : t < 15 ? [0, false] : [0.6, false];
          expect(() => scene.draw!(frame(variant, level, beat, t), state as never), `${scene.id} ${variant}`).not.toThrow();
        }
      }
    }
  });

  it('gives every GPU scene a shader and sane uniforms', () => {
    for (const scene of SCENE_LIST.filter(s => NEW.includes(s.id) && s.gl)) {
      expect(scene.gl!.frag).toContain('vec3 shade(vec2 p)');
      const state = scene.gl!.setup?.();
      const out = scene.gl!.uniforms?.({ width: 640, height: 360, time: 3, bass: 1, mids: 1, treble: 1, level: 1, beat: 1, hue: 100, tint: [1, 2, 3], spectrum: new Uint8Array(128).fill(200), aa: 1 }, state as never) ?? {};
      for (const v of Object.values(out)) expect([v].flat().every(Number.isFinite)).toBe(true);
    }
  });
});
