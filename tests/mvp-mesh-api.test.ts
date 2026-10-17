import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { makeCamera, makeProject, validateProject } from '../src/core/project';
import { sceneAssetReferences } from '../src/core/sceneFile';
import { modelFixture } from './fixtures/model';
import { mockProviders } from './fixtures/providers';

describe('MVP imported mesh environments', () => {
  let directory: string, context: Awaited<ReturnType<typeof createApp>>;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'immersift-mvp-mesh-api-'));
    context = await createApp({ dataDir: directory, providers: mockProviders });
  });
  afterEach(async () => { const resolved = path.resolve(directory); if (resolved.startsWith(path.join(os.tmpdir(), 'immersift-mvp-mesh-api-'))) await rm(resolved, { recursive: true, force: true }); });

  it('imports a static GLB with persistent identity, saves its world scale and reopens it after server restart', async () => {
    const bytes = modelFixture(true, [20, 6, 15]);
    const imported = await request(context.app).post('/api/environments/mesh/import?name=Park.glb').set('Content-Type', 'model/gltf-binary').send(bytes).expect(201);
    const duplicate = await request(context.app).post('/api/environments/mesh/import?name=Park.glb').set('Content-Type', 'model/gltf-binary').send(bytes).expect(201);
    const environment = imported.body;
    expect(environment).toMatchObject({ name: 'Park', format: 'glb', renderMode: 'mesh', scale: 1, metricScale: 1,
      position: [0, 0, 0], rotation: [0, 0, 0], provenance: { source: 'imported', filename: 'Park.glb' } });
    expect(environment.assetId).toBe(environment.meshAssetId);
    expect(duplicate.body.assetId).toBe(environment.assetId);
    expect(await context.store.requireAsset(environment.assetId, 'environment-mesh')).toMatchObject({ mimeType: 'model/gltf-binary', size: bytes.length });
    expect(await readFile(context.store.file('assets', environment.assetId, 'bin'))).toEqual(bytes);
    const project = { ...makeProject(), objects: [], camera: makeCamera(), environment };
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
    const reopened = await createApp({ dataDir: directory, providers: mockProviders });
    const saved = (await request(reopened.app).get(`/api/projects/${project.id}`).expect(200)).body;
    expect(validateProject(saved)).toEqual(project);
    expect(sceneAssetReferences(saved)).toEqual([{ id: environment.assetId, role: 'environment-mesh' }]);
    await request(reopened.app).get(`/api/assets/${environment.assetId}/file`).set('Range', 'bytes=0-11').expect(206);
  });

  it('rejects malformed models and incompatible filename formats before creating persistent assets', async () => {
    await request(context.app).post('/api/environments/mesh/import?name=Park.glb').set('Content-Type', 'model/gltf-binary').send(Buffer.from('not a model')).expect(400);
    await request(context.app).post('/api/environments/mesh/import?name=Park.gltf').set('Content-Type', 'model/gltf-binary').send(modelFixture()).expect(400);
    await request(context.app).post('/api/environments/mesh/import?name=Park.glb').set('Content-Type', 'application/json').send({ model: 'path.glb' }).expect(400);
    expect(await context.store.list('assets')).toEqual([]);
    expect(await context.store.list('projects')).toEqual([]);
  });
});
