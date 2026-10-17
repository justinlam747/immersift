import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { routeDirectorReferences, validateDirectorReferences } from '../server/directorReferences';
import { FileStore } from '../server/storage';
import { liveProviders } from '../server/providers';
import { worldProvider, Environments } from '../server/environments';
import { makeProject } from '../src/core/project';
import { directorInputSchema, type DirectorAction, type DirectorInput } from '../src/core/director';
import { environmentRequestSchema, validateEnvironmentInput } from '../src/core/environment';
import { referencePng, mockProviders } from './fixtures/providers';
import { mockWorlds } from './fixtures/environment';
import { Director } from '../server/director';
import { DirectorAssets } from '../server/directorAssets';

const dirs: string[] = [];
async function store() { const dir = await mkdtemp(path.join(os.tmpdir(), 'director-reference-')); dirs.push(dir); const fs = new FileStore(dir); await fs.init(); return fs; }
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const input = (): DirectorInput => ({ sessionId: 'session', project: makeProject(), messages: [], text: 'Follow the reference image', references: [{ assetId: 'reference', label: 'Workshop' }], context: { time: 0, objectId: null, clipId: null, placement: null } });
const environment: DirectorAction = { kind: 'generate_environment', name: 'Workshop', prompt: 'Invented bright room without furniture', quality: 'standard' };

