import { useEffect, useState } from 'react';
import { Clock3, LoaderCircle } from 'lucide-react';
import type { DirectorSession } from '../core/directorSession';

const stages = {
  environment: 'Generating the filming environment',
  'object-concept': 'Generating the object image',
  'object-mesh': 'Building the 3D object',
  character: 'Generating the character',
  rig: 'Rigging the character',
  motion: 'Generating the performance',
};

export default function DirectorProgress({ state, onCheck }: { state: ReturnType<DirectorSession['get']>; onCheck: () => void }) {
  const [now, setNow] = useState(Date.now);
  const running = state.execution?.status === 'running';
  const visible = state.busy || running;
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  if (!visible) return null;
  const preparation = state.execution?.preparation;
  const paused = !state.busy && (state.progressPaused || now - (state.progressCheckedAt ?? now) > 15000);
  const startedAt = state.busy ? state.operation?.startedAt : state.executionStartedAt;
  const seconds = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const label = state.busy ? state.operation?.label ?? 'Working on your request' : paused ? 'Waiting for a status update' : preparation ? stages[preparation.stage] : 'Preparing your changes';
  return <section className="director-progress" aria-label="Director progress">
    <div className="director-progress-heading"><span role="status">{paused ? <Clock3 size={15} /> : <LoaderCircle size={15} />}{label}</span><time aria-label="Elapsed tracking time" aria-live="off">{elapsed}</time></div>
    <p>{state.busy ? seconds >= 20 ? 'Still waiting for the server response. This is taking longer than usual.' : 'Your request is with Director. Waiting for the server response.' : paused ? 'Progress cannot be confirmed right now. Check again to reconnect.' : preparation ? `Action ${preparation.actionIndex + 1} of ${state.execution!.proposal.actions.length}. You can keep editing while assets are prepared.` : 'Waiting for the next preparation stage. You can keep editing.'}</p>
    {paused && <button type="button" onClick={onCheck}>Check progress again</button>}
  </section>;
}
