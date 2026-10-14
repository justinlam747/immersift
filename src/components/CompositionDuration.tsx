import { COMPOSITION_DURATIONS } from '../core/composition';
import { studio } from '../core/store';

export default function CompositionDuration({ duration, disabled = false }: { duration: number; disabled?: boolean }) {
  return <label className="duration-label">Duration<select aria-label="Composition duration" value={duration} disabled={disabled} onChange={event => studio.duration(Number(event.target.value))}>
    {!COMPOSITION_DURATIONS.includes(duration) && <option value={duration}>{duration} s</option>}
    {COMPOSITION_DURATIONS.map(value => <option key={value} value={value}>{value} s</option>)}
  </select></label>;
}
