import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { routeDirectorReferences, validateDirectorReferences } from '../server/directorReferences';
import { FileStore } from '../server/storage';
import { liveProviders } from '../server/providers';
import { worldProvider, Environments } from '../server/environments';
import { makeProject } from '../src/core/project';
import type { DirectorAction, DirectorInput } from '../src/core/director';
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
  it('asks for a source when multiple references are ambiguous and rejects invented sources', () => {
    expect(() => routeDirectorReferences({ ...input(), references: [...input().references!, { assetId: 'other', label: 'Chair' }] }, [environment])).toThrow('Which reference');
    expect(() => routeDirectorReferences(input(), [{ ...environment, sourceAssetId: 'invented' }])).toThrow('not attached');
    expect(() => routeDirectorReferences({ ...input(), references: [] }, [{ ...environment, sourceAssetId: 'invented' }])).toThrow('not attached');
    expect(() => routeDirectorReferences({ ...input(), references: [] }, [{ ...environment, prompt: '', referenceMode: 'follow' }])).toThrow('Choose a reference');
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
