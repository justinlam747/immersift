import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { refineOutputPrompt } from '../server/promptRefinement';
import { makeProject } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';
import { referencePng, mockProviders } from './fixtures/providers';

describe('Gemini output prompt refinement', () => {
  let directory: string, context: Awaited<ReturnType<typeof createApp>>;
  beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'composition-prompt-test-')); context = await createApp({ dataDir: directory, providers: mockProviders }); vi.stubEnv('GEMINI_API_KEY', 'test-key'); });
  afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); if (path.resolve(directory).startsWith(path.join(os.tmpdir(), 'composition-prompt-test-'))) await rm(directory, { recursive: true, force: true }); });
  async function prepared() {
    const project = makeProject(), frame = await context.store.asset(referencePng, 'image/png', 'reference');
    const guide = await context.store.asset(Buffer.from('guide'), 'video/mp4', 'guide');
    await context.store.put('assets', guide.id, { ...guide, firstFrameAssetId: frame.id });
    project.generation = { guideAssetId: guide.id, sourceSignature: sceneSignature(project) }; return project;
  }
  it.each(['take', 'object'] as const)('optimizes a workflow %s prompt before any reference video exists', async target => {
    const project = makeProject(), result = await mockProviders(context.store).refinePrompt(project, target, 'A ceramic mug');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refineOutputPrompt(context.store, project, target, 'A ceramic mug')).toEqual(result);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.systemInstruction.parts[0].text).toContain(target === 'object' ? 'one isolated static 3D object' : 'saved take controls every camera movement');
    expect(body.contents[0].parts).toHaveLength(1);
    expect(JSON.parse(body.contents[0].parts[0].text)).toMatchObject({ target, request: 'A ceramic mug' });
  });
  it('analyzes intent with the local bank and actual first-frame bytes, returning a validated editable draft', async () => {
    const project = await prepared();
    const uploaded = Buffer.concat([referencePng, Buffer.from('uploaded visual reference')]);
    const asset = await context.store.asset(uploaded, 'image/png', 'reference');
    project.generation!.imageAssetIds = [asset.id]; project.generation!.uploadedImageAssetIds = [asset.id];
    const result = await mockProviders(context.store).refinePrompt(project, 'video', 'toy hero');
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'ignore this' }, { text: JSON.stringify(result) }] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refineOutputPrompt(context.store, project, 'video', 'toy hero', 'previous draft')).toEqual(result);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.systemInstruction.parts[0].text).toContain('Infer from meaning');
    expect(body.systemInstruction.parts[0].text).toContain('distortion');
    expect(JSON.parse(body.contents[0].parts[0].text)).toMatchObject({ request: 'toy hero', previous: 'previous draft', target: 'video' });
    expect(body.contents[0].parts[1].inlineData.data).toBe(referencePng.toString('base64'));
    expect(body.contents[0].parts[3].inlineData.data).toBe(uploaded.toString('base64'));
    expect(project.generation!.instructions).toBeUndefined();
    project.generation!.videoModel = 'seedance-fast';
    await refineOutputPrompt(context.store, project, 'video', 'toy hero');
    const videoInstruction = JSON.parse(fetchMock.mock.calls[1][1].body).systemInstruction.parts[0].text;
    expect(videoInstruction).toContain('The saved motion guide controls movement and timing');
    expect(videoInstruction).toContain('motion following the guide');
  });
  it('rejects malformed or blocked responses and stale guides without overwriting the user prompt', async () => {
    const project = await prepared(); project.generation!.instructions = 'Original';
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: '{}' }] } }] })).mockResolvedValueOnce(new Response('quota', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(refineOutputPrompt(context.store, project, 'baseline', 'clay')).rejects.toMatchObject({ code: 'INVALID_REFINED_PROMPT' });
    await expect(refineOutputPrompt(context.store, project, 'baseline', 'clay')).rejects.toMatchObject({ code: 'PROMPT_REFINEMENT_FAILED' });
    project.objects[0].position[0] += 1;
    await expect(refineOutputPrompt(context.store, project, 'baseline', 'clay')).rejects.toMatchObject({ code: 'STALE_GUIDE' });
    expect(fetchMock).toHaveBeenCalledTimes(2); expect(project.generation!.instructions).toBe('Original');
  });
  it('validates the API boundary and offers drafts for both fields', async () => {
    const project = await prepared();
    for (const target of ['video', 'baseline']) {
      const result = await request(context.app).post('/api/output-prompts').send({ project, target, prompt: 'Toy hero' }).expect(200);
      expect(result.body.prompt).toContain('Toy hero'); expect(result.body.qualities.camera).toBeTruthy();
    }
    await request(context.app).post('/api/output-prompts').send({ project, target: 'other', prompt: 'Toy hero' }).expect(400);
    await request(context.app).post('/api/output-prompts').send({ project, target: 'video', prompt: ' ' }).expect(400);
  });
  it('optimizes a scene description without a guide using only connected references and evidence', async () => {
    const project = makeProject(), asset = await context.store.asset(referencePng, 'image/png', 'reference');
    project.sceneKnowledge = { ...makeSceneKnowledge(), brief: 'The same cup in a café', anchorSourceId: 'disconnected',
      sources: [{ id: 'cup', assetId: asset.id, label: 'Cup', kind: 'image', role: 'product', enabled: true }, { id: 'disconnected', assetId: 'not-loaded', label: 'Other room', kind: 'image', role: 'composition', enabled: true }],
      facts: [{ id: 'visible', text: 'The cup is ceramic.', sourceIds: ['cup'], certainty: 'observed', locked: true }, { id: 'other', text: 'Unconnected room detail', sourceIds: ['disconnected'], certainty: 'observed', locked: true }],
      graph: { nodes: ['brief', 'understanding', 'source-cup', 'source-disconnected'], edges: [{ source: 'brief', target: 'understanding' }, { source: 'source-cup', target: 'understanding' }] } };
    project.sceneKnowledge.sources.push({ id: 'disabled', assetId: 'not-loaded', label: 'Disabled reference', kind: 'image', role: 'product', enabled: false });
    project.sceneKnowledge.facts.push({ id: 'disabled-fact', text: 'Disabled reference detail', sourceIds: ['disabled'], certainty: 'observed', locked: true });
    project.sceneKnowledge.graph!.nodes.push('source-disabled');
    project.sceneKnowledge.graph!.edges.push({ source: 'source-disabled', target: 'understanding' });
    const refined = await mockProviders(context.store).refinePrompt(project, 'scene', 'A ceramic cup in the same café.');
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(refined) }] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refineOutputPrompt(context.store, project, 'scene', project.sceneKnowledge.brief)).toEqual(refined);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body), parts = body.contents[0].parts;
    expect(body.systemInstruction.parts[0].text).toContain('one static 3D environment');
    expect(body.systemInstruction.parts[0].text).toContain('never invent illegible branding');
    expect(parts[2].inlineData.data).toBe(referencePng.toString('base64'));
    expect(parts).toHaveLength(3);
    expect(JSON.parse(parts[0].text).facts.map((fact: { text: string }) => fact.text)).toEqual(['The cup is ceramic.']);
    project.sceneKnowledge.sources.push({ id: 'anchor', assetId: asset.id, label: 'Selected composition', kind: 'image', role: 'composition', enabled: true });
    project.sceneKnowledge.graph!.nodes.push('source-anchor');
    project.sceneKnowledge.graph!.edges.push({ source: 'source-anchor', target: 'understanding' });
    project.sceneKnowledge.anchorSourceId = 'anchor';
    await refineOutputPrompt(context.store, project, 'scene', project.sceneKnowledge.brief);
    const anchored = JSON.parse(fetchMock.mock.calls[1][1].body).contents[0].parts;
    expect(JSON.parse(anchored[1].text).compositionAnchor).toBe(false);
    expect(JSON.parse(anchored[3].text)).toMatchObject({ sourceId: 'anchor', compositionAnchor: true });
    project.sceneKnowledge.graph!.edges = [];
    await refineOutputPrompt(context.store, project, 'scene', project.sceneKnowledge.brief);
    const standalone = JSON.parse(fetchMock.mock.calls[2][1].body).contents[0].parts;
    expect(standalone).toHaveLength(1); expect(JSON.parse(standalone[0].text).facts).toEqual([]);
    fetchMock.mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ ...refined, prompt: 'x'.repeat(2001) }) }] } }] }));
    await expect(refineOutputPrompt(context.store, project, 'scene', 'A cup')).rejects.toMatchObject({ code: 'INVALID_REFINED_PROMPT' });
    expect(project.sceneKnowledge.brief).toBe('The same cup in a café');
    await request(context.app).post('/api/output-prompts').send({ project: makeProject(), target: 'scene', prompt: 'A cup in a café' }).expect(200);
  });
});
