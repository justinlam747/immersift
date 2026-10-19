import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileStore } from '../server/storage';
import { backfillUsageHistory, falRequestHistory, savedJobHistory, usageHistory } from '../server/usageHistory';
import { ApiUsageStore } from '../server/apiUsage';
import { CHARACTER_PIPELINE } from '../src/core/characterGeneration';

const dirs: string[] = [], now = new Date('2026-10-19T12:00:00Z'), from = '2026-09-20T00:00:00.000Z';
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function store() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'immersift-history-')); dirs.push(root);
  const result = new FileStore(root); await result.init(); return result;
}
const page = (count: number, cursor: string | null = null) => ({ time_series: [{ bucket: '2026-10-01T00:00:00Z', results: [{ endpoint_id: 'fal-ai/hunyuan-motion', request_count: count }] }], has_more: !!cursor, next_cursor: cursor });
describe('historical request recovery', () => {
  it('counts only confirmed outputs and provider acknowledgments in the requested period', async () => {
    const files = await store(), createdAt = '2026-10-01T12:00:00Z';
    await files.put('jobs', 'video', { id: 'video', createdAt, model: 'bytedance/seedance-2.0/reference-to-video', requestId: 'ack' });
    await files.put('jobs', 'duplicate', { id: 'duplicate', createdAt, model: 'bytedance/seedance-2.0/reference-to-video', requestId: 'ack' });
    await files.put('jobs', 'unsubmitted', { id: 'unsubmitted', createdAt, status: 'failed' });
    await files.put('image-jobs', 'image', { id: 'image', createdAt, assetIds: ['a', 'b'], status: 'failed', prompt: 'private prompt' });
    await files.put('image-jobs', 'old', { id: 'old', createdAt: '2026-09-19T23:59:59Z', assetId: 'a' });
    await files.put('image-jobs', 'future', { id: 'future', createdAt: now.toISOString(), assetId: 'a' });
    await files.put('object-jobs', 'manual-image', { id: 'manual-image', createdAt, stage: 'image', sourceAssetId: 'uploaded' });
    await files.put('object-jobs', 'mesh', { id: 'mesh', createdAt, stage: 'mesh', modelAssetId: 'model' });
    await files.put('character-jobs', 'character', { id: 'character', createdAt, pipeline: CHARACTER_PIPELINE, taskIds: { generate: 'generate-ack', optimize: 'optimize-ack', rig: 'rig-ack' } });
    await files.put('environments', 'world', { id: 'world', createdAt, operationId: 'world-ack' });
    const { rows } = await savedJobHistory(files, from, now.toISOString());
    expect(rows.reduce((n, row) => n + row.requests, 0)).toBe(8);
    expect(rows.find(row => row.provider === 'gemini')?.requests).toBe(2);
    expect(rows.filter(row => row.provider === 'tripo')).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/private prompt|generate-ack|world-ack/);
  });
  it('attributes paired Flux jobs conservatively and preserves Gemini last-frame evidence', async () => {
    const files = await store();
    await files.put('image-jobs', 'paired', { id: 'paired', createdAt: '2026-10-01T12:00:00Z', provider: 'flux', paired: true, assetIds: ['first', 'last', 'another', 'another-last'], imagePairs: { first: 'last', another: 'another-last' } });
    const { rows } = await savedJobHistory(files, from, now.toISOString());
    expect(rows.find(row => row.provider === 'fal')?.requests).toBe(1);
    expect(rows.find(row => row.provider === 'gemini')?.requests).toBe(2);
  });
  it('paginates exact provider analytics using explicit dates without requesting payloads', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(page(3, 'next')))).mockResolvedValueOnce(new Response(JSON.stringify(page(2))));
    const rows = await falRequestHistory('private-key', ['fal-ai/hunyuan-motion'], from, now.toISOString(), fetcher);
    expect(rows.reduce((n, row) => n + row.requests, 0)).toBe(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1];
    expect(url.searchParams.get('start')).toBe(from); expect(url.searchParams.get('end')).toBe(now.toISOString());
    expect(url.searchParams.get('cursor')).toBe('next'); expect(url.searchParams.get('bound_to_timeframe')).toBe('false');
    expect(url.searchParams.get('expand')).not.toContain('payloads'); expect(init.headers.Authorization).toBe('Key private-key');
  });
  it('rejects incomplete pagination and malformed analytics instead of claiming complete provider coverage', async () => {
    const repeated = vi.fn().mockImplementation(async () => new Response(JSON.stringify(page(3, 'same-cursor'))));
    await expect(falRequestHistory('key', ['fal-ai/hunyuan-motion'], from, now.toISOString(), repeated)).rejects.toThrow('pagination');
    await expect(falRequestHistory('key', ['fal-ai/hunyuan-motion'], from, now.toISOString(), vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...page(-1) }))))).rejects.toThrow();
  });
  it('replaces local fal confirmations with provider counts and reruns without changing measured telemetry', async () => {
    const files = await store(), usage = new ApiUsageStore(files, () => now); await usage.init();
    await usage.record({ provider: 'gemini', model: 'current', operation: 'generation' }, 200, 40);
    await files.put('motion-jobs', 'motion', { id: 'motion', createdAt: '2026-10-01T00:00:00Z', animation: {}, model: 'fal-ai/hunyuan-motion' });
    await files.put('image-jobs', 'image', { id: 'image', createdAt: '2026-10-18T00:00:00Z', assetId: 'image' });
    const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify(page(85))));
    for (let attempt = 0; attempt < 2; attempt++) {
      await backfillUsageHistory(files, { now, falKey: 'private-key', fetcher });
      expect((await usageHistory(files, 30, now))?.requests).toBe(86);
    }
    expect((await usageHistory(files, 7, now))?.requests).toBe(1);
    expect((await usageHistory(files, 1, now))?.requests).toBe(0);
    expect(usage.snapshot(30).totals.requests).toBe(1);
    const restored = new ApiUsageStore(files, () => now); await restored.init();
    expect(restored.snapshot(30).totals.requests).toBe(1);
    expect((await usageHistory(files, 30, now))?.sources.find(source => source.provider === 'supabase')?.source).toBe('unavailable');
    expect(await readFile(files.file('api-usage', 'history'), 'utf8')).not.toContain('private-key');
  });
  it('falls back to a labelled local minimum when provider analytics fails', async () => {
    const files = await store();
    await files.put('jobs', 'video', { id: 'video', createdAt: '2026-10-01T12:00:00Z', requestId: 'ack', model: 'video-model' });
    await backfillUsageHistory(files, { now, falKey: 'key', fetcher: vi.fn().mockResolvedValue(new Response('private error', { status: 403 })) });
    const history = await usageHistory(files, 30, now);
    expect(history?.requests).toBe(1);
    expect(history?.sources.find(source => source.provider === 'fal')).toMatchObject({ source: 'saved-jobs', note: expect.stringContaining('unavailable') });
    expect(JSON.stringify(history)).not.toContain('private error');
  });
});
