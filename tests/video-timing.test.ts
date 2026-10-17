import { describe, expect, it } from 'vitest';
import { videoTimings } from '../src/core/videoTiming';
import type { Job } from '../src/core/api';

const start = Date.parse('2026-10-10T12:00:00Z');
const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
const job: Job = { id: 'timing', projectId: 'project', status: 'queued', mode: 'live', guideAssetId: 'guide', referenceAssetIds: [], prompt: 'Test', duration: 5, resolution: '480p', createdAt: at(0), submittedAt: at(10) };

describe('video timing', () => {
  it('keeps elapsed time and stage boundaries across polls and freezes completed timings', () => {
    expect(videoTimings(job, start + 70_000)).toMatchObject({ total: '1m 10s', upload: '10s', queue: '1m 0s', generation: null });
    const completed = { ...job, status: 'completed' as const, runningAt: at(40), providerCompletedAt: at(160), finishedAt: at(165) };
    expect(videoTimings(completed, start + 900_000)).toEqual({ total: '2m 45s', upload: '10s', queue: '30s', generation: '2m 0s', download: '5s' });
  });
  it('does not fabricate historical, skipped, failed or invalid timings', () => {
    expect(videoTimings({ ...job, status: 'completed', submittedAt: undefined }, start + 900_000)).toEqual({ total: null, upload: null, queue: null, generation: null, download: null });
    expect(videoTimings({ ...job, status: 'completed', providerCompletedAt: at(60), finishedAt: at(65) }, start)).toMatchObject({ queue: '50s', generation: null });
    expect(videoTimings({ ...job, status: 'failed', finishedAt: at(20) }, start + 900_000)).toMatchObject({ total: '20s', queue: null });
    expect(videoTimings({ ...job, submittedAt: 'invalid' }, start)).toMatchObject({ upload: null, queue: null });
  });
});
