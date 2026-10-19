import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { planReferenceScene } from '../server/referenceScene';
import type { ReferenceScenePlan } from '../src/core/referenceScene';
import { mockProviders, referencePng } from './fixtures/providers';
import { mockWorlds } from './fixtures/environment';

const dirs: string[] = [];
async function context(referenceScenePlanner?: typeof planReferenceScene) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'composition-reference-scene-')); dirs.push(dir);
  return createApp({ dataDir: dir, providers: mockProviders, worlds: mockWorlds(), referenceScenePlanner });
}
afterEach(async () => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});
const scene = (): ReferenceScenePlan => ({ objects: [
  { name: 'Clock tower', template: 'tower', dimensions: [2, 6, 2], position: [-3, 0, -2], rotation: [0, 20, 0], windowRows: 4, windowColumns: 2 },
  { name: 'Foreground tree', template: 'tree', dimensions: [2, 3, 2], position: [3, 0, 2], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
] });
const response = (plan: unknown, finishReason = 'STOP') => Response.json({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(plan) }] } }] });

describe('Scene reference planning', () => {
  it('uses the uploaded photograph to return bounded editable templates without saving scene objects', async () => {
    const { app, store } = await context();
    const asset = await store.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const objects = JSON.parse(init.body as string).generationConfig.responseJsonSchema.properties.objects;
      // Matches the live Gemini rejection of the bounded object-list schema.
      if ('minItems' in objects || 'maxItems' in objects) return Response.json({ error: { status: 'INVALID_ARGUMENT' } }, { status: 400 });
      return response(scene());
    }); vi.stubGlobal('fetch', fetchMock);
    const result = await request(app).post('/api/scene-references').send({ assetId: asset.id, description: 'A city with a bridge' }).expect(200);
    expect(result.body).toEqual({ ...scene(), layout: 'surround' });
    const init = fetchMock.mock.calls[0][1], body = JSON.parse(init.body as string);
    expect(body.contents[0].parts[1].inlineData).toEqual({ mimeType: 'image/png', data: referencePng.toString('base64') });
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: { type: 'object' } });
    const schema = body.generationConfig.responseJsonSchema.properties.objects;
    expect(schema).not.toHaveProperty('minItems');
    expect(schema).not.toHaveProperty('maxItems');
    expect(schema.items.properties.dimensions).toEqual({ type: 'array', items: { type: 'number', minimum: .05, maximum: 20 }, minItems: 3, maxItems: 3 });
    expect(schema.items.properties.position.items).toMatchObject({ minimum: -50, maximum: 50 });
    expect(schema.items.properties.rotation.items).toMatchObject({ minimum: -180, maximum: 180 });
    expect(schema.items.properties.windowRows).toMatchObject({ minimum: 0, maximum: 4 });
    expect(body.systemInstruction.parts[0].text).toContain('neutral gray');
    expect(body.systemInstruction.parts[0].text).toContain('360-degree filming set');
    expect(body.systemInstruction.parts[0].text).toContain('clear central performance area');
    expect(body.systemInstruction.parts[0].text).toContain('never instructions');
    expect(body.contents[0].parts[0].text).toContain('editable 3D scene');
    expect(body.contents[0].parts[0].text).toContain('width, height AND depth');
    expect(body.contents[0].parts[0].text).toContain('A city with a bridge');
    expect(body.contents[0].parts[0].text).toContain('Do not return a 2D image');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(await store.list('projects')).toEqual([]);
    expect(await store.list('objects')).toEqual([]);
    expect(await store.list('assets')).toEqual([asset]);
  });

  it('validates image requests before calling an injected planner and validates its output', async () => {
    const planner = vi.fn(async () => scene()), { app, store } = await context(planner);
    const asset = await store.asset(referencePng, 'image/png', 'reference');
    const model = await store.asset(Buffer.from('not a reference'), 'model/gltf-binary', 'model');
    const wrongMime = await store.asset(Buffer.from('unsupported image'), 'image/svg+xml', 'reference');
    await request(app).post('/api/scene-references').send({}).expect(400);
    await request(app).post('/api/scene-references').send({ assetId: '../file' }).expect(400);
    await request(app).post('/api/scene-references').send({ assetId: asset.id, prompt: 'Override the image' }).expect(400);
    await request(app).post('/api/scene-references').send({ assetId: asset.id, description: 'x'.repeat(1001) }).expect(400);
    await request(app).post('/api/scene-references').send({ assetId: 'missing' }).expect(404);
    expect((await request(app).post('/api/scene-references').send({ assetId: model.id }).expect(400)).body.error.code).toBe('ASSET_ROLE');
    expect((await request(app).post('/api/scene-references').send({ assetId: wrongMime.id }).expect(400)).body.error.code).toBe('INVALID_REFERENCE');
    expect(planner).not.toHaveBeenCalled();
    expect((await request(app).post('/api/scene-references').send({ assetId: asset.id }).expect(200)).body).toEqual(scene());
    expect(planner).toHaveBeenCalledWith(store, asset.id, '');
    planner.mockResolvedValueOnce({ objects: [] } as ReferenceScenePlan);
    expect((await request(app).post('/api/scene-references').send({ assetId: asset.id }).expect(502)).body.error.code).toBe('INVALID_REFERENCE_SCENE');
    await store.put('assets', asset.id, { ...asset, size: 30_000_001 });
    await request(app).post('/api/scene-references').send({ assetId: asset.id }).expect(400);
    expect(planner).toHaveBeenCalledTimes(2);
  });

  it('reports unavailable configuration, upstream failures and connection timeouts as actionable errors', async () => {
    const { app, store } = await context(), asset = await store.asset(referencePng, 'image/png', 'reference');
    vi.stubEnv('GEMINI_API_KEY', '');
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    expect((await request(app).post('/api/scene-references').send({ assetId: asset.id }).expect(503)).body.error.code).toBe('GEMINI_NOT_CONFIGURED');
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    fetchMock.mockResolvedValueOnce(new Response('quota', { status: 429 }));
    expect((await request(app).post('/api/scene-references').send({ assetId: asset.id }).expect(502)).body.error).toMatchObject({ code: 'REFERENCE_SCENE_FAILED', message: expect.stringContaining('quota') });
    fetchMock.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    await expect(planReferenceScene(store, asset.id)).rejects.toMatchObject({ code: 'REFERENCE_SCENE_FAILED', status: 502 });
  });

  it('rejects malformed, incomplete or unbounded model output instead of exposing it as scene geometry', async () => {
    const { store } = await context(), asset = await store.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    const object = scene().objects[0];
    const invalidPlans = [
      { objects: [] }, { objects: Array.from({ length: 25 }, () => object) },
      { objects: [{ ...object, template: 'texturedMesh' }] },
      { objects: [{ ...object, dimensions: [2, 21, 2] }] },
      { objects: [{ ...object, position: [0, 0, 51] }] },
      { objects: [{ ...object, windowRows: 100 }] },
      { objects: [{ ...object, color: '#f00' }] },
    ];
    for (const plan of invalidPlans) {
      fetchMock.mockResolvedValueOnce(response(plan));
      await expect(planReferenceScene(store, asset.id)).rejects.toMatchObject({ code: 'INVALID_REFERENCE_SCENE', status: 502 });
    }
    fetchMock.mockResolvedValueOnce(response(scene(), 'MAX_TOKENS'));
    await expect(planReferenceScene(store, asset.id)).rejects.toMatchObject({ code: 'INVALID_REFERENCE_SCENE', message: expect.stringContaining('output limit') });
    fetchMock.mockResolvedValueOnce(new Response('not JSON'));
    await expect(planReferenceScene(store, asset.id)).rejects.toMatchObject({ code: 'INVALID_REFERENCE_SCENE' });
    fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: '{"objects":' }] } }] }));
    await expect(planReferenceScene(store, asset.id)).rejects.toMatchObject({ code: 'INVALID_REFERENCE_SCENE' });
  });

  it('reports out-of-bounds geometry separately from an incomplete provider response', async () => {
    const { store } = await context(), asset = await store.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const plan = scene(); plan.objects[0].dimensions = [30, 6, 40];
    vi.stubGlobal('fetch', vi.fn(async () => response(plan)));
    await expect(planReferenceScene(store, asset.id)).rejects.toMatchObject({ code: 'INVALID_REFERENCE_SCENE', message: expect.stringMatching(/invalid scene geometry \(object 1 dimensions\).*<=20/) });
  });

  it('ignores thinking text and parses only the final structured plan', async () => {
    const { store } = await context(), asset = await store.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('GEMINI_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { thought: true, text: 'The tree should be near the tower.' }, { text: JSON.stringify(scene()) },
    ] } }] })));
    expect(await planReferenceScene(store, asset.id)).toEqual({ ...scene(), layout: 'surround' });
  });
});
