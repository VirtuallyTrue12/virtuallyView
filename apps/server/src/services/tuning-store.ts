import { get, run } from '../db/app-db.js';
import { NO_TUNING, toTuning, type Tuning } from './taste-tuning.js';
import { currentUserId } from './user-context.js';

/** The current profile's Tune my suggestions sliders (centred when never moved). */
export function getTuning(userId = currentUserId()): Tuning {
  const row = get<Tuning>('SELECT era, region, gems FROM taste_tuning WHERE user_id = ?', userId);
  return row ? toTuning(row) : NO_TUNING;
}

export function setTuning(raw: unknown): Tuning {
  const t = toTuning(raw);
  run('INSERT OR REPLACE INTO taste_tuning (user_id, era, region, gems) VALUES (?, ?, ?, ?)', currentUserId(), t.era, t.region, t.gems);
  return t;
}

export const resetTuning = (): void => { run('DELETE FROM taste_tuning WHERE user_id = ?', currentUserId()); };
