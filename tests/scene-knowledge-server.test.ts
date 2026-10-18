import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import ffmpeg from 'ffmpeg-static';
import { createApp } from '../server/app';
import { analyzeSceneKnowledge } from '../server/sceneKnowledge';
import { liveProviders } from '../server/providers';
import { FileStore } from '../server/storage';
import { makeProject } from '../src/core/project';
import { makeSceneKnowledge, sceneEnvironmentRequest, sceneKnowledgeSignature, type SceneKnowledge } from '../src/core/sceneKnowledge';
import { mockProviders, referencePng } from './fixtures/providers';
import { mockWorlds } from './fixtures/environment';
import { Environments } from '../server/environments';
import type { DirectorInput } from '../src/core/director';

const dirs: string[] = [];
async function context() { const dir = await mkdtemp(path.join(os.tmpdir(), 'composition-knowledge-')); dirs.push(dir); return createApp({ dataDir: dir, providers: mockProviders, worlds: mockWorlds() }); }
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function knowledge(store: FileStore): Promise<SceneKnowledge> {
  const asset = await store.asset(referencePng, 'image/png', 'reference');
  return { ...makeSceneKnowledge(), sources: [{ id: 'source', assetId: asset.id, label: 'Cup composition', kind: 'image', role: 'composition', enabled: true }], anchorSourceId: 'source' };
}
const response = (facts: unknown) => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ facts }) }] } }] });
describe('Scene Knowledge API', () => {
  it('analyzes actual reference bytes and validates evidence before returning editable facts', async () => {
    const { app, store } = await context(), scene = await knowledge(store); vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => response([{ text: 'The cup sits on the front of the table.', sourceIds: ['source'], certainty: 'observed' }])); vi.stubGlobal('fetch', fetchMock);
    const result = await request(app).post('/api/scene-knowledge/analyze').send({ knowledge: scene }).expect(200);
    expect(result.body).toEqual([{ id: expect.any(String), text: 'The cup sits on the front of the table.', sourceIds: ['source'], certainty: 'observed', locked: false }]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.contents[0].parts[2].inlineData.data).toBe(referencePng.toString('base64'));
    expect(body.systemInstruction.parts[0].text).toContain('Never invent physical dimensions');
    expect(body.contents[0].parts[1].text).toContain('compositionAnchor');
  });
  it('rejects nonexistent evidence, missing configuration and malformed analysis without changing knowledge', async () => {
    const { app, store } = await context(), scene = await knowledge(store); vi.stubEnv('GEMINI_API_KEY', '');
    await request(app).post('/api/scene-knowledge/analyze').send({ knowledge: scene }).expect(503);
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn(async () => response([{ text: 'A fact with invented evidence', sourceIds: ['unknown-image'], certainty: 'observed' }])));
    await expect(analyzeSceneKnowledge(store, scene)).rejects.toMatchObject({ code: 'INVALID_SCENE_ANALYSIS' });
    scene.sources[0].enabled = false;
    await request(app).post('/api/scene-knowledge/analyze').send({ knowledge: scene }).expect(400);
    expect(scene.facts).toEqual([]);
  });
  it('creates worlds idempotently, preserves actual submitted inputs, and persists their graph assets', async () => {
    const { app, store } = await context(), scene = await knowledge(store), project = makeProject();
    const input = { id: 'world-job', projectId: project.id, ...sceneEnvironmentRequest(scene, 'Café') };
    const first = await request(app).post('/api/environment-jobs').send(input).expect(202);
    const second = await request(app).post('/api/environment-jobs').send(input).expect(202);
    expect(second.body).toEqual(first.body);
    await request(app).post('/api/environment-jobs').send({ ...input, prompt: 'Different scene' }).expect(409);
    const completed = await request(app).get('/api/environment-jobs/world-job').expect(200);
    expect(completed.body.status).toBe('completed');
    scene.run = { id: input.id, request: sceneEnvironmentRequest(scene, 'Café'), signature: sceneKnowledgeSignature(scene), job: completed.body, applied: true };
    project.sceneKnowledge = scene; project.environment = completed.body.environment;
    await request(app).put(`/api/projects/${project.id}`).send(project).expect(200);
    const fresh = await createApp({ dataDir: store.root, providers: mockProviders, worlds: mockWorlds() });
    expect((await request(fresh.app).get(`/api/projects/${project.id}`).expect(200)).body.sceneKnowledge).toEqual(scene);
    scene.sources[0].assetId = completed.body.environment.assetId;
    const invalid = await request(app).put(`/api/projects/${project.id}`).send(project).expect(400);
    expect(invalid.body.error.code).toBe('ASSET_ROLE');
  });
  it('validates direct environment requests and does not accept empty or conflicting image input', async () => {
    const { app } = await context();
    const base = { id: 'job', projectId: 'project', name: 'Café', prompt: '', quality: 'standard' };
    await request(app).post('/api/environment-jobs').send(base).expect(400);
    await request(app).post('/api/environment-jobs').send({ ...base, sourceAssetId: 'one', sourceAssetIds: ['two'] }).expect(400);
    await request(app).post('/api/scene-knowledge/analyze').send({ knowledge: { ...makeSceneKnowledge(), unexpected: true } }).expect(400);
  });
  it('retains recoverable operations and stops polling terminal provider failures', async () => {
    const { store } = await context(), provider = mockWorlds(), service = new Environments(store, provider);
    const poll = vi.spyOn(provider, 'poll');
    await service.create('recoverable', 'project', { name: 'Café', prompt: 'Café', quality: 'draft' });
    poll.mockRejectedValueOnce(new Error('Connection lost'));
    expect(await service.refresh('recoverable')).toMatchObject({ status: 'failed', operationId: expect.any(String) });
    expect((await service.get('recoverable')).terminalFailure).toBeUndefined();
    expect((await service.refresh('recoverable')).status).toBe('completed');
    await service.create('terminal', 'project', { name: 'Café', prompt: 'Café', quality: 'draft' });
    poll.mockResolvedValueOnce({ done: true, error: { message: 'Provider rejected this scene' } });
    expect(await service.refresh('terminal')).toMatchObject({ status: 'failed', terminalFailure: true });
    poll.mockClear();
    expect((await new Environments(store, provider).refresh('terminal')).terminalFailure).toBe(true);
    expect(poll).not.toHaveBeenCalled();
  });
  it('sends graph media and preservation instructions to the live Director provider', async () => {
    const { store } = await context(), scene = await knowledge(store); vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ kind: 'message', message: 'I can see the cup.' }) }] } }] })); vi.stubGlobal('fetch', fetchMock);
    const input: DirectorInput = { sessionId: 'session', project: { ...makeProject(), sceneKnowledge: scene }, context: { time: 0, objectId: null, clipId: null, placement: null }, messages: [], text: 'What can you see?' };
    await liveProviders(store).director(input);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string), contextData = JSON.parse(body.contents[0].parts[0].text);
    expect(contextData.sceneKnowledge.preserve).toEqual({ product: true, composition: true });
    expect(contextData.references[0].assetId).toBe(scene.sources[0].assetId);
    expect(body.contents[0].parts[2].inlineData.data).toBe(referencePng.toString('base64'));
  });
  it('normalizes an existing video and exposes selected frame bytes and timestamps for scene conditioning', async () => {
    const { app, store } = await context(), file = path.join(store.root, 'fixture.mp4');
    await promisify(execFile)(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=24', '-t', '2', '-an', '-c:v', 'libx264', file], { timeout: 30000, windowsHide: true });
    const uploaded = await request(app).post('/api/scene-knowledge/video').set('Content-Type', 'video/mp4').send(await readFile(file)).expect(201);
    expect(uploaded.body.asset).toMatchObject({ role: 'scene-video', mimeType: 'video/mp4', duration: 2 });
    expect(uploaded.body.frames).toHaveLength(3); expect(uploaded.body.frames.map((frame: { time: number }) => frame.time)).toEqual([0, 1, 1.7916666666666667]);
    for (const frame of uploaded.body.frames) expect((await store.requireAsset(frame.assetId)).role).toBe('reference');
    await request(app).get(`/api/assets/${uploaded.body.asset.id}/file`).set('Range', 'bytes=0-31').expect(206);
    await request(app).post('/api/scene-knowledge/video').set('Content-Type', 'video/mp4').send(Buffer.from('invalid')).expect(400);
  }, 30000);
  it('stores bounded motion references without generating unused image frames', async () => {
    const { app, store } = await context(), file = path.join(store.root, 'motion.mp4');
    const generate = (duration: number) => promisify(execFile)(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=24', '-t', String(duration), '-an', '-c:v', 'libx264', file], { timeout: 30000, windowsHide: true });
    await generate(2);
    const uploaded = await request(app).post('/api/motion-reference').set('Content-Type', 'video/mp4').send(await readFile(file)).expect(201);
    expect(uploaded.body).toMatchObject({ role: 'scene-video', mimeType: 'video/mp4', duration: 2 });
    expect(await store.list('assets')).toHaveLength(1);
    await request(app).get(`/api/assets/${uploaded.body.id}/file`).set('Range', 'bytes=0-31').expect(206);
    await generate(11);
    expect((await request(app).post('/api/motion-reference').set('Content-Type', 'video/mp4').send(await readFile(file)).expect(400)).body.error.code).toBe('SCENE_VIDEO_DURATION');
    await request(app).post('/api/motion-reference').set('Content-Type', 'video/mp4').send(Buffer.from('invalid')).expect(400);
  }, 30000);
});
