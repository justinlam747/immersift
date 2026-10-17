import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { ObjectJobs } from '../server/objectJobs';
import { stableFast3d } from '../server/stableFast3d';
import { mockProviders } from './fixtures/providers';
import { modelFixture } from './fixtures/model';
import { panoramaPng } from './fixtures/skybox';
import { makeObject, makeProject, uid } from '../src/core/project';
import type { ObjectJob } from '../src/core/objectGeneration';

describe('object generation jobs', () => {
  let directory: string, context: Awaited<ReturnType<typeof createApp>>, project = makeProject();
  const model = vi.fn();
  beforeEach(async () => {
    model.mockReset().mockResolvedValue(modelFixture());
    directory = await mkdtemp(path.join(os.tmpdir(), 'composition-object-test-'));
    context = await createApp({ dataDir: directory, providers: store => ({ ...mockProviders(store), objectModel: model }) });
    project = makeProject(); await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
  });
  afterEach(async () => {
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    if (path.resolve(directory).startsWith(path.join(os.tmpdir(), 'composition-object-test-'))) await rm(directory, { recursive: true, force: true });
  });
  async function source() { return (await context.store.asset(panoramaPng(64, 64), 'image/png', 'reference')).id; }
  async function finished(id: string, status = 'completed') {
    await vi.waitFor(async () => expect((await context.store.get<ObjectJob>('object-jobs', id)).status).toBe(status));
    return context.store.get<ObjectJob>('object-jobs', id);
  }
  it('keeps concept generation separate from mesh approval, then persists a reusable prop', async () => {
    const input = { id: uid(), projectId: project.id, stage: 'concept', name: 'Chair', prompt: 'A leather chair' };
    await request(context.app).post('/api/object-jobs').send(input).expect(202);
    const concept = await finished(input.id); expect(concept.sourceAssetId).toBeTruthy(); expect(model).not.toHaveBeenCalled();
    const mesh = { id: uid(), projectId: project.id, stage: 'mesh', name: 'Chair', sourceAssetId: concept.sourceAssetId };
    await Promise.all([request(context.app).post('/api/object-jobs').send(mesh).expect(202), request(context.app).post('/api/object-jobs').send(mesh).expect(202)]);
    const result = await finished(mesh.id); expect(model).toHaveBeenCalledTimes(1);
    await request(context.app).post('/api/object-jobs').send({ ...mesh, name: 'Different' }).expect(409);
    const object = { ...makeObject('box'), modelAssetId: result.modelAssetId, referenceAssetIds: [concept.sourceAssetId!] }; project.objects.push(object);
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
    const { name, kind, dimensions, referenceAssetIds, modelAssetId } = object;
    const saved = await request(context.app).post('/api/objects').send({ name, kind, dimensions, referenceAssetIds, modelAssetId }).expect(201); expect(saved.body.object.modelAssetId).toBe(result.modelAssetId);
    const file = await request(context.app).get(`/api/assets/${result.modelAssetId}/file`).expect(200); expect(file.headers['content-type']).toContain('model/gltf-binary');
    const list = await request(context.app).get(`/api/object-jobs?projectId=${project.id}`).expect(200); expect(list.body).toHaveLength(2);
    await request(context.app).post('/api/objects').send({ name, kind, dimensions, referenceAssetIds, modelAssetId: concept.sourceAssetId }).expect(400);
  });
  it('rejects unsuitable source images before invoking the provider', async () => {
    const image = await context.store.asset(panoramaPng(63, 64), 'image/png', 'reference');
    await request(context.app).post('/api/object-jobs').send({ id: uid(), projectId: project.id, stage: 'mesh', name: 'Chair', sourceAssetId: image.id }).expect(400); expect(model).not.toHaveBeenCalled();
  });
  it('retains approved images after failure, and requires a new ID for an explicit retry', async () => {
    model.mockRejectedValueOnce(new Error('timeout'));
    const input = { id: uid(), projectId: project.id, stage: 'mesh', name: 'Chair', sourceAssetId: await source() };
    await request(context.app).post('/api/object-jobs').send(input).expect(202); const failed = await finished(input.id, 'failed'); expect(failed.sourceAssetId).toBe(input.sourceAssetId);
    await request(context.app).post('/api/object-jobs').send(input).expect(202); expect(model).toHaveBeenCalledTimes(1);
    const retry = { ...input, id: uid() }; await request(context.app).post('/api/object-jobs').send(retry).expect(202); await finished(retry.id); expect(model).toHaveBeenCalledTimes(2);
  });
  it('rejects malformed provider output and recovers interrupted jobs without another call', async () => {
    model.mockResolvedValue(Buffer.from('not a model'));
    const input = { id: uid(), projectId: project.id, stage: 'mesh', name: 'Chair', sourceAssetId: await source() };
    await request(context.app).post('/api/object-jobs').send(input).expect(202); expect((await finished(input.id, 'failed')).modelAssetId).toBeUndefined();
    await context.store.put('object-jobs', input.id, { ...input, status: 'running', createdAt: new Date().toISOString() });
    await new ObjectJobs(context.store, { ...mockProviders(context.store), objectModel: model }).recover();
    expect((await finished(input.id, 'failed')).errorCode).toBe('INTERRUPTED'); expect(model).toHaveBeenCalledTimes(1);
  });
  it('sends the documented multipart request and handles rejected or malformed responses', async () => {
    vi.stubEnv('STABILITY_API_KEY', 'test-key'); const id = await source();
    const fetch = vi.fn(async () => new Response(new Uint8Array(modelFixture()))); vi.stubGlobal('fetch', fetch);
    expect(await stableFast3d(context.store, id)).toEqual(modelFixture());
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]; expect(url).toBe('https://api.stability.ai/v2beta/3d/stable-fast-3d'); expect(init.body).toBeInstanceOf(FormData); expect((init.body as FormData).get('image')).toBeInstanceOf(Blob); expect((init.body as FormData).get('texture_resolution')).toBeNull();
    fetch.mockImplementation(async () => new Response('', { status: 429 })); await expect(stableFast3d(context.store, id)).rejects.toThrow('busy');
    fetch.mockImplementation(async () => new Response('invalid')); await expect(stableFast3d(context.store, id)).rejects.toThrow('invalid');
  });
});
