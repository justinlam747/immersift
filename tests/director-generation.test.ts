import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { mockProviders } from './fixtures/providers';
import { panoramaPng } from './fixtures/skybox';
import { applyDirectorActions, directorActionSchema, directorSceneContext, type DirectorAction, type DirectorInput, type DirectorProposal } from '../src/core/director';
import { BONES, makeProject, uid, type AnimationAsset, type Project } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import type { Asset } from '../src/core/api';
import { LEGACY_FAL_CHARACTER_PIPELINE, type CharacterJob } from '../src/core/characterGeneration';
import { AppError } from '../server/storage';

const character: DirectorAction = { kind: 'generate_character', objectId: 'actor-new', name: 'Astronaut', prompt: 'A full body astronaut with separated limbs', position: [3, 0, 2], rotation: [0, 90, 0] };
const prop: DirectorAction = { kind: 'generate_object', objectId: 'helmet', name: 'Helmet', prompt: 'An astronaut helmet', dimensions: [1, 1, 1], position: [-2, 0, 0], rotation: [0, 0, 0] };
const motion: DirectorAction = { kind: 'generate_motion', objectId: character.objectId, prompt: 'Walk forward', start: 0, duration: 2 };
const walk: AnimationAsset = { id: 'walk', name: 'Walk', kind: 'humanoid', source: 'ai', duration: 2, tracks: [
  { objectId: 'humanoid', target: 'model', channel: 'position', keys: [{ id: 'a', time: 0, value: [0, 0, 0], ease: 'linear' }, { id: 'b', time: 2, value: [0, 0, 1], ease: 'linear' }] },
  { objectId: 'humanoid', target: 'arm.L', channel: 'rotation', keys: [{ id: 'c', time: 0, value: [0, 0, 0], ease: 'linear' }, { id: 'd', time: 2, value: [0, 0, 60], ease: 'linear' }] },
] };
const input = (project: Project): DirectorInput => ({ project, sessionId: uid(), messages: [], text: 'Generate a helmet and a rigged astronaut, then make the astronaut walk.', context: { objectId: null, clipId: null, time: 0, placement: [3, 0, 2] } });
const decision = (proposal: DirectorProposal, project: Project, decision = 'approve') => ({ project, decision, sessionId: proposal.sessionId, revision: proposal.revision });