describe('Director reference routing', () => {
  it('accepts eight references in requests, history and environment sources, and rejects nine', () => {
    const references = Array.from({ length: 8 }, (_, i) => ({ assetId: `view-${i}`, label: `View ${i}` }));
    const request = { ...input(), references, messages: [{ role: 'user', text: 'Follow the reference images', references }] };
    expect(directorInputSchema.safeParse(request).success).toBe(true);
    const ninth = [...references, { assetId: 'extra', label: 'Extra' }];
    expect(directorInputSchema.safeParse({ ...request, references: ninth }).success).toBe(false);
    expect(directorInputSchema.safeParse({ ...request, messages: [{ ...request.messages[0], references: ninth }] }).success).toBe(false);
    const action = routeDirectorReferences({ ...request, text: 'Follow the reference images' } as DirectorInput, [environment])[0];
    expect(action).toMatchObject({ sourceAssetIds: references.map(ref => ref.assetId) });
    const { kind: _kind, ...sources } = action as Extract<DirectorAction, { kind: 'generate_environment' }>;
    expect(environmentRequestSchema.safeParse(sources).success).toBe(true);
    expect(() => validateEnvironmentInput(sources)).not.toThrow();
    const excess = { ...sources, sourceAssetIds: ninth.map(ref => ref.assetId) };
    expect(environmentRequestSchema.safeParse(excess).success).toBe(false);
    expect(() => validateEnvironmentInput(excess)).toThrow('eight');
  });
  it.each([4, 5, 8])('sends %i selected images with reconstruction enabled above four', async count => {
    const fs = await store(), pixels = Array.from({ length: count }, (_, i) => Buffer.concat([referencePng, Buffer.from(`view-${i}`)]));
    const assets = await Promise.all(pixels.map(bytes => fs.asset(bytes, 'image/png', 'reference')));
    vi.stubEnv('WORLDLABS_API_KEY', 'test');
    const fetch = vi.fn(async () => Response.json({ operation_id: 'operation' })); vi.stubGlobal('fetch', fetch);
    await worldProvider(fs).submit({ name: 'Room', prompt: '', quality: 'standard', sourceAssetIds: assets.map(asset => asset.id), referenceMode: 'follow' });
    expect(fetch).toHaveBeenCalledOnce();
    const body = JSON.parse((fetch.mock.calls as unknown as [string, RequestInit][])[0][1].body as string);
    expect(body.world_prompt).toEqual({ type: 'multi-image', ...(count > 4 ? { reconstruct_images: true } : {}), multi_image_prompt: pixels.map(bytes => ({ content: { source: 'data_base64', data_base64: bytes.toString('base64'), extension: 'png' } })) });
  });
  it('binds an omitted reference, discards invented text and unrequested scene edits', () => {
    expect(routeDirectorReferences({ ...input(), environmentQuality: 'draft' }, [environment, { kind: 'camera_pose', position: [0, 2, 4], rotation: [0, 0, 0] }])).toEqual([{ ...environment, prompt: '', sourceAssetId: 'reference', referenceMode: 'follow', quality: 'draft' }]);
  });
  it('preserves explicit user modifications rather than model-authored text', () => {
    const request = { ...input(), text: 'Follow the reference image but make the walls red' };
    expect(routeDirectorReferences(request, [environment])[0]).toMatchObject({ prompt: request.text, sourceAssetId: 'reference' });
  });
  it.each(['Create an environment from this reference image', 'Follow the reference image exactly', 'Build a world using the reference image', 'Follow the reference image, please', 'Create an environment matching the reference image', 'Could you please follow the reference image for the environment?'])('keeps a plain reference-following request image-only: %s', text => {
    expect(routeDirectorReferences({ ...input(), text }, [environment, { kind: 'camera_pose', position: [0, 2, 4], rotation: [0, 0, 0] }])).toEqual([{ ...environment, prompt: '', sourceAssetId: 'reference', referenceMode: 'follow' }]);
  });
  it('does not bind a room reference to a new text-described foreground prop', () => {
    const prop: DirectorAction = { kind: 'generate_object', objectId: 'chair', name: 'Chair', prompt: 'A red chair', dimensions: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] };
    const actions = routeDirectorReferences({ ...input(), text: 'Follow the room reference and add a generated red chair' }, [environment, prop]);
    expect(actions[0]).toMatchObject({ sourceAssetId: 'reference' }); expect(actions[1]).not.toHaveProperty('sourceAssetId');
    expect(routeDirectorReferences({ ...input(), text: 'Create this chair' }, [prop])[0]).toMatchObject({ sourceAssetId: 'reference' });
    expect(routeDirectorReferences({ ...input(), text: 'Generate a red chair' }, [prop])[0]).not.toHaveProperty('sourceAssetId');
  });
  it('combines environment references while keeping ambiguous prop sources explicit and rejecting invented sources', () => {
    const multiple = { ...input(), text: 'Follow the reference images', references: [...input().references!, { assetId: 'other', label: 'Room back' }] };
    expect(routeDirectorReferences(multiple, [environment])[0]).toMatchObject({ sourceAssetIds: ['reference', 'other'], prompt: '', referenceMode: 'follow' });
    expect(routeDirectorReferences(multiple, [{ ...environment, sourceAssetId: 'reference' }])[0]).toMatchObject({ sourceAssetIds: ['reference', 'other'] });
    expect(routeDirectorReferences({ ...multiple, text: 'Create an environment following the reference image' }, [{ ...environment, sourceAssetId: 'reference' }])[0]).toMatchObject({ sourceAssetIds: ['reference', 'other'], prompt: '' });
    expect(routeDirectorReferences({ ...multiple, text: 'Use Workshop alone for the environment' }, [{ ...environment, sourceAssetId: 'reference' }])[0]).toMatchObject({ sourceAssetId: 'reference' });
    const prop: DirectorAction = { kind: 'generate_object', objectId: 'chair', name: 'Chair', prompt: 'Chair', dimensions: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] };
    expect(() => routeDirectorReferences(multiple, [prop])).toThrow('Which reference');
    expect(() => routeDirectorReferences(input(), [{ ...environment, sourceAssetId: 'invented' }])).toThrow('not attached');
    expect(() => routeDirectorReferences({ ...input(), references: [] }, [{ ...environment, sourceAssetId: 'invented' }])).toThrow('not attached');
    expect(() => routeDirectorReferences({ ...input(), references: [] }, [{ ...environment, prompt: '', referenceMode: 'follow' }])).toThrow('Choose a reference');
    expect(() => routeDirectorReferences(input(), [{ ...environment, sourceAssetIds: ['reference', 'invented'] }])).toThrow('not attached');
    expect(() => routeDirectorReferences(input(), [{ ...environment, sourceAssetId: 'reference', sourceAssetIds: ['reference'] }])).toThrow('not both');
  });
  it('preserves selected subsets, user modifications and saved multi-image sources in follow-up requests', () => {
    const refs = ['front', 'back', 'side'].map(assetId => ({ assetId, label: assetId }));
    const request = { ...input(), references: refs, text: 'Use front and back but make the walls red' };
    const result = routeDirectorReferences(request, [{ ...environment, sourceAssetIds: ['front', 'back'] }])[0];
    expect(result).toMatchObject({ sourceAssetIds: ['front', 'back'], prompt: request.text });
    const project = { ...input().project, environment: { assetId: 'splat', name: 'Room', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'Room', prompt: '', quality: 'standard', sourceAssetIds: ['front', 'back'], referenceMode: 'follow', worldId: 'world', model: 'marble-1.1' } } } as DirectorInput['project'];
    expect(routeDirectorReferences({ ...request, project, references: [] }, [result])[0]).toMatchObject({ sourceAssetIds: ['front', 'back'] });
  });
  it.each(['Follow the references', 'Use references', 'Create an environment from references', 'Use these images'])('uses every attached view for a generic multi-reference request: %s', text => {
    const request = { ...input(), text, references: [{ assetId: 'front', label: 'front.png' }, { assetId: 'back', label: 'back.png' }] };
    expect(routeDirectorReferences(request, [{ ...environment, sourceAssetId: 'front' }])).toEqual([{ ...environment, prompt: '', sourceAssetIds: ['front', 'back'], referenceMode: 'follow' }]);
  });
  it('validates missing assets, duplicate attachments, MIME and combined size', async () => {
    const fs = await store();
    await expect(validateDirectorReferences(fs, input())).rejects.toMatchObject({ status: 404 });
    const ref = await fs.asset(referencePng, 'image/png', 'reference'); const body = { ...input(), references: [{ assetId: ref.id, label: 'Room' }] };
    await validateDirectorReferences(fs, body);
    await expect(validateDirectorReferences(fs, { ...body, references: [...body.references, ...body.references] })).rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE' });
    await fs.put('assets', ref.id, { ...ref, size: 30_000_001 });
    await expect(validateDirectorReferences(fs, body)).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    await fs.put('assets', ref.id, { ...ref, mimeType: 'video/mp4' });
    await expect(validateDirectorReferences(fs, body)).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
  });
  it('sends labeled reference pixels separately from the editor screenshot to Gemini', async () => {
    const fs = await store(), ref = await fs.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('GEMINI_API_KEY', 'test');
    const fetch = vi.fn(async () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'message', message: 'Ready' }) }] } }] })); vi.stubGlobal('fetch', fetch);
    await liveProviders(fs).director({ ...input(), references: [{ assetId: ref.id, label: 'Room' }], image: 'data:image/jpeg;base64,YQ==' });
    const body = JSON.parse((fetch.mock.calls as unknown as [string, RequestInit][])[0][1].body as string), parts = body.contents[0].parts;
    expect(parts).toContainEqual({ inlineData: { mimeType: 'image/png', data: referencePng.toString('base64') } });
    expect(parts).toContainEqual({ inlineData: { mimeType: 'image/jpeg', data: 'YQ==' } });
    expect(JSON.stringify(parts)).toContain('Room');
  });
  it('submits image-only worlds and retains reference provenance without paying twice', async () => {
    const fs = await store(), ref = await fs.asset(referencePng, 'image/png', 'reference'); vi.stubEnv('WORLDLABS_API_KEY', 'test');
    const fetch = vi.fn(async () => Response.json({ operation_id: 'operation' })); vi.stubGlobal('fetch', fetch);
    const request = { name: 'Room', prompt: '', quality: 'standard' as const, referenceMode: 'follow' as const, sourceAssetId: ref.id };
    await worldProvider(fs).submit(request);
    const body = JSON.parse((fetch.mock.calls as unknown as [string, RequestInit][])[0][1].body as string);
    expect(body.world_prompt.type).toBe('image'); expect(body.world_prompt).not.toHaveProperty('text_prompt');
    expect(body.world_prompt.image_prompt.data_base64).toBe(referencePng.toString('base64'));
    await expect(worldProvider(fs).submit({ ...request, sourceAssetId: undefined })).rejects.toThrow('Choose a reference');
    const service = new Environments(fs, mockWorlds()); await service.create('job', 'project', request);
    expect((await service.refresh('job')).environment?.provenance).toMatchObject(request);
  });
  it.each(['standard', 'draft'] as const)('submits all selected reference pixels in one %s multi-image request and retries idempotently', async quality => {
    const fs = await store(), front = await fs.asset(referencePng, 'image/png', 'reference'), back = await fs.asset(Buffer.concat([referencePng, Buffer.from('back')]), 'image/png', 'reference');
    vi.stubEnv('WORLDLABS_API_KEY', 'test');
    const fetch = vi.fn(async () => Response.json({ operation_id: 'operation' })); vi.stubGlobal('fetch', fetch);
    const request = { name: 'Room', prompt: '', quality, sourceAssetIds: [front.id, back.id], referenceMode: 'follow' as const };
    await worldProvider(fs).submit(request);
    const body = JSON.parse((fetch.mock.calls as unknown as [string, RequestInit][])[0][1].body as string);
    expect(body.model).toBe(quality === 'draft' ? 'marble-1.0-draft' : 'marble-1.1');
    expect(body.world_prompt).toEqual({ type: 'multi-image', multi_image_prompt: [referencePng, Buffer.concat([referencePng, Buffer.from('back')])].map(bytes => ({ content: { source: 'data_base64', data_base64: bytes.toString('base64'), extension: 'png' } })) });
    await worldProvider(fs).submit({ ...request, prompt: 'Make the walls red' });
    expect(JSON.parse((fetch.mock.calls as unknown as [string, RequestInit][])[1][1].body as string).world_prompt.text_prompt).toBe('Make the walls red');
    const provider = mockWorlds(), submit = vi.spyOn(provider, 'submit'), service = new Environments(fs, provider);
    await service.create('multi-job', 'project', request);
    await new Environments(fs, provider).create('multi-job', 'project', JSON.parse(JSON.stringify(request)));
    expect(submit).toHaveBeenCalledTimes(1);
    await expect(service.create('multi-job', 'project', { ...request, sourceAssetIds: [back.id, front.id] })).rejects.toMatchObject({ code: 'ID_CONFLICT' });
    const saved = (await service.refresh('multi-job')).environment!;
    expect(saved.provenance).toMatchObject(request);
    expect(saved.provenance.sourceAssetId).toBeUndefined();
    await service.create('modified-job', 'project', { ...request, prompt: 'Red walls' });
    await expect(service.create('modified-job', 'project', { name: request.name, prompt: 'Red walls', quality })).rejects.toMatchObject({ code: 'ID_CONFLICT' });
  });
  it('validates every multi-image asset before submitting or creating a durable job', async () => {
    const fs = await store(), ref = await fs.asset(referencePng, 'image/png', 'reference'), provider = mockWorlds(), submit = vi.spyOn(provider, 'submit'), service = new Environments(fs, provider);
    const request = { name: 'Room', prompt: '', quality: 'standard' as const, sourceAssetIds: [ref.id, 'missing'] };
    await expect(service.create('multi-job', 'project', request)).rejects.toMatchObject({ status: 404 });
    const wrong = await fs.asset(Buffer.from('video'), 'video/mp4', 'reference');
    await expect(service.create('multi-job', 'project', { ...request, sourceAssetIds: [ref.id, wrong.id] })).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    await fs.put('assets', ref.id, { ...ref, size: 30_000_001 });
    await expect(service.create('multi-job', 'project', { ...request, sourceAssetIds: [ref.id] })).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    expect(submit).not.toHaveBeenCalled(); expect(await fs.list('environments')).toEqual([]);
  });
  it('normalizes the proposal before storing it and never starts generation during planning', async () => {
    const fs = await store(), ref = await fs.asset(referencePng, 'image/png', 'reference'), providers = mockProviders(fs);
    providers.director = async () => ({ kind: 'proposal', message: 'Room', actions: [environment] });
    const assets = { prepare: vi.fn() };
    const director = new Director(fs, providers, { create: vi.fn(), get: vi.fn() }, assets as unknown as DirectorAssets);
    const result = await director.turn({ ...input(), references: [{ assetId: ref.id, label: 'Room' }] });
    expect(result.proposal?.actions[0]).toMatchObject({ sourceAssetId: ref.id, prompt: '', referenceMode: 'follow' });
    expect(assets.prepare).not.toHaveBeenCalled();
  });
  it('sends a referenced prop directly to mesh generation without a concept image', async () => {
    const fs = await store(), ref = await fs.asset(referencePng, 'image/png', 'reference'), model = await fs.asset(Buffer.from('mesh'), 'model/gltf-binary', 'model');
    const create = vi.fn(async (_input: unknown) => ({ id: 'mesh-job', status: 'completed', modelAssetId: model.id }));
    const objects = { create, get: vi.fn() } as any, characters = { create: vi.fn(), get: vi.fn(), resume: vi.fn() };
    const assets = new DirectorAssets(fs, objects, characters, 0);
    const action: DirectorAction = { kind: 'generate_object', objectId: 'chair', name: 'Chair', prompt: 'Chair', sourceAssetId: ref.id, dimensions: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] };
    const result = await assets.prepare(action, makeProject(), {}, 'execution', async () => {});
    expect(create).toHaveBeenCalledTimes(1); expect(create.mock.calls[0][0]).toMatchObject({ stage: 'mesh', sourceAssetId: ref.id });
    expect(result).toMatchObject({ modelAssetId: model.id, referenceAssetIds: [ref.id] });
  });
});
