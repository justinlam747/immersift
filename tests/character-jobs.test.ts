import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { CharacterJobs } from '../server/characterJobs';
import { tripoProvider, downloadCharacter, type TripoProvider } from '../server/tripo';
import { mockProviders } from './fixtures/providers';
import { characterFixture } from './fixtures/character';
import { inspectCharacter } from '../src/core/characterAsset';
import { makeProject, uid } from '../src/core/project';
import type { CharacterJob, CharacterJobInput } from '../src/core/characterGeneration';

describe('Tripo character jobs', () => {
  let directory: string, context: Awaited<ReturnType<typeof createApp>>, project = makeProject();
  const submit = vi.fn<TripoProvider['submit']>(), poll = vi.fn<TripoProvider['poll']>(), download = vi.fn<TripoProvider['download']>();
  beforeEach(async () => {
    submit.mockReset().mockImplementation(async stage => `task_${stage}`);
    poll.mockReset().mockImplementation(async id => ({ task_id: id, status: 'success', progress: 100, output: { riggable: true, rig_type: 'biped', model_url: 'https://cdn.tripo3d.ai/character.glb' } }));
    download.mockReset().mockResolvedValue(await characterFixture());
    directory = await mkdtemp(path.join(os.tmpdir(), 'composition-character-test-'));
    context = await createApp({ dataDir: directory, providers: store => ({ ...mockProviders(store), configured: { ...mockProviders(store).configured, tripo: true }, tripo: { submit, poll, download } }) });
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
  it('generates, checks and rigs once, then saves a reusable character and downloadable GLB', async () => {
    const body = input();
    await Promise.all([request(context.app).post('/api/character-jobs').send(body).expect(202), request(context.app).post('/api/character-jobs').send(body).expect(202)]);
    const job = await finished(body.id);
    expect(submit.mock.calls).toEqual([['generate', body.prompt], ['check', 'task_generate'], ['rig', 'task_generate']]);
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
  it('does not spend on rigging an incompatible character and does not retry failed jobs automatically', async () => {
    poll.mockImplementation(async id => ({ task_id: id, status: 'success', output: { riggable: false, rig_type: 'quadruped' } }));
    const body = input(); await request(context.app).post('/api/character-jobs').send(body).expect(202);
    expect((await finished(body.id, 'failed')).errorCode).toBe('NOT_HUMANOID');
    await request(context.app).post('/api/character-jobs').send(body).expect(202);
    expect(submit).toHaveBeenCalledTimes(2); expect(download).not.toHaveBeenCalled();
  });
  it('recovers a known rig task after restart without submitting again and flags uncertain submissions', async () => {
    const known: CharacterJob = { ...input(), status: 'running', stage: 'rig', progress: 50, createdAt: new Date().toISOString(), taskIds: { generate: 'task_generate', check: 'task_check', rig: 'task_rig' } };
    const uncertain: CharacterJob = { ...input(), status: 'running', stage: 'generate', submitting: 'generate', progress: 0, createdAt: known.createdAt, taskIds: {} };
    await context.store.put('character-jobs', known.id, known); await context.store.put('character-jobs', uncertain.id, uncertain);
    await new CharacterJobs(context.store, { submit, poll, download }, 1).recover();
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
    await finished(body.id); expect(submit).toHaveBeenCalledTimes(3); expect(download).toHaveBeenCalledTimes(2);
  });
  it('uses the documented Tripo endpoints and keeps credentials off downloads', async () => {
    vi.stubEnv('TRIPO_API_KEY', 'test-secret');
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data: { task_id: 'task_test' } })));
    vi.stubGlobal('fetch', fetch);
    const provider = tripoProvider(); await provider.submit('generate', 'A clothed human');
    expect(fetch.mock.calls[0][0]).toBe('https://openapi.tripo3d.ai/v3/generation/text-to-model');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ model: 'v3.1-20260211', face_limit: 30000, texture: true });
    fetch.mockResolvedValue(new Response(JSON.stringify({ code: 0, data: { task_id: 'task_rig' } })));
    await provider.submit('rig', 'task_test');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ input: 'task_test', model: 'v1.0-20240301', rig_type: 'biped', spec: 'mixamo', out_format: 'glb' });
    await expect(downloadCharacter('https://127.0.0.1/private')).rejects.toThrow('non-public');
    await expect(downloadCharacter('http://cdn.tripo3d.ai/model.glb')).rejects.toThrow('unsupported');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
