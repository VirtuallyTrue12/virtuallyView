import type { SeasonMode } from '../../lib/api';

/**
 * Shows only: fetch every season at once, or season 1 first and each next season as it is watched.
 * Empty means the server's default (season by season from 3 seasons up); `seasons`, when known, says which that is.
 */
export function SeasonModeSelect({ value, onChange, seasons, compact = false }: { value: SeasonMode | ''; onChange: (value: SeasonMode | '') => void; seasons?: number; compact?: boolean }) {
  const fallback = seasons === undefined ? '' : seasons >= 3 ? ' (season by season)' : ' (whole show)';
  return (
    <label className={`quality-select${compact ? ' quality-select--compact' : ''}`}>
      <span>Download</span>
      <select className="settings-input" value={value} onChange={e => onChange(e.target.value as SeasonMode | '')} aria-label="Download the whole show or season by season">
        <option value="">Default{fallback}</option>
        <option value="whole">Whole show</option>
        <option value="season-by-season">Season by season</option>
      </select>
    </label>
  );
}
