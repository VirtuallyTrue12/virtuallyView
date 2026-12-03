import type { Features } from './taste.js';

// "Tune my suggestions": three sliders per profile, each from -1 to 1 where 0 is today's ranking exactly.
// Pure: discover-rank.ts and media-shelves.ts apply these numbers; tuning-store.ts keeps them.

export interface Tuning {
  /** -1 newer, +1 classics. */
  era: number;
  /** -1 languages this profile already watches, +1 more from around the world. */
  region: number;
  /** -1 popular, +1 hidden gems (well rated, less popular). */
  gems: number;
}

export const NO_TUNING: Tuning = { era: 0, region: 0, gems: 0 };
export const isUntuned = (t: Tuning): boolean => t.era === 0 && t.region === 0 && t.gems === 0;

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** Anything from a request body or the database, made a valid tuning (steps of 0.05, missing values 0). */
export function toTuning(raw: unknown): Tuning {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const one = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(clamp(v, -1, 1) * 20) / 20 || 0 : 0);
  return { era: one(r.era), region: one(r.region), gems: one(r.gems) };
}

// How much each slider can move a score (scores run roughly 0 to 1).
const ERA_WEIGHT = 0.25;
const REGION_WEIGHT = 0.15;
/** Years from "new" to "classic": a film this many years old counts as fully classic. */
const ERA_SPAN = 40;

/** The language this profile watches most, from the `l:` entries of its taste; English when it has none. */
export function homeLanguage(taste: Features): string {
  let best = 'english';
  let weight = 0;
  for (const [k, v] of taste) if (k.startsWith('l:') && v > weight) { best = k.slice(2); weight = v; }
  return best;
}

/** What the Newer/Classics and Home/World sliders add to (or take from) a title's score. Zero when both are centred. */
export function tuningBonus(t: Tuning, c: { year?: number; language?: string }, home: string, thisYear = new Date().getFullYear()): number {
  let bonus = 0;
  // Age maps to -1 (this year) .. +1 (ERA_SPAN years or more).
  if (t.era && c.year) bonus += t.era * clamp((2 * (thisYear - c.year)) / ERA_SPAN - 1, -1, 1) * ERA_WEIGHT;
  if (t.region && c.language) bonus += t.region * (c.language.toLowerCase() === home ? -1 : 1) * REGION_WEIGHT;
  return bonus;
}

/** Weights of the taste/quality blend and of popularity inside quality. Defaults: 0.6 taste, 0.4 quality, 0.4 popularity. */
export function blendWeights(t: Tuning): { taste: number; popularity: number } {
  return { taste: 0.6 + 0.15 * t.gems, popularity: 0.4 + 0.3 * Math.max(0, -t.gems) };
}

/** Popularity as the ranking sees it: as is, or turned over toward less popular titles when leaning to hidden gems. */
export const popularityTerm = (popularity: number, t: Tuning): number => (t.gems > 0 ? (1 - t.gems) * popularity + t.gems * (1 - popularity) : popularity);
