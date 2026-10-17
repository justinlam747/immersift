import type { Job } from './api';

export function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function videoTimings(job: Job, now: number) {
  const terminal = job.status === 'completed' || job.status === 'failed';
  const end = terminal ? job.finishedAt : new Date(now).toISOString();
  function between(start?: string, finish?: string) {
    const milliseconds = Date.parse(finish ?? '') - Date.parse(start ?? '');
    return Number.isFinite(milliseconds) && milliseconds >= 0 ? formatDuration(milliseconds) : null;
  }
  return {
    total: between(job.createdAt, end),
    upload: between(job.createdAt, job.submittedAt ?? (job.status === 'preparing' ? end : undefined)),
    queue: between(job.submittedAt, job.runningAt ?? job.providerCompletedAt ?? (job.status === 'queued' ? end : undefined)),
    generation: between(job.runningAt, job.providerCompletedAt ?? (job.status === 'running' ? end : undefined)),
    download: between(job.providerCompletedAt, end),
  };
}
