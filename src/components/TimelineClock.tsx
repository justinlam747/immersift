import { studio, useStudio } from '../core/store';

export function TimelineTimecode({ duration, offset = 0, compact = false }: { duration: number; offset?: number; compact?: boolean }) {
  const time = useStudio(value => value.time);
  const relative = Math.max(0, Math.min(duration, time - offset));
  return <output className={compact ? undefined : 'timecode'} aria-label="Current time" aria-live="off">{relative.toFixed(2)}{compact ? ` / ${duration.toFixed(2)} s` : <span> / {duration.toFixed(2)} s</span>}</output>;
}

export function TimelinePlayhead({ duration, offset = 0 }: { duration: number; offset?: number }) {
  const time = useStudio(value => value.time);
  const relative = Math.max(0, Math.min(duration, time - offset));
  return <div className="playhead-area"><div className="playhead" style={{ left: `${relative / duration * 100}%` }}><span /></div><input className="scrubber" type="range" aria-label="Timeline playhead" min="0" max={duration} step={1 / 30} value={relative} onChange={event => studio.seek(offset + Number(event.target.value))} /></div>;
}