describe('Director generated models and imported rigs', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'composition-director-generation-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('generates through the shared jobs only after approval, targets the new rig, and reuses results on recovery and refresh', async () => {
    const mesh = vi.fn(), rig = vi.fn();
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store), model = provider.objectModel!, submit = provider.characters!.submit;
      provider.objectModel = async source => { mesh(source); return model(source); };
      provider.characters!.submit = async (...args) => { rig(...args); return submit(...args); };
      provider.director = async () => ({ kind: 'proposal', message: 'Generate a helmet and a rigged astronaut, then animate the astronaut.', actions: [prop, character, motion] });
      return provider;
    } });
    const generateMotion = vi.spyOn(context.motionJobs, 'create').mockImplementation(async (project, args) => ({
      ...args, project, projectId: project.id, status: 'completed', createdAt: '', model: 'fal-ai/hunyuan-motion', baseSignature: sceneSignature(project), animation: walk,
    }));
    const project = makeProject(), response = await request(context.app).post('/api/director/turns').send(input(project)).expect(200);
    const proposal = response.body.proposal as DirectorProposal;
    expect(proposal.actions).toHaveLength(3); expect(mesh).not.toHaveBeenCalled(); expect(rig).not.toHaveBeenCalled();
    await Promise.all([context.director.decide(proposal.id, decision(proposal, project)), context.director.decide(proposal.id, decision(proposal, project))]);
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('ready'), { timeout: 10000 });
    const result = await context.director.get(proposal.id);
    expect(mesh).toHaveBeenCalledTimes(1); expect(rig).toHaveBeenCalledTimes(3); expect(generateMotion).toHaveBeenCalledTimes(1);
    const generatedActor = generateMotion.mock.calls[0][0].objects.find(object => object.id === character.objectId)!;
    expect(generatedActor.modelAssetId).toBeTruthy(); expect(generateMotion.mock.calls[0][1].objectId).toBe(character.objectId);
    expect(await context.store.list('projects')).toEqual([]);
    expect(await context.store.list('object-jobs')).toHaveLength(2); expect(await context.store.list('character-jobs')).toHaveLength(1);
    const applied = applyDirectorActions(project, result.proposal.actions, result.animations, false, result.generatedObjects);
    expect(applied.objects.find(object => object.id === 'helmet')!.modelAssetId).toBeTruthy();
    expect(applied.objects[0]).toEqual(project.objects[0]);
    expect(applied.clips![0].objectId).toBe(character.objectId);
    const lastPosition = applied.clips![0].tracks[0].keys.at(-1)!.value;
    expect(lastPosition[0]).toBeCloseTo(4); expect(lastPosition[2]).toBeCloseTo(2);
    await request(context.app).put(`/api/projects/${project.id}`).send(applied).expect(200);
    const record = await context.store.get<object>('director-executions', proposal.id);
    await context.store.put('director-executions', proposal.id, { ...record, status: 'running' });
    await context.director.recover();
    await context.director.decide(proposal.id, decision(proposal, project));
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('ready'));
    const changed = { ...project, name: 'Another draft name' };
    const refreshed = await context.director.decide(proposal.id, decision(proposal, changed, 'refresh'));
    await context.director.decide(proposal.id, decision(refreshed.proposal, changed));
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('ready'));
    expect(mesh).toHaveBeenCalledTimes(1); expect(rig).toHaveBeenCalledTimes(3); expect(generateMotion).toHaveBeenCalledTimes(1);
    expect(refreshed.generatedObjects).toEqual(result.generatedObjects);
  }, 15000);

  it('cancels after the image starts without submitting its mesh or a later character', async () => {
    let finish!: (asset: Asset) => void;
    const image = vi.fn(() => new Promise<Asset>(resolve => { finish = resolve; })), mesh = vi.fn(), rig = vi.fn();
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store), model = provider.objectModel!, submit = provider.characters!.submit;
      provider.director = async () => ({ kind: 'proposal', message: 'Generate two models.', actions: [prop, character] });
      provider.image = image; provider.objectModel = async source => { mesh(); return model(source); };
      provider.characters!.submit = async (...args) => { rig(); return submit(...args); }; return provider;
    } });
    const project = makeProject(), proposal = (await context.director.turn(input(project))).proposal!;
    await context.director.decide(proposal.id, decision(proposal, project)); await vi.waitFor(() => expect(image).toHaveBeenCalledTimes(1));
    expect((await context.director.get(proposal.id)).preparation?.stage).toBe('object-concept');
    await context.director.decide(proposal.id, decision(proposal, project, 'cancel'));
    finish(await context.store.asset(panoramaPng(64, 64), 'image/png', 'reference'));
    await new Promise(resolve => setTimeout(resolve, 1400));
    expect((await context.director.get(proposal.id)).status).toBe('cancelled');
    expect(mesh).not.toHaveBeenCalled(); expect(rig).not.toHaveBeenCalled(); expect(await context.store.list('projects')).toEqual([]);
  });

  it('rejects unavailable generation before starting any part of a plan', async () => {
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store); provider.configured.characters = false;
      provider.director = async () => ({ kind: 'proposal', message: 'Generate two models.', actions: [prop, character] }); return provider;
    } });
    const project = makeProject(), proposal = (await context.director.turn(input(project))).proposal!;
    await expect(context.director.decide(proposal.id, decision(proposal, project))).rejects.toMatchObject({ code: 'CHARACTERS_NOT_CONFIGURED' });
    expect(await context.store.list('object-jobs')).toEqual([]); expect(await context.store.list('character-jobs')).toEqual([]);
  });
  it('resumes a saved legacy fal rig through Director without requiring the new optimization key', async () => {
    const submits = vi.fn();
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store); provider.configured.characters = false;
      const submit = provider.characters!.submit;
      provider.characters!.submit = async (...args) => { submits(...args); return submit(...args); };
      provider.director = async () => ({ kind: 'proposal', message: 'Generate an astronaut.', actions: [character] }); return provider;
    } });
    const project = makeProject(), proposal = (await context.director.turn(input(project))).proposal!, jobId = uid();
    const job: CharacterJob = { id: jobId, projectId: project.id, name: character.name, prompt: character.prompt,
      pipeline: LEGACY_FAL_CHARACTER_PIPELINE, status: 'failed', recoverable: true, stage: 'rig', progress: 0, createdAt: new Date().toISOString(), taskIds: { rig: 'task_saved_rig' } };
    await context.store.put('character-jobs', jobId, job);
    await context.store.put('director-executions', proposal.id, { id: proposal.id, project, proposal, status: 'failed', animations: {}, motionJobIds: {}, assetJobIds: { 0: { character: jobId } } });
    await context.director.decide(proposal.id, decision(proposal, project));
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('ready'), { timeout: 5000 });
    expect(submits).not.toHaveBeenCalled(); expect((await context.director.get(proposal.id)).generatedObjects?.[0]?.modelAssetId).toBeTruthy();
  });

  it.each(['generate', 'optimize'] as const)('cancels during %s before the next paid stage, preserving completed work for explicit resume', async stage => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; }), submits = vi.fn(), polls = vi.fn();
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store), submit = provider.characters!.submit, poll = provider.characters!.poll;
      provider.director = async () => ({ kind: 'proposal', message: 'Generate a rigged astronaut.', actions: [character] });
      provider.characters!.submit = async (...args) => { submits(...args); return submit(...args); };
      provider.characters!.poll = async (...args) => { polls(...args); if (args[0] === stage) await pending; return poll(...args); };
      return provider;
    } });
    const project = makeProject(), proposal = (await context.director.turn(input(project))).proposal!;
    await context.director.decide(proposal.id, decision(proposal, project));
    await vi.waitFor(() => expect(polls.mock.calls.some(call => call[0] === stage)).toBe(true));
    await context.director.decide(proposal.id, decision(proposal, project, 'cancel'));
    finish();
    const [job] = await context.store.list<CharacterJob>('character-jobs');
    await vi.waitFor(async () => expect(await context.store.get<CharacterJob>('character-jobs', job.id)).toMatchObject({ status: 'failed', errorCode: 'CHARACTER_CANCELLED', recoverable: true }));
    expect(submits.mock.calls.map(call => call[0])).toEqual(stage === 'generate' ? ['generate'] : ['generate', 'optimize']);
    expect((await context.store.get<CharacterJob>('character-jobs', job.id)).generatedModelUrl).toBeTruthy();
    await request(context.app).post(`/api/character-jobs/${job.id}/resume`).send({}).expect(202);
    await vi.waitFor(async () => expect((await context.store.get<CharacterJob>('character-jobs', job.id)).status).toBe('completed'));
    expect(submits.mock.calls.map(call => call[0])).toEqual(['generate', 'optimize', 'rig']);
    expect((await context.director.get(proposal.id)).status).toBe('cancelled');
    expect(await context.store.list('projects')).toEqual([]);
    // Allow Director's polling loop to observe cancellation before test storage is removed.
    await new Promise(resolve => setTimeout(resolve, 1300));
  });

  it('resumes a failed character download without repeating Tripo generation or Meshy rigging', async () => {
    const submits = vi.fn(), downloads = vi.fn();
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store), submit = provider.characters!.submit, download = provider.characters!.download;
      provider.director = async () => ({ kind: 'proposal', message: 'Generate a rigged astronaut.', actions: [character] });
      provider.characters!.submit = async (...args) => { submits(...args); return submit(...args); };
      provider.characters!.download = async (...args) => { downloads(); if (downloads.mock.calls.length === 1) throw new AppError(502, 'DOWNLOAD_FAILED', 'Download interrupted. Retry preparation.'); return download(...args); };
      return provider;
    } });
    const project = makeProject(), proposal = (await context.director.turn(input(project))).proposal!;
    await context.director.decide(proposal.id, decision(proposal, project));
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('failed'), { timeout: 5000 });
    expect((await context.director.get(proposal.id)).errorCode).toBe('DOWNLOAD_FAILED');
    await context.director.decide(proposal.id, decision(proposal, project));
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('ready'), { timeout: 5000 });
    expect(submits).toHaveBeenCalledTimes(3); expect(downloads).toHaveBeenCalledTimes(2);
    expect(await context.store.list('character-jobs')).toHaveLength(1);
  });

  it('exposes shared joint controls and validates generated objects and motion targets before spending', () => {
    const project = makeProject();
    expect(directorSceneContext(project, input(project).context).humanoidControls.map(control => control.id)).toEqual(BONES.map(bone => bone.id));
    expect(directorActionSchema.safeParse({ ...character, modelAssetId: 'invented' }).success).toBe(false);
    expect(() => applyDirectorActions(project, [character])).toThrow('not ready');
    expect(() => applyDirectorActions(project, [character, character], {}, true)).toThrow('already exists');
    expect(() => applyDirectorActions(project, [prop, { ...motion, objectId: prop.objectId }], {}, true)).toThrow('humanoid');
    expect(() => applyDirectorActions(project, [{ ...motion, objectId: 'missing' }], {}, true)).toThrow('visible target');
  });

  it('does not reuse a completed performance when refresh changes its target rig', async () => {
    const context = await createApp({ dataDir: directory, providers: store => {
      const provider = mockProviders(store);
      provider.director = async () => ({ kind: 'proposal', message: 'Animate the original character.', actions: [{ ...motion, objectId: 'humanoid' }] });
      return provider;
    } });
    const generate = vi.spyOn(context.motionJobs, 'create').mockImplementation(async (project, args) => ({
      ...args, project, projectId: project.id, status: 'completed', createdAt: '', model: 'fal-ai/hunyuan-motion', baseSignature: sceneSignature(project), animation: walk,
    }));
    const project = makeProject(), proposal = (await context.director.turn(input(project))).proposal!;
    await context.director.decide(proposal.id, decision(proposal, project));
    await vi.waitFor(async () => expect((await context.director.get(proposal.id)).status).toBe('ready'));
    const changed = structuredClone(project); changed.objects[0].modelAssetId = 'replacement-rig';
    await expect(context.director.decide(proposal.id, decision(proposal, changed, 'refresh'))).rejects.toMatchObject({ code: 'DIRECTOR_RIG_CHANGED' });
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await context.director.proposal(proposal.id)).revision).toBe(proposal.revision);
  });
});
