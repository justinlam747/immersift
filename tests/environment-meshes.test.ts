import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { EnvironmentMeshes } from '../server/environmentMeshes';
import { worldProvider, type WorldMeshOperation } from '../server/environments';
import { AppError, FileStore } from '../server/storage';
import { environmentSchema, MAX_ENVIRONMENT_MESH_BYTES } from '../src/core/environment';
import { makeProject } from '../src/core/project';
import { mockWorlds, splatFixture } from './fixtures/environment';
import { modelFixture } from './fixtures/model';
import { mockProviders } from './fixtures/providers';

const dirs: string[] = [];
async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'environment-mesh-test-')); dirs.push(dir);
  const store = new FileStore(dir); await store.init();
  const asset = await store.asset(splatFixture(), 'application/octet-stream', 'environment');
  const project = { ...makeProject(), environment: environmentSchema.parse({ assetId: asset.id, name: 'Workshop', position: [1, 0, 2], rotation: [0, 30, 0], scale: 2,
    provenance: { name: 'Workshop', prompt: 'Workshop', quality: 'standard', worldId: 'world', model: 'marble-1.1' } }) };
  const provider = mockWorlds();
  provider.exportMesh = vi.fn(async () => ({ operation_id: 'mesh-operation', done: false }));
  provider.pollMesh = vi.fn(async () => ready());
  provider.download = vi.fn(async () => modelFixture(true));
  return { store, project, provider, service: new EnvironmentMeshes(store, provider) };
}
function ready(): WorldMeshOperation { return { operation_id: 'mesh-operation', done: true, response: { asset_type: 'mesh', format: 'glb', url: 'https://worldlabs.ai/mesh.glb', mesh_variant: 'textured' } }; }
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('Marble environment meshes', () => {
  it('rejects offline imports before starting a paid Marble mesh export', async () => {
    const { project, provider, service } = await setup();
    const imported = environmentSchema.parse({ ...project.environment, format: 'ply',
      provenance: { name: 'Imported room', prompt: '', quality: 'standard', source: 'imported', model: 'worldlabs-import' } });
    await expect(service.create({ ...project, environment: imported })).rejects.toMatchObject({ code: 'IMPORTED_ENVIRONMENT' });
    await expect(service.create({ ...project, environment: { ...imported, provenance: { ...imported.provenance, worldId: 'not-a-provider-world' } } })).rejects.toMatchObject({ code: 'IMPORTED_ENVIRONMENT' });
    expect(provider.exportMesh).not.toHaveBeenCalled();
    expect(() => environmentSchema.parse({ ...project.environment, provenance: { ...project.environment.provenance, worldId: undefined } })).toThrow('World Labs world ID');
  });
  it('shares a single export across concurrent requests and shots, and persists the downloaded GLB', async () => {
    const { service, store, project, provider } = await setup();
    const [a, b] = await Promise.all([service.create(project), service.create({ ...project, id: 'another-shot' })]);
    expect(a.operationId).toBe(b.operationId); expect(provider.exportMesh).toHaveBeenCalledTimes(1);
    const complete = await new EnvironmentMeshes(store, provider).refresh(a.id);
    expect(complete.status).toBe('completed');
    expect(await store.requireAsset(complete.assetId!)).toMatchObject({ role: 'environment-mesh', mimeType: 'model/gltf-binary' });
    expect(provider.download).toHaveBeenCalledWith('https://worldlabs.ai/mesh.glb', MAX_ENVIRONMENT_MESH_BYTES);
    await service.refresh(a.id); await service.create(project);
    expect(provider.exportMesh).toHaveBeenCalledTimes(1); expect(provider.download).toHaveBeenCalledTimes(1);
  });
  it('handles an already completed cached export without polling', async () => {
    const { service, project, provider } = await setup(); provider.exportMesh = vi.fn(async () => ready());
    expect((await service.create(project)).status).toBe('completed'); expect(provider.pollMesh).not.toHaveBeenCalled();
  });
  it('resumes a failed download after restart using the same operation and a refreshed URL', async () => {
    const { service, store, project, provider } = await setup(); await service.create(project);
    provider.download = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue(modelFixture(true));
    expect((await service.refresh('world')).status).toBe('failed');
    const resumed = new EnvironmentMeshes(store, provider); await resumed.recover();
    expect((await resumed.refresh('world')).status).toBe('failed');
    provider.pollMesh = vi.fn(async () => ({ ...ready(), response: { ...ready().response!, url: 'https://worldlabs.ai/fresh-mesh.glb' } }));
    expect((await resumed.create(project)).status).toBe('completed');
    expect(provider.download).toHaveBeenLastCalledWith('https://worldlabs.ai/fresh-mesh.glb', MAX_ENVIRONMENT_MESH_BYTES);
    expect(provider.exportMesh).toHaveBeenCalledTimes(1);
  });
  it('recovers interrupted submission only on an explicit export retry', async () => {
    const { store, project, provider, service } = await setup();
    await store.put('environment-mesh-jobs', 'world', { id: 'world', worldId: 'world', status: 'submitting', createdAt: new Date().toISOString() });
    await service.recover(); expect((await service.refresh('world')).status).toBe('failed');
    expect(provider.exportMesh).not.toHaveBeenCalled();
    expect((await service.create(project)).status).toBe('running'); expect(provider.exportMesh).toHaveBeenCalledTimes(1);
  });
  it('uses a saved download URL during a polling outage and reconnects an expired operation explicitly', async () => {
    const { service, store, project, provider } = await setup(); await service.create(project);
    provider.download = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue(modelFixture(true));
    await service.refresh('world');
    provider.pollMesh = vi.fn(async () => { throw new Error('Polling unavailable'); });
    expect((await service.create(project)).status).toBe('completed'); expect(provider.exportMesh).toHaveBeenCalledTimes(1);
    await store.put('environment-mesh-jobs', 'world', { id: 'world', worldId: 'world', operationId: 'expired', status: 'running', createdAt: new Date().toISOString() });
    provider.pollMesh = vi.fn(async () => { throw new AppError(502, 'WORLDLABS_OPERATION_NOT_FOUND', 'Operation expired'); });
    expect((await service.refresh('world')).status).toBe('failed'); expect(provider.exportMesh).toHaveBeenCalledTimes(1);
    expect((await service.create(project)).status).toBe('running'); expect(provider.exportMesh).toHaveBeenCalledTimes(2);
  });
  it('retries a failed remote operation only when explicitly requested', async () => {
    const { service, project, provider } = await setup(); await service.create(project);
    provider.pollMesh = vi.fn(async () => ({ operation_id: 'mesh-operation', done: true, error: { message: 'Mesh failed' } }));
    expect((await service.refresh('world')).error).toBe('Mesh failed'); await service.refresh('world');
    expect(provider.exportMesh).toHaveBeenCalledTimes(1); expect(provider.download).not.toHaveBeenCalled();
    expect((await service.create(project)).status).toBe('running'); expect(provider.exportMesh).toHaveBeenCalledTimes(2);
  });
  it('rejects missing references before exporting and invalid GLB results before storing assets', async () => {
    const { service, project, provider } = await setup();
    await expect(service.create({ ...project, environment: undefined })).rejects.toThrow('Create a Marble');
    await expect(service.create({ ...project, environment: { ...project.environment, assetId: 'missing' } })).rejects.toThrow('could not be found');
    expect(provider.exportMesh).not.toHaveBeenCalled();
    await service.create(project); provider.download = vi.fn(async () => Buffer.from('bad mesh'));
    const failed = await service.refresh('world'); expect(failed.status).toBe('failed'); expect(failed.assetId).toBeUndefined();
  });
  it('saves mesh references and view choice through projects and sets, and serves a GLB download', async () => {
    const { store, project, provider } = await setup();
    const { app } = await createApp({ dataDir: store.root, providers: mockProviders, worlds: provider });
    await request(app).get('/api/environment-mesh-jobs/world').expect(404);
    await request(app).post('/api/environment-mesh-jobs').send({ project }).expect(202);
    const job = (await request(app).get('/api/environment-mesh-jobs/world').expect(200)).body;
    const withMesh = { ...project, environment: { ...project.environment, meshAssetId: job.assetId, renderMode: 'mesh' } };
    await request(app).put(`/api/projects/${project.id}`).send(withMesh).expect(200);
    expect((await request(app).get(`/api/projects/${project.id}`)).body.environment).toEqual(withMesh.environment);
    const set = (await request(app).post('/api/sets').send({ name: 'Meshed workshop', project: withMesh }).expect(201)).body;
    const shot = (await request(app).post(`/api/sets/${set.id}/shots`).send({}).expect(201)).body;
    expect(shot.environment.meshAssetId).toBe(job.assetId); expect(shot.environment.renderMode).toBe('mesh');
    const download = await request(app).get(`/api/assets/${job.assetId}/file?download=1`).expect(200);
    expect(download.headers['content-disposition']).toMatch(/attachment;.*\.glb"$/);
    await request(app).put(`/api/projects/${project.id}`).send({ ...withMesh, environment: { ...withMesh.environment, meshAssetId: project.environment.assetId } }).expect(400);
    expect(() => environmentSchema.parse({ ...project.environment, renderMode: 'mesh' })).toThrow();
  });
  it('uses the documented export request and applies download limits to trusted URLs', async () => {
    const { store } = await setup(); vi.stubEnv('WORLDLABS_API_KEY', 'test-only');
    const fetch = vi.fn(async () => new Response(JSON.stringify(ready()))); vi.stubGlobal('fetch', fetch);
    await worldProvider(store).exportMesh('world');
    const [url, options] = (fetch.mock.calls as unknown as [string, RequestInit][])[0];
    expect(url).toBe('https://api.worldlabs.ai/marble/v1/worlds/world:export');
    expect(JSON.parse(options.body as string)).toEqual({ asset_type: 'mesh', format: 'glb', mesh_variant: 'textured' });
    fetch.mockImplementation(async () => new Response(new Uint8Array(4)));
    await expect(worldProvider(store).download('https://worldlabs.ai/mesh.glb', 2)).rejects.toThrow('exceeds');
    fetch.mockClear(); await expect(worldProvider(store).download('https://untrusted.example/mesh.glb')).rejects.toThrow('unsupported'); expect(fetch).not.toHaveBeenCalled();
  });
});
