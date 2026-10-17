import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { FileStore } from '../server/storage';
import { exportSceneFile, importSceneFile } from '../server/sceneFiles';
import { makeObject, makeProject } from '../src/core/project';
import { seedSceneKnowledge } from '../src/core/sceneKnowledge';
import { sceneAssetReferences } from '../src/core/sceneFile';
import { sceneSignature } from '../src/core/proposals';
import { createApp } from '../server/app';
import { mockProviders, referencePng } from './fixtures/providers';

describe('portable scene files', () => {
  let directory: string, source: FileStore, target: FileStore;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'immersift-scene-files-'));
    source = new FileStore(path.join(directory, 'source')); target = new FileStore(path.join(directory, 'target'));
    await source.init(); await target.init();
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
  async function bundle(project = makeProject()) {
    const exported = await exportSceneFile(source, project);
    const bytes = await readFile(exported.file); await unlink(exported.file);
    return bytes;
  }
  function mutate(bytes: Buffer, update: (manifest: any) => void) {
    const offset = 14, length = bytes.readUInt32LE(10);
    const manifest = JSON.parse(bytes.subarray(offset, offset + length).toString()); update(manifest);
    const json = Buffer.from(JSON.stringify(manifest)), header = Buffer.from(bytes.subarray(0, offset));
    header.writeUInt32LE(json.length, 10);
    return Buffer.concat([header, json, bytes.subarray(offset + length)]);
  }

  it('restores scene data and all media into an empty workspace as separate projects', async () => {
    const project = makeProject(); project.name = 'Portable take';
    const image = await source.asset(referencePng, 'image/png', 'reference');
    const asset = async (role: Parameters<FileStore['asset']>[2], mime = 'model/gltf-binary') => (await source.asset(Buffer.from(`fixture-${role}`), mime, role)).id;
    project.objects[0].modelAssetId = await asset('character');
    project.objects[0].appearance = { preset: 'mannequin', textureAssetId: await asset('texture', 'image/png') };
    project.objects[0].referenceAssetIds = [image.id];
    const box = makeObject('box'); box.modelAssetId = await asset('model'); project.objects.push(box);
    project.environment = { assetId: await asset('environment', 'application/octet-stream'), colliderAssetId: await asset('collider'), meshAssetId: await asset('environment-mesh'), thumbnailAssetId: image.id,
      name: 'World', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'World', prompt: 'World', model: 'marble', quality: 'standard', worldId: 'world', sourceAssetId: image.id } };
    project.sceneKnowledge = seedSceneKnowledge(project.environment, project.id);
    project.sceneKnowledge.sources.push({ id: 'scene-video', assetId: await asset('scene-video', 'video/mp4'), label: 'Scene video', kind: 'video', role: 'style', enabled: true, frames: [{ assetId: image.id, time: 0, enabled: true }] });
    project.skybox = { assetId: await asset('skybox', 'image/png'), name: 'Sky', rotation: 0, brightness: 1, lighting: false, showFloor: true };
    const guide = await asset('guide', 'video/mp4'), output = await asset('output', 'video/mp4');
    await source.put('assets', guide, { ...await source.requireAsset(guide), firstFrameAssetId: image.id });
    project.generation = { guideAssetId: guide, outputGuideAssetId: guide, sourceSignature: 'test', jobId: 'old-job', outputAssetId: output,
      imageAssetIds: [image.id], imageSources: { [image.id]: guide }, baselineAssetId: image.id, imageRequest: { id: 'old-image-job', prompt: 'Test' } };
    const bytes = await bundle(project);
    const imported = await importSceneFile(target, bytes);
    const repeated = await importSceneFile(target, bytes);
    expect(imported.id).not.toBe(project.id); expect(repeated.id).not.toBe(imported.id);
    expect(imported).toEqual({ ...project, id: imported.id, sceneKnowledge: { ...project.sceneKnowledge,
      run: { ...project.sceneKnowledge.run, job: { ...project.sceneKnowledge.run!.job, projectId: imported.id } } },
      generation: { ...project.generation, jobId: undefined, imageRequest: undefined } });
    for (const ref of sceneAssetReferences(imported)) {
      expect(await target.requireAsset(ref.id, ref.role)).toMatchObject({ id: ref.id, role: ref.role });
      expect(await readFile(target.file('assets', ref.id, 'bin'))).toEqual(await readFile(source.file('assets', ref.id, 'bin')));
    }
    expect((await target.requireAsset(guide)).firstFrameAssetId).toBe(image.id);
    expect((await target.list('projects')).length).toBe(2);
  });

  it('rejects corrupted bytes, truncated files, duplicates, missing dependencies, unsafe metadata and unsupported versions before saving', async () => {
    const project = makeProject(), image = await source.asset(referencePng, 'image/png', 'reference');
    project.objects[0].referenceAssetIds = [image.id]; const bytes = await bundle(project);
    const damaged = Buffer.from(bytes); damaged[damaged.length - 1] ^= 1;
    const files = [damaged, bytes.subarray(0, bytes.length - 1), Buffer.concat([bytes, Buffer.from('extra')]),
      mutate(bytes, m => { m.assets.push(m.assets[0]); }), mutate(bytes, m => { m.assets = []; }),
      mutate(bytes, m => { m.version = 2; }), mutate(bytes, m => { m.assets[0].mimeType = 'text/html'; }),
      mutate(bytes, m => { m.assets[0].id = '../escape'; }), Buffer.from('invalid')];
    for (const file of files) await expect(importSceneFile(target, file)).rejects.toThrow();
    expect(await target.list('projects')).toEqual([]); expect(await target.list('assets')).toEqual([]);
  });

  it('fails visibly when an asset is absent and leaves no temporary export files', async () => {
    const project = makeProject(); project.objects[0].referenceAssetIds = ['missing'];
    await expect(bundle(project)).rejects.toThrow('could not be found');
    expect(await readdir(path.join(source.root, 'tmp'))).toEqual([]);
  });

  it.each([true, false])('preserves guide freshness in a package (current: %s)', async current => {
    const project = makeProject();
    const guide = await source.asset(Buffer.from('guide'), 'video/mp4', 'guide');
    project.generation = { guideAssetId: guide.id, sourceSignature: current ? sceneSignature(project) : 'already-stale', jobId: 'original-job' };
    const imported = await importSceneFile(target, await bundle(project));
    expect(imported.generation!.sourceSignature).toBe(current ? sceneSignature(imported) : 'already-stale');
    expect(imported.generation!.jobId).toBeUndefined();
  });

  it('rejects incorrect retained asset roles and corrupted server bytes before downloading', async () => {
    const project = makeProject();
    const guide = await source.asset(Buffer.from('guide'), 'video/mp4', 'guide');
    project.generation = { guideAssetId: guide.id, sourceSignature: 'test', outputGuideAssetId: (await source.asset(referencePng, 'image/png', 'reference')).id };
    await expect(bundle(project)).rejects.toThrow('Expected a guide asset');
    delete project.generation.outputGuideAssetId;
    await writeFile(source.file('assets', guide.id, 'bin'), Buffer.from('other'));
    await expect(bundle(project)).rejects.toThrow('damaged');
    expect(await readdir(path.join(source.root, 'tmp'))).toEqual([]);
  });

  it('exports and imports through the binary API and rejects invalid uploads', async () => {
    const { app } = await createApp({ dataDir: source.root, providers: mockProviders });
    const exported = await request(app).post('/api/scene-files/export').send(makeProject()).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(exported.headers['content-disposition']).toContain('.immersift');
    const result = await request(app).post('/api/scene-files/import').set('Content-Type', 'application/octet-stream').send(exported.body).expect(201);
    expect((await request(app).get(`/api/projects/${result.body.id}`).expect(200)).body).toEqual(result.body);
    await request(app).post('/api/scene-files/import').set('Content-Type', 'application/octet-stream').send(Buffer.from('bad')).expect(400);
    await request(app).post('/api/scene-files/import').set('Origin', 'https://untrusted.example').send('bad').expect(403);
  });
});
