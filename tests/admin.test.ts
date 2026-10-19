import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { FileStore } from '../server/storage';
import { ApiUsageStore, describeApiRequest, providerJson, trackedFetch } from '../server/apiUsage';
import { adminProviders, attachAdmin, createAdminWaitlist, type AdminWaitlist } from '../server/admin';
import { createApp } from '../server/app';
import { mockProviders } from './fixtures/providers';
import { CharacterJobs } from '../server/characterJobs';
import { worldProvider } from '../server/environments';

const dirs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'immersift-admin-')); dirs.push(dir);
  const store = new FileStore(dir); await store.init();
  const now = { value: new Date('2026-10-19T12:00:00Z') };
  const usage = new ApiUsageStore(store, () => now.value); await usage.init();
  return { dir, store, usage, now };
}

describe('provider usage tracking', () => {
  it('classifies all provider families and strips queries and request IDs', () => {
    expect(describeApiRequest('https://queue.fal.run/fal-ai/seedance/v1/requests/private-id/status?key=secret')).toEqual({ provider: 'fal', model: 'fal-ai/seedance/v1', operation: 'status' });
    expect(describeApiRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=secret', 'POST')?.model).toBe('gemini-2.5-flash');
    expect(describeApiRequest('https://queue.fal.run/tripo3d/h3.1/text-to-3d', 'POST')?.operation).toBe('generation');
    expect(describeApiRequest('https://api.worldlabs.ai/marble/v1/worlds:generate', 'POST')?.provider).toBe('worldlabs');
    expect(describeApiRequest('https://api.stability.ai/v2beta/3d/stable-fast-3d', 'POST')?.provider).toBe('stability');
    expect(describeApiRequest('https://openapi.tripo3d.ai/v3/task/private-id')?.provider).toBe('tripo');
    expect(describeApiRequest('https://example.supabase.co/rest/v1/users')?.provider).toBe('supabase');
    expect(describeApiRequest('https://v3.fal.media/private-file.glb')?.operation).toBe('transfer');
    expect(describeApiRequest('https://unrelated.example/api')).toBeUndefined();
  });
  it('persists concurrent requests, zero-fills dates and filters UTC calendar periods', async () => {
    const { usage, now, store } = await setup();
    await Promise.all(Array.from({ length: 20 }, (_, i) => usage.record({ provider: 'fal', model: 'fal-ai/flux-2', operation: 'generation' }, i < 2 ? 429 : 200, 100)));
    now.value = new Date('2026-10-20T00:00:01Z');
    await usage.record({ provider: 'worldlabs', model: 'Marble', operation: 'generation' }, 200, 500);
    expect(usage.snapshot(1).totals.requests).toBe(1);
    expect(usage.snapshot(7).totals).toMatchObject({ requests: 21, failures: 2, durationMs: 2500 });
    expect(usage.snapshot(7).daily).toHaveLength(7);
    const restored = new ApiUsageStore(store, () => now.value); await restored.init();
    expect(restored.snapshot(7).totals.requests).toBe(21);
    now.value = new Date('2027-02-01T12:00:00Z');
    await usage.record({ provider: 'fal', model: 'fal-ai/flux-2', operation: 'generation' }, 200, 100);
    expect(usage.snapshot(30).totals.requests).toBe(1);
  });
  it('preserves Gemini response bodies and records token metadata without credentials or prompts', async () => {
    const { usage, store } = await setup();
    const body = { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 35 }, candidates: [{ text: 'private result' }] };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
    vi.stubGlobal('fetch', fetcher);
    const response = await usage.run(() => trackedFetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=private-key', { method: 'POST', body: JSON.stringify({ prompt: 'private prompt' }) }));
    const json = vi.spyOn(response, 'json'), clone = vi.spyOn(response, 'clone');
    expect(await providerJson(response)).toEqual(body);
    expect(json).toHaveBeenCalledTimes(1); expect(clone).not.toHaveBeenCalled();
    expect(usage.snapshot(1).totals).toMatchObject({ requests: 1, failures: 0, inputTokens: 10, outputTokens: 20, totalTokens: 35, tokenReports: 1 });
    const saved = await readFile(store.file('api-usage', 'summary'), 'utf8');
    expect(saved).not.toMatch(/private-key|private prompt|private result|generateContent/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('records HTTP and network failures without retrying and isolates telemetry disk errors', async () => {
    const { usage, store } = await setup();
    const networkError = new Error('provider offline');
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('rate limited', { status: 429 })).mockRejectedValueOnce(networkError).mockResolvedValueOnce(new Response('ok'));
    vi.stubGlobal('fetch', fetcher);
    await usage.run(() => trackedFetch('https://queue.fal.run/fal-ai/flux-2', { method: 'POST' }));
    await expect(usage.run(() => trackedFetch('https://queue.fal.run/fal-ai/flux-2', { method: 'POST' }))).rejects.toBe(networkError);
    vi.spyOn(store, 'put').mockRejectedValue(new Error('disk full'));
    expect((await usage.run(() => trackedFetch('https://queue.fal.run/fal-ai/flux-2', { method: 'POST' }))).status).toBe(200);
    expect(usage.snapshot(1)).toMatchObject({ persistence: 'degraded', totals: { requests: 3, failures: 2 } });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('attributes World Labs downloads on shared CDNs without retaining signed URLs', async () => {
    const { usage, store } = await setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('asset bytes')));
    const bytes = await usage.run(() => worldProvider(store).download('https://storage.googleapis.com/world-assets/private-object?signature=secret'));
    expect(bytes.toString()).toBe('asset bytes');
    expect(usage.snapshot(1).models).toMatchObject([{ provider: 'worldlabs', model: 'Marble assets', operation: 'transfer', requests: 1 }]);
    expect(JSON.stringify(usage.snapshot(1))).not.toMatch(/signature|private-object/);
  });
  it('aggregates live voice token reports without inflating connection counts', async () => {
    const { usage, now } = await setup();
    const descriptor = { provider: 'gemini', model: 'gemini-live', operation: 'session' } as const;
    await usage.record(descriptor, 200, 200);
    await usage.recordTokens(descriptor, { input: 10, output: 20, total: 30 });
    await usage.recordTokens(descriptor, { input: 40, output: 50, total: 90 });
    expect(usage.snapshot(1).totals).toMatchObject({ requests: 1, totalTokens: 120, tokenReports: 2 });
    now.value = new Date('2026-10-20T00:00:01Z');
    await usage.recordTokens(descriptor, { input: 1, output: 2, total: 3 });
    expect(usage.snapshot(1).totals).toMatchObject({ requests: 0, totalTokens: 3, tokenReports: 1 });
  });
});

describe('admin routes and signup contracts', () => {
  const waitlist = (): AdminWaitlist => ({ summary: vi.fn().mockResolvedValue({ status: 'ok', total: 42, inPeriod: 3, verified: 1 }), list: vi.fn().mockResolvedValue({ data: [], total: 42, page: 2, pageSize: 25, constraints: { readOnly: true }, nextActions: [] }) });
  it('enforces token, host and cross-site access checks before reading private data', async () => {
    const { usage } = await setup(), source = waitlist(), app = express();
    attachAdmin(app, usage, source, adminProviders(true, {}), 'owner-token');
    await request(app).get('/api/admin/overview').expect(401);
    await request(app).get('/api/admin/signups').set('Authorization', 'Bearer wrong').expect(401);
    await request(app).get('/api/admin/overview').set('Host', 'attacker.example').set('Authorization', 'Bearer owner-token').expect(403);
    await request(app).get('/api/admin/overview').set('Sec-Fetch-Site', 'cross-site').set('Authorization', 'Bearer owner-token').expect(403);
    expect(source.summary).not.toHaveBeenCalled(); expect(source.list).not.toHaveBeenCalled();
    const response = await request(app).get('/api/admin/overview?days=7').set('Authorization', 'Bearer owner-token').expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body.signups.total).toBe(42);
    expect(response.body.providers).toHaveLength(6);
    expect(JSON.stringify(response.body)).not.toContain('owner-token');
  });
  it('validates date filters and pagination, preserves email search, and sanitizes storage failures', async () => {
    const { usage } = await setup(), source = waitlist(), app = express();
    attachAdmin(app, usage, source, [], '');
    await request(app).get('/api/admin/overview?days=365').expect(400);
    await request(app).get('/api/admin/signups?page=-1').expect(400);
    await request(app).get('/api/admin/signups?search=x&unexpected=true').expect(400);
    await request(app).get('/api/admin/signups?page=2&search=someone%40example.com').expect(200);
    expect(source.list).toHaveBeenCalledWith(2, 'someone@example.com');
    vi.mocked(source.list).mockRejectedValue(new Error('private database credentials'));
    const response = await request(app).get('/api/admin/signups').expect(503);
    expect(response.body.error.code).toBe('WAITLIST_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toContain('private database credentials');
  });
  it('uses exact database counts and server-side pages with literal search', async () => {
    const calls: { url: URL; method: string; headers: Headers }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      calls.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
      return new Response(init?.method === 'HEAD' ? null : JSON.stringify([]), { status: 200, headers: { 'content-range': '0-0/42', 'content-type': 'application/json' } });
    }));
    const { waitlist: source } = await createAdminWaitlist({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' });
    expect(await source.summary('2026-10-13T00:00:00Z')).toEqual({ status: 'ok', total: 42, inPeriod: 42, verified: 42 });
    expect((await source.list(2, '%_')).total).toBe(42);
    expect(calls.filter(call => call.method === 'HEAD')).toHaveLength(3);
    expect(calls.every(call => call.headers.get('prefer')?.includes('count=exact'))).toBe(true);
    const page = calls.at(-1)!;
    expect(page.url.searchParams.get('offset')).toBe('25'); expect(page.url.searchParams.get('limit')).toBe('25');
    expect(page.url.searchParams.get('user_email')).toBe('ilike.%\\%\\_%');
    expect(page.url.searchParams.get('order')).toBe('user_registered.desc,id.desc');
    expect(page.url.searchParams.get('select')).not.toContain('*');
  });
  it('returns unavailable rather than zero when database reads fail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'private detail' }), { status: 403 })));
    const { waitlist: source } = await createAdminWaitlist({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' });
    expect(await source.summary('2026-10-19T00:00:00Z')).toMatchObject({ status: 'unavailable' });
    await expect(source.list(1, '')).rejects.toThrow('Waitlist data is unavailable');
  });
  it('registers the real studio admin API and shares its telemetry context', async () => {
    const { dir } = await setup(), source = waitlist();
    const { app } = await createApp({ dataDir: dir, providers: mockProviders, adminWaitlist: source });
    const result = await request(app).get('/api/admin/overview?days=1').expect(200);
    expect(result.body).toMatchObject({ days: 1, signups: { total: 42 }, constraints: { readOnly: true } });
    await request(app).get('/api/admin/signups?page=2').expect(200);
  });
  it('captures provider work resumed during server startup recovery', async () => {
    const { dir } = await setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    vi.spyOn(CharacterJobs.prototype, 'recover').mockImplementation(async () => {
      await trackedFetch('https://queue.fal.run/fal-ai/meshy/rigging/requests/recovered-job/status');
    });
    const { usage } = await createApp({ dataDir: dir, providers: mockProviders, adminWaitlist: waitlist() });
    expect(usage.snapshot(1).models).toMatchObject([{ provider: 'fal', model: 'fal-ai/meshy/rigging', operation: 'status', requests: 1 }]);
  });
});
