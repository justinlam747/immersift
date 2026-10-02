import { useEffect, useState } from 'react';
import { Clock3, LoaderCircle } from 'lucide-react';
import './progress.css';

export default function ProgressStatus({ label, startedAt, paused = false, timeLabel = 'Elapsed time' }: {
  label: string; startedAt?: string | number; paused?: boolean; timeLabel?: string;
}) {
  const [mountedAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);
  const timestamp = typeof startedAt === 'string' ? Date.parse(startedAt) : startedAt;
  const start = timestamp !== undefined && Number.isFinite(timestamp) ? timestamp : mountedAt;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return <div className="progress-status">
    {paused ? <Clock3 size={16} aria-hidden="true" /> : <LoaderCircle size={16} aria-hidden="true" />}
    <div className="progress-status-content"><span role="status">{label}</span><time aria-label={timeLabel} aria-live="off">{elapsed} elapsed</time></div>
  </div>;
}
