import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import request from 'supertest';
import { createApp } from '../server/app';
import { FileStore } from '../server/storage';
import { Environments, inspectSpz, worldProvider } from '../server/environments';
import { environmentSchema, environmentRequestSchema, environmentCost, validateEnvironmentInput } from '../src/core/environment';
import { makeProject, sample, validateProject } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { applyDirectorActions, directorAssetsReady, type DirectorExecution } from '../src/core/director';
import { staticSet } from '../src/core/sets';
import { mockProviders } from './fixtures/providers';
import { mockWorlds, splatFixture } from './fixtures/environment';
import { referencePng } from './fixtures/providers';

const dirs: string[] = [];
async function store() { const dir = await mkdtemp(path.join(os.tmpdir(), 'environment-test-')); dirs.push(dir); const store = new FileStore(dir); await store.init(); return store; }
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const input = { name: 'Workshop', prompt: 'A detailed workshop', quality: 'standard' as const };

it('observes saved progress without submitting again and exposes downloading before assets finish', async () => {
  const fs = await store(), provider = mockWorlds();
  const submit = vi.fn(provider.submit); provider.submit = submit;
  provider.poll = vi.fn(async () => ({ done: false, metadata: { progress: { percentage: 42, status: 'IN_PROGRESS' } } }));
  const service = new Environments(fs, provider);
  const first = await service.create('progress-job', 'project', input);
  await service.create('progress-job', 'project', input);
  await service.refresh(first.id);
  const saved = await service.get(first.id);
  expect(saved.monitor).toMatchObject({ stage: 'generating', progressPercent: 42, providerStatus: 'IN_PROGRESS' });
  expect(saved.operationId).toBe(first.operationId); expect(submit).toHaveBeenCalledTimes(1); expect(provider.poll).toHaveBeenCalledTimes(1);
  const { app } = await createApp({ dataDir: fs.root, providers: mockProviders, worlds: provider });
  const status = await request(app).get(`/api/environment-jobs/${first.id}/status`).expect(200);
  expect(status.body.monitor.progressPercent).toBe(42);
  expect(provider.poll).toHaveBeenCalledTimes(1); expect(submit).toHaveBeenCalledTimes(1);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  provider.poll = async () => ({ done: true, response: { world_id: 'world', assets: { splats: { spz_urls: { full_res: 'full' } } } } });
  provider.download = async () => { await gate; return splatFixture(); };
  const finish = service.refresh(first.id);
  try { await vi.waitFor(async () => expect((await service.get(first.id)).monitor?.stage).toBe('downloading')); }
  finally { release(); }
  expect((await finish).monitor).toMatchObject({ stage: 'ready' });
  expect(submit).toHaveBeenCalledTimes(1);
});

it('estimates generation from comparable completed jobs and ignores invalid progress', async () => {
  const fs = await store(), provider = mockWorlds();
  for (const [index, ms] of [60000, 90000, 120000].entries()) await fs.put('environments', `history-${index}`, {
    ...input, id: `history-${index}`, projectId: 'project', status: 'completed', createdAt: new Date(0).toISOString(),
    monitor: { stage: 'ready', model: environmentCost(input.quality).model, submittedAt: new Date(0).toISOString(), providerCompletedAt: new Date(ms).toISOString() },
  });
  const service = new Environments(fs, provider), job = await service.create('estimate-job', 'project', input);
  expect(job.monitor).toMatchObject({ estimateMinMs: 60000, estimateMaxMs: 120000 });
  provider.poll = async () => ({ done: false, metadata: { progress: { percentage: 120 } } });
  expect((await service.refresh(job.id)).monitor?.progressPercent).toBeUndefined();
  expect((await service.create('draft-job', 'project', { ...input, quality: 'draft' })).monitor?.estimateMaxMs).toBeUndefined();
});
const environment = environmentSchema.parse({ assetId: 'world-splat', name: 'Workshop', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
  provenance: { ...input, worldId: 'world', model: 'marble-1.1' } });

function countedSpz(count: number) {
  const data = Buffer.alloc(16 + count * 19);
  data.writeUInt32LE(0x5053474e, 0); data.writeUInt32LE(2, 4); data.writeUInt32LE(count, 8); data[13] = 12;
  return gzipSync(data, { level: 1 });
}

