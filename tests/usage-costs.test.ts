import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileStore } from '../server/storage';
import { ApiUsageStore, geminiTokens } from '../server/apiUsage';
import { geminiCost } from '../server/apiPricing';
import { backfillUsageCosts, falBillingHistory, usageCosts } from '../server/usageCosts';

const dirs: string[] = [], now = new Date('2026-10-19T12:00:00Z');
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'immersift-costs-')); dirs.push(dir);
  const store = new FileStore(dir); await store.init();
  const usage = new ApiUsageStore(store, () => now); await usage.init();
  return { store, usage };
}
const event = (request_id: string, cost_total: number, timestamp = '2026-10-19T09:00:00Z') => ({ request_id, cost_total, timestamp, endpoint_id: 'fal-ai/flux-2' });
const page = (events: ReturnType<typeof event>[], next_cursor: string | null = null) => new Response(JSON.stringify({ billing_events: events, has_more: next_cursor !== null, next_cursor }));

describe('USD usage costs', () => {
  it('prices Gemini text, thinking and cached input without treating total tokens as output', () => {
    const metadata = { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300, totalTokenCount: 1500, cachedContentTokenCount: 400 };
    expect(geminiCost('gemini-2.5-flash', metadata)).toBeCloseTo(.001442);
    expect(geminiCost('gemini-3.6-flash', metadata, false, now)).toBeCloseTo(.002355);
    expect(geminiCost('gemini-3.6-flash', metadata, false, new Date('2027-01-01T00:00:00Z'))).toBeCloseTo(.00471);
    expect(geminiCost('unconfigured-model', metadata)).toBeUndefined();
    expect(geminiCost('gemini-2.5-flash', { ...metadata, promptTokenCount: -1 })).toBeUndefined();
    expect(geminiCost('gemini-2.5-flash', { ...metadata, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1000 }] })).toBeUndefined();
  });
  it('uses image and voice modalities and leaves incomplete breakdowns unpriced', () => {
    const image = { promptTokenCount: 100, candidatesTokenCount: 1125, thoughtsTokenCount: 10, candidatesTokensDetails: [{ modality: 'TEXT', tokenCount: 5 }, { modality: 'IMAGE', tokenCount: 1120 }] };
    expect(geminiCost('gemini-3.1-flash-image', image)).toBeCloseTo(.067295);
    expect(geminiCost('gemini-3.1-flash-image', { ...image, candidatesTokensDetails: undefined })).toBeUndefined();
    const voice = { promptTokenCount: 100, responseTokenCount: 200, totalTokenCount: 300, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 100 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 200 }] };
    expect(geminiTokens(voice, true, 'gemini-3.8-live')?.estimatedCostUsd).toBeCloseTo(.0027);
    expect(geminiCost('gemini-3.8-live', { ...voice, responseTokensDetails: [{ modality: 'UNSPECIFIED', tokenCount: 200 }] }, true)).toBeUndefined();
  });
  it('persists new token costs and reads old telemetry without NaN or invented backfilled costs', async () => {
    const { store, usage } = await setup();
    await usage.recordTokens({ provider: 'gemini', model: 'gemini-2.5-flash', operation: 'generation' }, { input: 1000, output: 100, total: 1100, estimatedCostUsd: .00055 });
    const restored = new ApiUsageStore(store, () => now); await restored.init();
    expect(restored.snapshot(30).totals.estimatedCostUsd).toBe(.00055);
    expect((await usageCosts(restored, 30, now)).tokenReports).toBe(1);
    const saved = await store.get<any>('api-usage', 'summary');
    delete saved.days[0].models[0].estimatedCostUsd; delete saved.days[0].models[0].pricedTokenReports;
    await store.put('api-usage', 'summary', saved);
    const legacy = new ApiUsageStore(store, () => now); await legacy.init();
    expect(legacy.snapshot(30).totals.estimatedCostUsd).toBe(0);
    expect((await usageCosts(legacy, 30, now)).usd).toBeNull();
  });
  it('prices confirmed saved outputs, filters UTC periods and excludes quotes for failed/pending jobs', async () => {
    const { store, usage } = await setup();
    for (const [id, status, createdAt] of [['video', 'completed', '2026-10-19T01:00:00Z'], ['failed', 'failed', '2026-10-19T02:00:00Z'], ['pending', 'queued', '2026-10-19T02:00:00Z'], ['old', 'completed', '2026-09-19T12:00:00Z']]) await store.put('jobs', id, { id, status, createdAt, requestId: id, model: 'fal-ai/flux-2', costEstimate: { currency: 'USD', totalUsd: 1 } });
    await store.put('environments', 'world', { id: 'world', status: 'completed', createdAt: '2026-10-18T12:00:00Z', quality: 'draft', operationId: 'world-op', sourceAssetIds: ['a', 'b'] });
    await store.put('object-jobs', 'mesh', { id: 'mesh', status: 'completed', stage: 'mesh', createdAt: '2026-10-19T03:00:00Z', modelAssetId: 'asset' });
    const costs = await usageCosts(usage, 30, now);
    expect(costs.usd).toBeCloseTo(1.30); expect(costs.pricedRequests).toBe(3); expect(costs.averageGenerationUsd).toBeCloseTo(1.3 / 3);
    expect(costs.providers.find(p => p.provider === 'gemini')?.usd).toBeNull();
    expect(costs.providers.find(p => p.provider === 'supabase')?.usd).toBeNull();
    expect((await usageCosts(usage, 1, now)).usd).toBeCloseTo(1.10);
  });
  it('paginates net billed costs, deduplicates requests and validates ranges/endpoints and money', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(page([event('one', .045), event('outside', 90, '2026-09-19T00:00:00Z')], 'next')).mockResolvedValueOnce(page([event('one', .045), event('free', 0)]));
    const rows = await falBillingHistory('private-key', ['fal-ai/flux-2'], '2026-09-20T00:00:00Z', now.toISOString(), fetcher);
    expect(rows.map(r => r.usd)).toEqual([.045, 0]);
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('cursor')).toBe('next');
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get('source')).toBe('billed');
    expect(JSON.stringify(rows)).not.toContain('private-key');
    await expect(falBillingHistory('key', ['fal-ai/flux-2'], '2026-09-20T00:00:00Z', now.toISOString(), vi.fn().mockResolvedValue(page([event('bad', -1)])))).rejects.toThrow();
    await expect(falBillingHistory('key', ['fal-ai/flux-2'], '2026-09-20T00:00:00Z', now.toISOString(), vi.fn().mockImplementation(() => Promise.resolve(page([], 'same'))))).rejects.toThrow('pagination');
  });
  it('replaces overlapping fal estimates with billing, preserves later jobs, and keeps a good import on failure', async () => {
    const { store, usage } = await setup();
    for (const [id, at] of [['earlier', '2026-10-19T08:00:00Z'], ['later', '2026-10-19T11:00:00Z']]) await store.put('jobs', id, { id, status: 'completed', createdAt: at, requestId: id, model: 'fal-ai/flux-2', costEstimate: { currency: 'USD', totalUsd: 5 } });
    await backfillUsageCosts(store, ['fal-ai/flux-2'], { now: new Date('2026-10-19T10:00:00Z'), falKey: 'key', fetcher: vi.fn().mockResolvedValue(page([event('earlier', 0)])) });
    let costs = await usageCosts(usage, 1, now);
    expect(costs.usd).toBe(5); expect(costs.billedUsd).toBe(0); expect(costs.estimatedUsd).toBe(5); expect(costs.pricedRequests).toBe(2);
    await backfillUsageCosts(store, ['fal-ai/flux-2'], { now, falKey: 'key', fetcher: vi.fn().mockResolvedValue(new Response('forbidden', { status: 403 })) });
    costs = await usageCosts(usage, 1, now);
    expect(costs.usd).toBe(5); expect(costs.falBilling.status).toBe('unavailable'); expect(costs.falBilling.until).toBe('2026-10-19T10:00:00.000Z');
  });
});
