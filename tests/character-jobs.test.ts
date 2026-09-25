import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { CharacterJobs } from '../server/characterJobs';
import { falCharacterProvider, downloadCharacter, type CharacterProvider } from '../server/characterProvider';
import { prepareMeshyCharacter, prepareTripoCharacter } from '../server/characterModels';
import { inspectModel } from '../src/core/modelAsset';
import { modelFixture } from './fixtures/model';
import { Quaternion, Vector3 } from 'three';
import { mockProviders } from './fixtures/providers';
import { characterFixture } from './fixtures/character';
import { inspectCharacter } from '../src/core/characterAsset';
import { makeProject, uid } from '../src/core/project';
import { CHARACTER_PIPELINE, type CharacterJob, type CharacterJobInput } from '../src/core/characterGeneration';

describe('fal Tripo + Meshy character jobs', () => {
  let directory: string, context: Awaited<ReturnType<typeof createApp>>, project = makeProject();
  const prepareRig = vi.fn<CharacterProvider['prepareRig']>(), submit = vi.fn<CharacterProvider['submit']>(), poll = vi.fn<CharacterProvider['poll']>(), download = vi.fn<CharacterProvider['download']>();
  beforeEach(async () => {
    prepareRig.mockReset().mockResolvedValue('https://fal.media/forward.glb');
    submit.mockReset().mockImplementation(async stage => `task_${stage}`);
    poll.mockReset().mockImplementation(async () => ({ status: 'success', modelUrl: 'https://fal.media/character.glb' }));
    download.mockReset().mockResolvedValue(await characterFixture());
    directory = await mkdtemp(path.join(os.tmpdir(), 'composition-character-test-'));
    context = await createApp({ dataDir: directory, providers: store => ({ ...mockProviders(store), configured: { ...mockProviders(store).configured, characters: true }, characters: { prepareRig, submit, poll, download } }) });
    project = makeProject(); await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
  });
  afterEach(async () => {
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    if (path.resolve(directory).startsWith(path.join(os.tmpdir(), 'composition-character-test-'))) await rm(directory, { recursive: true, force: true });
  });
  const input = (): CharacterJobInput => ({ id: uid(), projectId: project.id, name: 'Test person', prompt: 'A person wearing a blue shirt' });
  async function finished(id: string, status = 'completed') {
    await vi.waitFor(async () => expect((await context.store.get<CharacterJob>('character-jobs', id)).status).toBe(status));
    return context.store.get<CharacterJob>('character-jobs', id);
  }
  it('generates and rigs once, then saves a reusable character and downloadable GLB', async () => {
    const body = input();
    await Promise.all([request(context.app).post('/api/character-jobs').send(body).expect(202), request(context.app).post('/api/character-jobs').send(body).expect(202)]);
    const job = await finished(body.id);
    expect(submit.mock.calls).toEqual([['generate', body.prompt], ['rig', 'https://fal.media/forward.glb']]);
    expect(prepareRig).toHaveBeenCalledWith('https://fal.media/character.glb');
    expect(job.rigModelUrl).toBe('https://fal.media/forward.glb');
    await request(context.app).post('/api/character-jobs').send({ ...body, prompt: 'Changed' }).expect(409);
    project.objects[0].modelAssetId = job.modelAssetId;
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
    const { name, kind, dimensions, referenceAssetIds, modelAssetId } = project.objects[0];
    await request(context.app).post('/api/objects').send({ name, kind, dimensions, referenceAssetIds, modelAssetId }).expect(201);
    await request(context.app).post('/api/objects').send({ name, kind: 'box', dimensions, referenceAssetIds, modelAssetId }).expect(400);
    const file = await request(context.app).get(`/api/assets/${modelAssetId}/file?download=1`).expect(200);
    expect(file.headers['content-disposition']).toMatch(/attachment.*\.glb/);
    expect((await request(context.app).get(`/api/character-jobs?projectId=${project.id}`)).body).toHaveLength(1);
  });
  it('does not spend on rigging when generation fails or retry failed jobs automatically', async () => {
    poll.mockImplementation(async () => ({ status: 'failed' }));
    const body = input(); await request(context.app).post('/api/character-jobs').send(body).expect(202);
    expect((await finished(body.id, 'failed')).errorCode).toBe('CHARACTER_TASK_FAILED');
    await request(context.app).post('/api/character-jobs').send(body).expect(202);
    expect(submit).toHaveBeenCalledTimes(1); expect(download).not.toHaveBeenCalled();
  });
  it('recovers a known rig task after restart without submitting again and flags uncertain submissions', async () => {
    const known: CharacterJob = { ...input(), pipeline: CHARACTER_PIPELINE, status: 'running', stage: 'rig', progress: 50, createdAt: new Date().toISOString(), taskIds: { generate: 'task_generate', rig: 'task_rig' } };
    const uncertain: CharacterJob = { ...input(), pipeline: CHARACTER_PIPELINE, status: 'running', stage: 'generate', submitting: 'generate', progress: 0, createdAt: known.createdAt, taskIds: {} };
    await context.store.put('character-jobs', known.id, known); await context.store.put('character-jobs', uncertain.id, uncertain);
    await new CharacterJobs(context.store, { prepareRig, submit, poll, download }, 1).recover();
    await finished(known.id); expect((await finished(uncertain.id, 'failed')).errorCode).toBe('SUBMISSION_UNCERTAIN'); expect(submit).not.toHaveBeenCalled();
  });
  it('rejects unsupported bones and missing skin weights instead of publishing an unusable model', async () => {
    download.mockResolvedValue(await characterFixture(document => { document.nodes.find((node: any) => node.name === 'mixamorig:LeftArm').name = 'UnknownArm'; }));
    const body = input(); await request(context.app).post('/api/character-jobs').send(body).expect(202);
    const result = await finished(body.id, 'failed'); expect(result.errorCode).toBe('UNSUPPORTED_CHARACTER'); expect(result.modelAssetId).toBeUndefined();
    expect(() => inspectCharacter(Buffer.from('not GLB'))).toThrow();
    const missing = await characterFixture(document => { delete document.meshes[0].primitives[0].attributes.WEIGHTS_0; });
    expect(() => inspectCharacter(missing)).toThrow('skin weights');
  });
  it('resumes a failed download using the saved rig task without another paid submission', async () => {
    download.mockRejectedValueOnce(new Error('temporary network failure'));
    const body = input(); await request(context.app).post('/api/character-jobs').send(body).expect(202);
    expect((await finished(body.id, 'failed')).recoverable).toBe(true);
    await Promise.all([request(context.app).post(`/api/character-jobs/${body.id}/resume`).send({}).expect(202), request(context.app).post(`/api/character-jobs/${body.id}/resume`).send({}).expect(202)]);
    await finished(body.id); expect(submit).toHaveBeenCalledTimes(2); expect(download).toHaveBeenCalledTimes(2);
    expect(prepareRig).toHaveBeenCalledTimes(1);
  });
  it('resumes interrupted orientation preparation without regenerating the character', async () => {
    prepareRig.mockRejectedValueOnce(new Error('upload interrupted'));
    const body = input(); await request(context.app).post('/api/character-jobs').send(body).expect(202);
    expect((await finished(body.id, 'failed')).recoverable).toBe(true);
    expect(submit.mock.calls).toEqual([['generate', body.prompt]]);
    await request(context.app).post(`/api/character-jobs/${body.id}/resume`).send({}).expect(202);
    await finished(body.id);
    expect(submit.mock.calls).toEqual([['generate', body.prompt], ['rig', 'https://fal.media/forward.glb']]);
  });
  it('uses fal endpoints, hands the generated GLB URL to Meshy, and never downloads with credentials', async () => {
    vi.stubEnv('FAL_KEY', 'test-secret');
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    const fetch = vi.fn().mockImplementation(async () => json({ request_id: 'task_test' }));
    vi.stubGlobal('fetch', fetch);
    const provider = falCharacterProvider(); await provider.submit('generate', 'A clothed human');
    expect(String(fetch.mock.calls[0][0])).toContain('queue.fal.run/tripo3d/h3.1/text-to-3d');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ face_limit: 30000, texture: true, pbr: true, quad: false, texture_quality: 'standard', geometry_quality: 'standard' });
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Key test-secret');
    await provider.submit('rig', 'https://fal.media/generated.glb');
    expect(String(fetch.mock.calls[1][0])).toContain('queue.fal.run/fal-ai/meshy/rigging');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ model_url: 'https://fal.media/generated.glb', height_meters: 1.7, enable_animation: false });
    fetch.mockImplementationOnce(async () => json({ status: 'IN_QUEUE' }));
    expect(await provider.poll('generate', 'task_test')).toEqual({ status: 'queued' });
    fetch.mockImplementationOnce(async () => json({ status: 'COMPLETED' })).mockImplementationOnce(async () => json({ model_urls: { glb: { url: 'https://fal.media/generated.glb' } } }));
    expect(await provider.poll('generate', 'task_test')).toEqual({ status: 'success', modelUrl: 'https://fal.media/generated.glb' });
    fetch.mockImplementationOnce(async () => json({ status: 'COMPLETED' })).mockImplementationOnce(async () => json({ rigged_character_glb: { url: 'https://fal.media/rigged.glb' }, animation_glb: { url: 'https://fal.media/animated.glb' } }));
    expect(await provider.poll('rig', 'task_rig')).toEqual({ status: 'success', modelUrl: 'https://fal.media/rigged.glb' });
    fetch.mockImplementationOnce(async () => json({ detail: 'Provider rejected rig' }, 422));
    expect(await provider.poll('rig', 'task_rig')).toEqual({ status: 'failed' });
    await expect(downloadCharacter('https://127.0.0.1/private')).rejects.toThrow('non-public');
    await expect(downloadCharacter('http://fal.media/model.glb')).rejects.toThrow('unsupported');
    fetch.mockImplementationOnce(async () => new Response(new Uint8Array([1, 2, 3])));
    await downloadCharacter('https://1.1.1.1/model.glb');
    expect(fetch.mock.calls.at(-1)![1].headers).toBeUndefined();
  });
  it('does not send legacy direct-Tripo request IDs to fal after restart or resume', async () => {
    const legacy: CharacterJob = { ...input(), status: 'running', stage: 'check', progress: 0, createdAt: new Date().toISOString(), taskIds: { generate: 'old_task' } };
    const failed: CharacterJob = { ...legacy, id: uid(), status: 'failed', recoverable: true };
    await context.store.put('character-jobs', legacy.id, legacy); await context.store.put('character-jobs', failed.id, failed);
    const manager = new CharacterJobs(context.store, { prepareRig, submit, poll, download }, 1);
    await manager.recover(); await manager.resume(failed.id);
    expect((await finished(legacy.id, 'failed')).errorCode).toBe('LEGACY_CHARACTER_JOB');
    expect((await finished(failed.id, 'failed')).recoverable).toBe(false);
    expect(submit).not.toHaveBeenCalled(); expect(poll).not.toHaveBeenCalled();
  });
  it.each(['generate', 'rig'] as const)('never retries a paid %s submission after HTTP or network failure', async stage => {
    vi.stubEnv('FAL_KEY', 'test-secret');
    const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 503 })); vi.stubGlobal('fetch', fetch);
    const provider = falCharacterProvider(), value = stage === 'generate' ? 'A human' : 'https://fal.media/generated.glb';
    await expect(provider.submit(stage, value)).rejects.toThrow('HTTP 503');
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockReset().mockRejectedValue(new TypeError('fetch failed'));
    await expect(provider.submit(stage, value)).rejects.toThrow('fetch failed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('rotates Tripo X-forward into Meshy Z-forward without altering geometry or textures', () => {
    const original = modelFixture(true), bytes = prepareTripoCharacter(original), model = inspectModel(bytes);
    const root = model.nodes[model.scenes[model.scene].nodes[0]];
    const forward = new Vector3(1, 0, 0).applyQuaternion(new Quaternion().fromArray(root.rotation));
    expect(forward.distanceTo(new Vector3(0, 0, 1))).toBeLessThan(.00001);
    expect(root.children).toEqual([0]);
    expect(model.nodes[0]).toEqual(inspectModel(original).nodes[0]);
    expect(bytes.subarray(20 + bytes.readUInt32LE(12))).toEqual(original.subarray(20 + original.readUInt32LE(12)));
  });
  it('normalizes Meshy spine names and strips its default clip without changing skin or binary data', async () => {
    const original = await characterFixture(model => {
      model.nodes.find((node: any) => node.name === 'mixamorig:Spine').name = 'Spine02';
      model.nodes.find((node: any) => node.name === 'DEF-spine.002').name = 'Spine01';
      model.nodes.find((node: any) => node.name === 'mixamorig:Spine2').name = 'Spine';
      model.animations = [{ name: 'Armature|clip0|baselayer', channels: [], samplers: [] }];
    });
    const prepared = prepareMeshyCharacter(original), model = inspectCharacter(prepared);
    expect(model.animations).toBeUndefined();
    expect(model.nodes.some((node: any) => node.name === 'Spine2')).toBe(true);
    expect(prepared.subarray(20 + prepared.readUInt32LE(12))).toEqual(original.subarray(20 + original.readUInt32LE(12)));
    expect(prepareMeshyCharacter(prepared)).toBe(prepared);
    expect(() => prepareMeshyCharacter(Buffer.from('not GLB'))).toThrow();
  });
  it.each(['prepare', 'download'])('marks malformed GLBs during %s as terminal while keeping network errors resumable', async stage => {
    if (stage === 'prepare') prepareRig.mockImplementation(async () => { prepareTripoCharacter(Buffer.from('bad GLB')); return ''; });
    else download.mockImplementation(async () => prepareMeshyCharacter(Buffer.from('bad GLB')));
    const body = input(); await request(context.app).post('/api/character-jobs').send(body).expect(202);
    const job = await finished(body.id, 'failed');
    expect(job.errorCode).toBe('UNSUPPORTED_CHARACTER'); expect(job.recoverable).toBe(false);
  });
});
