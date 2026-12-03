import { useState } from 'react';
import type { RequestCandidate } from '../../lib/request-selection';
import { QualitySelect } from './QualitySelect';
import { SeasonModeSelect } from './SeasonModeSelect';
import type { SeasonMode } from '../../lib/api';
import { SvgIcon } from '../ui/SvgIcon';
import { useEscape } from '../../lib/useEscape';

const KIND: Record<string, string> = { movie: 'Movie', series: 'TV show', artist: 'Artist' };

export function CandidatePicker({ title, message, candidates, busy, initialQuality = '', onPick, onClose }: {
  title: string;
  message?: string;
  candidates: RequestCandidate[];
  busy: boolean;
  initialQuality?: string;
  onPick: (candidate: RequestCandidate, qualityProfile: string, seasonMode: SeasonMode | '') => void;
  onClose: () => void;
}) {
  const [quality, setQuality] = useState(initialQuality);
  const [seasonMode, setSeasonMode] = useState<SeasonMode | ''>('');
  useEscape(onClose);

  return (
    <div className="picker-backdrop" role="dialog" aria-modal="true" aria-label={`Choose the right match for ${title}`} onClick={onClose}>
      <div className="picker" onClick={e => e.stopPropagation()}>
        <div className="picker-head">
          <div>
            <h2 className="picker-title">Which "{title}"?</h2>
            <p className="picker-hint">{message ?? 'Several matches were found. Pick the exact one to request.'}</p>
          </div>
          <button type="button" className="picker-close" onClick={onClose} aria-label="Close"><SvgIcon name="close" size={16} /></button>
        </div>
        <div className="picker-list">
          {candidates.slice(0, 12).map((c, i) => (
            <div className="picker-item" key={`${c.provider}-${c.providerId}`}>
              <div className="picker-poster">
                {c.poster ? <img src={c.poster} alt="" loading="lazy" /> : <SvgIcon name={c.type === 'artist' ? 'mic' : c.type === 'series' ? 'tv' : 'film'} size={26} />}
              </div>
              <div className="picker-body">
                <div className="picker-line">
                  <strong>{c.title}</strong>
                  {c.year ? <span className="picker-year">{c.year}</span> : null}
                  {i === 0 && candidates.length > 1 && c.popularity ? <span className="picker-badge">Most popular</span> : null}
                </div>
                <span className="picker-meta">{KIND[c.type] ?? c.type} · {c.provider.toUpperCase()} #{c.providerId.slice(0, 8)}</span>
                {c.overview && <p className="picker-overview">{c.overview}</p>}
              </div>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onPick(c, quality, seasonMode)}>
                {busy ? '…' : 'Request'}
              </button>
            </div>
          ))}
        </div>
        {candidates[0] && (
          <div className="picker-foot">
            <span className="picker-hint">Quality is used for the title you pick.</span>
            <QualitySelect mediaType={candidates[0].type as 'movie' | 'series' | 'artist'} value={quality} onChange={setQuality} />
            {candidates[0].type === 'series' && <SeasonModeSelect value={seasonMode} onChange={setSeasonMode} />}
          </div>
        )}
      </div>
    </div>
  );
}
