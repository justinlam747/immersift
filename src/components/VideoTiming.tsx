import { useEffect, useState } from 'react';
import type { Job } from '../core/api';
import { videoTimings } from '../core/videoTiming';

export default function VideoTiming({ job }: { job: Job }) {
  const [now, setNow] = useState(Date.now);
  const pending = job.status !== 'completed' && job.status !== 'failed';
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  const timing = videoTimings(job, now);
  const lastChecked = Date.parse(job.lastCheckedAt ?? '');
  return <div className="output-note" aria-label="Video timing">
    {!pending && <p>Total time: {timing.total ?? 'Not recorded'}</p>}
    {job.status === 'queued' && job.queuePosition !== undefined && <p>Provider queue position: {job.queuePosition + 1}</p>}
    <details><summary>Timing details</summary>
      <p>Upload & submission: {timing.upload ?? 'Not recorded'} · Queue: {timing.queue ?? 'Not recorded'} · Generation: {timing.generation ?? 'Not recorded'} · Download & save: {timing.download ?? 'Not recorded'}</p>
      <p>Stage times are observed during status checks; queue and generation boundaries are approximate.</p>
      {job.lastCheckedAt && <p>Last successful provider check: <time dateTime={job.lastCheckedAt}>{new Date(job.lastCheckedAt).toLocaleTimeString()}</time></p>}
      {job.requestId && <p>Provider request: {job.requestId}</p>}
    </details>
    {pending && Number.isFinite(lastChecked) && now - lastChecked > 30_000 && <p>Status checks are delayed. Your video may still be generating; keep this request instead of submitting again.</p>}
  </div>;
}
