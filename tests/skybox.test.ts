import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';
import { studio } from '../src/core/store';
import { createApp } from '../server/app';
import { mockProviders, referencePng } from './fixtures/providers';
import { panoramaExr, panoramaHdr, panoramaPng } from './fixtures/skybox';
import { inspectSkybox, skyboxDimensions, type Skybox } from '../src/core/skybox';
import { makeProject, parseProject, validateProject } from '../src/core/project';
import { projectPreview } from '../src/core/projectPreview';
import { sceneSignature } from '../src/core/proposals';

const settings: Skybox = { assetId: 'test-skybox', name: 'Sky.hdr', rotation: 0, brightness: 1, lighting: true, showFloor: false };
describe('skybox project state', () => {
  it('preserves old projects and round trips settings through history and previews', () => {
    const project = makeProject(); expect(parseProject(JSON.stringify(project))).toEqual(project);
    studio.openProject(project); studio.setSkybox(settings);
    const changed = studio.get().project;
    expect(parseProject(JSON.stringify(changed)).skybox).toEqual(settings);
    expect(projectPreview(changed).skybox).toEqual(settings);
    expect(sceneSignature(changed)).not.toBe(sceneSignature(project));
    studio.undo(); expect(studio.get().project.skybox).toBeUndefined();
    studio.redo(); expect(studio.get().project.skybox).toEqual(settings);
    studio.setSkybox(undefined); expect(studio.get().project.skybox).toBeUndefined();
    studio.undo(); expect(studio.get().project.skybox).toEqual(settings);
  });
  it('rejects invalid settings and unsupported dimensions before decoding', () => {
    for (const values of [{ rotation: NaN }, { brightness: -1 }, { lighting: 'true' }, { showFloor: null }, { assetId: '../bad' }])
      expect(() => validateProject({ ...makeProject(), skybox: { ...settings, ...values } })).toThrow('skybox');
    expect(() => skyboxDimensions(16384, 8192)).toThrow('8192');
    expect(() => inspectSkybox(panoramaPng(4, 4))).toThrow('2:1');
    expect(() => inspectSkybox(Buffer.from('broken'))).toThrow('valid');
  });
});
describe('skybox uploads', () => {
  let context: Awaited<ReturnType<typeof createApp>>, directory: string;
  beforeAll(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'composition-skybox-')); context = await createApp({ dataDir: directory, providers: mockProviders }); });
  afterAll(async () => { if (path.resolve(directory).startsWith(path.join(os.tmpdir(), 'composition-skybox-'))) await rm(directory, { recursive: true, force: true }); });
  it.each([['png', panoramaPng()], ['hdr', panoramaHdr], ['exr', panoramaExr()]] as const)('decodes and persists %s with a generic MIME type', async (format, bytes) => {
    expect(inspectSkybox(bytes).format).toBe(format);
    const uploaded = await request(context.app).post('/api/assets?role=skybox').set('Content-Type', 'application/octet-stream').send(bytes).expect(201);
    expect(uploaded.body).toMatchObject({ role: 'skybox', width: 4, height: 2 });
    const project = { ...makeProject(), skybox: { ...settings, assetId: uploaded.body.id } };
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
    expect((await request(context.app).get(`/api/projects/${project.id}`)).body.skybox).toEqual(project.skybox);
    const file = await request(context.app).get(`/api/assets/${uploaded.body.id}/file`).expect(200);
    expect(file.headers['content-type']).toContain(uploaded.body.mimeType);
  });
  it('rejects wrong roles, corrupt pixels, bad dimensions, and missing assets', async () => {
    const truncatedHdr = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 8\n');
    for (const bytes of [Buffer.from('no image'), panoramaPng(4, 4), panoramaPng().subarray(0, 40), panoramaHdr.subarray(0, 44), Buffer.concat([truncatedHdr, Buffer.from([2, 2, 0, 8, 136, 128])])])
      await request(context.app).post('/api/assets?role=skybox').set('Content-Type', 'application/octet-stream').send(bytes).expect(400);
    const reference = await request(context.app).post('/api/assets?role=reference').set('Content-Type', 'image/png').send(referencePng).expect(201);
    const project = { ...makeProject(), skybox: { ...settings, assetId: reference.body.id } };
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(400);
    project.skybox.assetId = 'missing-skybox';
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(404);
  });
});