describe('filming environments', () => {
  it('accepts the current World API id field when downloading a completed world', async () => {
    const fs = await store(), provider = mockWorlds();
    provider.poll = async () => ({ done: true, response: { id: 'current-world', assets: { splats: { spz_urls: { '100k': 'splats' } } } } });
    const jobs = new Environments(fs, provider);
    await jobs.create('current-job', 'project', input);
    expect((await jobs.refresh('current-job')).environment?.provenance.worldId).toBe('current-world');
  });
  it('bounds multi-image requests, preserves legacy single-image requests and estimates their cost', () => {
    expect(environmentRequestSchema.parse({ ...input, sourceAssetId: 'front' }).sourceAssetId).toBe('front');
    expect(environmentRequestSchema.parse({ ...input, sourceAssetIds: ['front', 'back', 'left', 'right'] }).sourceAssetIds).toHaveLength(4);
    for (const sourceAssetIds of [[], ['front', 'front'], Array.from({ length: 9 }, (_, i) => `view-${i}`)]) expect(() => environmentRequestSchema.parse({ ...input, sourceAssetIds })).toThrow();
    expect(() => validateEnvironmentInput({ ...input, sourceAssetId: 'front', sourceAssetIds: ['back'] })).toThrow('not both');
    expect(environmentCost('standard', 2)).toMatchObject({ credits: 1600, usd: 1.28 });
    expect(environmentCost('draft', 4)).toMatchObject({ credits: 250, usd: .2 });
    expect(environmentCost('standard', 1).credits).toBe(1580); expect(environmentCost('draft', 0).credits).toBe(230);
  });
  it('accepts two million splats and rejects files above the demo limit', () => {
    expect(() => inspectSpz(countedSpz(2_000_000))).not.toThrow();
    expect(() => inspectSpz(countedSpz(2_000_001))).toThrow('2 million splat limit');
  });
  it('downloads and persists the full-resolution demo environment ahead of lower tiers', async () => {
    const fs = await store(), provider = mockWorlds(), bytes = countedSpz(2_000_000);
    provider.poll = async () => ({ done: true, response: { world_id: 'world', assets: { splats: { spz_urls: { full_res: 'full', '500k': 'medium', '100k': 'low' } } } } });
    const download = vi.fn(async () => bytes); provider.download = download;
    const service = new Environments(fs, provider); await service.create('job', 'project', input);
    const complete = await service.refresh('job');
    expect(complete.status).toBe('completed'); expect(download.mock.calls).toEqual([['full']]);
    expect(await fs.requireAsset(complete.environment!.assetId)).toMatchObject({ role: 'environment', size: bytes.length });
  });
  it.each(['500k', '100k'])('falls back to %s when the full-resolution world exceeds two million splats', async tier => {
    const fs = await store(), provider = mockWorlds();
    provider.poll = async () => ({ done: true, response: { world_id: 'world', assets: { splats: { spz_urls: { full_res: 'full', [tier]: 'bounded' } } } } });
    const download = vi.fn(async (url: string) => url === 'full' ? countedSpz(2_000_001) : splatFixture()); provider.download = download;
    const service = new Environments(fs, provider); await service.create('job', 'project', input);
    expect((await service.refresh('job')).status).toBe('completed');
    expect(download.mock.calls).toEqual([['full'], ['bounded']]);
  });
  it('reports an over-limit world when no smaller tier is available', async () => {
    const fs = await store(), provider = mockWorlds();
    provider.poll = async () => ({ done: true, response: { world_id: 'world', assets: { splats: { spz_urls: { full_res: 'full' } } } } });
    provider.download = async () => countedSpz(2_000_001);
    const service = new Environments(fs, provider); await service.create('job', 'project', input);
    expect(await service.refresh('job')).toMatchObject({ status: 'failed', error: 'Environment exceeds the 2 million splat limit.' });
    expect(await fs.list('assets')).toEqual([]);
  });
  it('does not hide a corrupt full-resolution download by silently using a lower tier', async () => {
    const fs = await store(), provider = mockWorlds();
    provider.poll = async () => ({ done: true, response: { world_id: 'world', assets: { splats: { spz_urls: { full_res: 'full', '500k': 'medium' } } } } });
    const download = vi.fn(async () => Buffer.from('invalid')); provider.download = download;
    const service = new Environments(fs, provider); await service.create('job', 'project', input);
    expect((await service.refresh('job')).status).toBe('failed'); expect(download.mock.calls).toEqual([['full']]);
  });
  it('validates assets and invalidates guides without consuming an editable object slot', () => {
    const project = makeProject(), signature = sceneSignature(project);
    const next = applyDirectorActions(project, [{ kind: 'generate_environment', ...input }], {}, false, { 0: { environment, referenceAssetIds: [] } });
    expect(next.objects).toEqual(project.objects); expect(next.environment).toEqual(environment); expect(sceneSignature(next)).not.toBe(signature);
    expect(() => validateProject({ ...next, environment: { ...environment, scale: -1 } })).toThrow();
    expect(() => applyDirectorActions(project, [{ kind: 'generate_environment', ...input }])).toThrow('not ready');
    expect(validateProject(project).environment).toBeUndefined();
    expect(() => inspectSpz(splatFixture())).not.toThrow(); expect(() => inspectSpz(Buffer.from('invalid'))).toThrow();
  });
  it('submits once, resumes polling after restart, and retries failed downloads without another world', async () => {
    const fs = await store(), provider = mockWorlds(), submit = vi.spyOn(provider, 'submit'), download = vi.spyOn(provider, 'download');
    const service = new Environments(fs, provider);
    await Promise.all([service.create('job', 'project', input), service.create('job', 'project', input)]);
    expect(submit).toHaveBeenCalledTimes(1);
    await expect(service.create('job', 'project', { ...input, prompt: 'different' })).rejects.toThrow('already in use');
    const recovered = new Environments(fs, provider); await recovered.recover();
    download.mockRejectedValueOnce(new Error('network unavailable'));
    expect((await recovered.refresh('job')).status).toBe('failed');
    const complete = await recovered.refresh('job'); expect(complete.status).toBe('completed'); expect(submit).toHaveBeenCalledTimes(1);
    expect(complete.environment?.provenance.worldId).toBe('workshop-world');
    expect((await fs.requireAsset(complete.environment!.assetId)).role).toBe('environment');
    await recovered.refresh('job'); expect(download).toHaveBeenCalledTimes(2);
  });
  it('never automatically resubmits an ambiguous interrupted submission', async () => {
    const fs = await store(), provider = mockWorlds(), submit = vi.spyOn(provider, 'submit');
    await fs.put('environments', 'job', { ...input, id: 'job', projectId: 'project', status: 'submitting' });
    const service = new Environments(fs, provider); await service.recover();
    expect((await service.create('job', 'project', input)).status).toBe('failed'); expect(submit).not.toHaveBeenCalled();
  });
  it('retains successful SPZ downloads when a later asset download fails', async () => {
    const fs = await store(), provider = mockWorlds();
    provider.poll = async () => ({ done: true, response: { world_id: 'world', assets: { splats: { spz_urls: { '500k': 'splats' } }, thumbnail_url: 'thumbnail' } } });
    let thumbnailAttempts = 0;
    const download = vi.fn(async (url: string) => { if (url === 'splats') return splatFixture(); if (++thumbnailAttempts === 1) throw new Error('Download failed'); return referencePng; });
    provider.download = download;
    const service = new Environments(fs, provider); await service.create('job', 'project', input);
    const failed = await service.refresh('job'); expect(failed.status).toBe('failed'); expect(failed.assets?.splat).toBeTruthy();
    const complete = await new Environments(fs, provider).refresh('job'); expect(complete.status).toBe('completed'); expect(complete.environment?.assetId).toBe(failed.assets?.splat);
    expect(download.mock.calls.filter(([url]) => url === 'splats')).toHaveLength(1);
  });
  it('uses the documented image input and provider display-name limit', async () => {
    const fs = await store(), image = await fs.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('WORLDLABS_API_KEY', 'test-only');
    const fetch = vi.fn(async () => new Response(JSON.stringify({ operation_id: 'operation' }))); vi.stubGlobal('fetch', fetch);
    await worldProvider(fs).submit({ ...input, name: 'A'.repeat(120), sourceAssetId: image.id });
    const options = (fetch.mock.calls as unknown as [string, RequestInit][])[0][1], body = JSON.parse(options.body as string);
    expect(body.display_name).toHaveLength(64); expect(body.model).toBe('marble-1.1');
    expect(body.world_prompt.image_prompt).toEqual({ source: 'data_base64', data_base64: referencePng.toString('base64'), extension: 'png' });
  });
  it.each([
    [{ detail: 'At most 4 images unless reconstruct_images is true', request_id: 'trace-123' }, 'At most 4 images unless reconstruct_images is true'],
    [{ detail: [{ loc: ['body', 'world_prompt'], msg: 'Invalid image dimensions', input: 'private-input' }] }, 'Invalid image dimensions'],
  ])('persists the provider rejection reason without response inputs', async (body, reason) => {
    const fs = await store(); vi.stubEnv('WORLDLABS_API_KEY', 'test-only');
    const fetch = vi.fn(async () => Response.json(body, { status: 400 })); vi.stubGlobal('fetch', fetch);
    const job = await new Environments(fs, worldProvider(fs)).create('job', 'project', input);
    expect(job.status).toBe('failed'); expect(job.operationId).toBeUndefined();
    expect(job.error).toContain('HTTP 400'); expect(job.error).toContain(reason);
    expect(job.error).not.toContain('private-input'); expect(fetch).toHaveBeenCalledOnce();
    expect((await fs.get<typeof job>('environments', 'job')).error).toBe(job.error);
  });
  it('keeps status and operation recovery errors when the provider returns non-JSON', async () => {
    const fs = await store(); vi.stubEnv('WORLDLABS_API_KEY', 'test-only');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>not found</html>', { status: 404 })));
    await expect(worldProvider(fs).poll('missing')).rejects.toMatchObject({ code: 'WORLDLABS_OPERATION_NOT_FOUND', message: expect.stringContaining('HTTP 404') });
  });
  it('does not consider refreshed partial executions ready for application', () => {
    const actions = [{ kind: 'generate_environment' as const, ...input }, { kind: 'generate_object' as const, objectId: 'bench', name: 'Bench', prompt: 'Bench', dimensions: [2, 1, 1] as [number, number, number], position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] }];
    const partial = { status: 'ready', animations: {}, generatedObjects: { 0: { environment, referenceAssetIds: [] } } } as unknown as DirectorExecution;
    expect(directorAssetsReady(actions, partial)).toBe(false);
    partial.generatedObjects![1] = { modelAssetId: 'model', referenceAssetIds: [] };
    expect(directorAssetsReady(actions, partial)).toBe(true);
  });
  it('rejects untrusted asset download URLs before making a request', async () => {
    const fs = await store(), fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(worldProvider(fs).download('http://127.0.0.1/secret')).rejects.toThrow('unsupported'); expect(fetch).not.toHaveBeenCalled();
  });
  it('cancels an environment preparation before submitting later props', async () => {
    const fs = await store(), worlds = mockWorlds(), model = vi.fn(), submit = vi.spyOn(worlds, 'submit');
    worlds.poll = async () => ({ done: false });
    const { app } = await createApp({ dataDir: fs.root, worlds, providers: store => ({ ...mockProviders(store), objectModel: model,
      director: async () => ({ kind: 'proposal', message: 'Build the set', actions: [{ kind: 'generate_environment', ...input },
        { kind: 'generate_object', objectId: 'bench', name: 'Bench', prompt: 'Bench', dimensions: [2, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] }] }) }) });
    const project = makeProject();
    const turn = await request(app).post('/api/director/turns').send({ sessionId: 'session', project, context: { objectId: null, clipId: null, time: 0, placement: null }, messages: [], text: 'Build workshop' }).expect(200);
    const proposal = turn.body.proposal, body = { sessionId: 'session', revision: proposal.revision, project };
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`).send({ ...body, decision: 'approve' }).expect(200);
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`).send({ ...body, decision: 'cancel' }).expect(200);
    await new Promise(resolve => setTimeout(resolve, 1400));
    const execution = (await request(app).get(`/api/director/executions/${proposal.id}`).expect(200)).body;
    expect(execution.status).toBe('cancelled'); expect(model).not.toHaveBeenCalled(); expect(await fs.list('object-jobs')).toEqual([]);
  });
  it('creates independent static shots sharing the same validated asset files', async () => {
    const fs = await store(), asset = await fs.asset(splatFixture(), 'application/octet-stream', 'environment');
    const project = { ...makeProject(), environment: { ...environment, assetId: asset.id } };
    project.tracks.push({ objectId: project.objects[0].id, target: 'model', channel: 'position', keys: [{ id: 'key', time: 0, value: [3, 0, 0], ease: 'linear' }] });
    project.tracks.push({ objectId: project.objects[0].id, target: 'thigh.L', channel: 'rotation', keys: [{ id: 'pose-key', time: 0, value: [-90, 0, 0], ease: 'linear' }] });
    const shot = staticSet(project, 'Workshop'); expect(shot.objects[0].position).toEqual([3, 0, 0]); expect(shot.tracks).toEqual([]); expect(shot.objects[0].id).not.toBe(project.objects[0].id);
    const { app } = await createApp({ dataDir: fs.root, providers: mockProviders, worlds: mockWorlds() });
    const saved = await request(app).post('/api/sets').send({ name: 'Workshop', project }).expect(201);
    const a = (await request(app).post(`/api/sets/${saved.body.id}/shots`).send({}).expect(201)).body;
    const b = (await request(app).post(`/api/sets/${saved.body.id}/shots`).send({}).expect(201)).body;
    expect(a.id).not.toBe(b.id); expect(a.objects[0].id).not.toBe(b.objects[0].id); expect(a.environment.assetId).toBe(asset.id); expect(b.environment.assetId).toBe(asset.id);
    expect(sample(a, 'thigh.L', 'rotation', 0, a.objects[0].id)).toEqual([-90, 0, 0]);
    expect(sample(b, 'thigh.L', 'rotation', 3, b.objects[0].id)).toEqual([-90, 0, 0]);
    a.environment.scale = 2; expect(b.environment.scale).toBe(1);
    expect(a.generation).toBeUndefined(); expect(a.clips).toBeUndefined();
  });
});
