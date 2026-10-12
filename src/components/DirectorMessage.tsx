import { useEffect, useState } from 'react';
import type { ChatMessage } from '../core/directorSession';
import { ReferenceThumbnails } from './DirectorReferences';

export default function DirectorMessage({ message }: { message: ChatMessage }) {
  const live = !!(message.pending || message.working);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [live, message.startedAt]);
  const elapsed = live && message.startedAt !== undefined ? Math.max(0, now - message.startedAt) : message.elapsedMs;
  return <div className={`director-message ${message.role}${live ? ' is-working' : ''}`} aria-busy={live}>
    <span>{message.role === 'assistant' ? 'Director' : 'You'}</span>
    <p className={live ? 'director-shine' : undefined}>{message.text}</p>
    {!!message.references?.length && <ReferenceThumbnails references={message.references} />}
    {message.role === 'assistant' && (message.stage || elapsed !== undefined) && <div className="director-response-meta">
      <span>{message.stage}</span>
      {elapsed !== undefined && <time aria-label="Response elapsed time" aria-live="off">{(elapsed / 1000).toFixed(1)}s</time>}
    </div>}
  </div>;
}
