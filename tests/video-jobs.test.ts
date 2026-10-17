import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Jobs } from '../server/jobs';
import { FileStore, type StoredJob } from '../server/storage';
import { mockProviders } from './fixtures/providers';

describe('video job monitoring', () => {
  let store: FileStore;
  beforeEach(async () => { store = new FileStore(await mkdtemp(path.join(os.tmpdir(), 'video-monitor-'))); await store.init(); });
  afterEach(async () => {
    vi.useRealTimers();
    if (path.resolve(store.root).startsWith(path.join(os.tmpdir(), 'video-monitor-'))) await rm(store.root, { recursive: true, force: true });
  });
  function job(id: string): StoredJob {
    return { id, projectId: 'project', status: 'queued', requestId: `provider-${id}`, mode: 'live', model: 'seedance-test', guideAssetId: 'guide', referenceAssetIds: [], prompt: 'Test', duration: 5, resolution: '480p', createdAt: '2026-10-10T12:00:00Z', submittedAt: '2026-10-10T12:00:10Z', sourceSignature: 'scene', fingerprint: id };
  }
  it('persists queue position, stage timestamps and frozen failure duration without resubmitting', async () => {
    await store.put('jobs', 'timed', job('timed'));
    const provider = mockProviders(store);
    provider.submit = vi.fn();
    provider.poll = vi.fn().mockResolvedValueOnce({ status: 'queued', queuePosition: 0 }).mockResolvedValueOnce({ status: 'running' }).mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401 }));
    const jobs = new Jobs(store, provider);
    expect(await jobs.refresh('timed')).toMatchObject({ queuePosition: 0, lastCheckedAt: expect.any(String) });
    const running = await jobs.refresh('timed');
    expect(running.runningAt).toBeTruthy(); expect(running.queuePosition).toBeUndefined();
    const failed = await jobs.refresh('timed');
    expect(failed).toMatchObject({ status: 'failed', finishedAt: expect.any(String), runningAt: running.runningAt });
    expect(await jobs.refresh('timed')).toEqual(failed);
    expect(provider.submit).not.toHaveBeenCalled();
  });
  it('checks other jobs while a slow check is blocked, with at most four checks in flight', async () => {
    for (let i = 0; i < 6; i++) await store.put('jobs', `job-${i}`, job(`job-${i}`));
    const provider = mockProviders(store);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let active = 0, maximum = 0;
    const checked: string[] = [];
    provider.poll = vi.fn(async input => {
      active++; maximum = Math.max(maximum, active); checked.push(input.id);
      if (input.id === 'job-0') await blocked;
      active--;
      return { status: 'running' as const };
    });
    const jobs = new Jobs(store, provider);
    await jobs.tick();
    try {
      await vi.waitFor(async () => expect((await store.get<StoredJob>('jobs', 'job-3')).status).toBe('running'));
      await jobs.tick();
      await vi.waitFor(() => expect(new Set(checked).size).toBe(6));
      expect(maximum).toBeLessThanOrEqual(4);
      await vi.waitFor(async () => expect((await store.get<StoredJob>('jobs', 'job-5')).status).toBe('running'));
      await jobs.tick();
      await vi.waitFor(() => expect(checked.filter(id => id === 'job-1').length).toBeGreaterThan(1));
      expect(checked.filter(id => id === 'job-0')).toHaveLength(1);
    } finally {
      release();
      await vi.waitFor(async () => expect((await store.get<StoredJob>('jobs', 'job-0')).status).toBe('running'));
    }
  });
  it('preserves the first provider completion boundary across a failed download and retry', async () => {
    await store.put('jobs', 'download', { ...job('download'), status: 'running', runningAt: '2026-10-10T12:00:20Z' });
    const provider = mockProviders(store), completedAt = '2026-10-10T12:01:00Z';
    let calls = 0;
    provider.poll = async (input, onCompleted) => {
      await onCompleted?.(input.providerCompletedAt ?? completedAt);
      if (++calls === 1) throw new Error('Network download failed');
      return { status: 'completed', providerCompletedAt: input.providerCompletedAt, output: Buffer.from('test-video') };
    };
    const jobs = new Jobs(store, provider);
    const retryable = await jobs.refresh('download');
    expect(retryable).toMatchObject({ status: 'running', providerCompletedAt: completedAt });
    const completed = await jobs.refresh('download');
    expect(completed).toMatchObject({ status: 'completed', providerCompletedAt: completedAt, finishedAt: expect.any(String), outputAssetId: expect.any(String) });
  });
});
