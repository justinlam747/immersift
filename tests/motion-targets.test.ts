import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileStore } from '../server/storage';
import { MotionJobs, loadMotionRig } from '../server/motionJobs';
import { mockProviders } from './fixtures/providers';
import { characterFixture } from './fixtures/character';
import { motionFixture } from './fixtures/motion';
import { makeObject, makeProject, putKey, sample, uid } from '../src/core/project';
import { applyDirectorActions } from '../src/core/director';

vi.mock('three/addons/loaders/FBXLoader.js', () => ({ FBXLoader: class { parse() { return motionFixture(); } } }));
let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'composition-motion-target-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

it('retargets to a non-primary imported rig and keeps its model through joint edits and clip replacement', async () => {
  const store = new FileStore(directory); await store.init();
  const asset = await store.asset(await characterFixture(document => {
    document.images = [{ bufferView: 0, mimeType: 'image/png' }];
    document.textures = [{ source: 0 }];
    document.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  }), 'model/gltf-binary', 'character');
  const actor = { ...makeObject('humanoid'), id: 'tripo-actor', modelAssetId: asset.id, name: 'Generated actor' };
  const rig = await loadMotionRig(store, actor);
  expect(rig.assetId).toBe(asset.id); expect(rig.bones.get('arm.L')!.name).toContain('mixamorig'); rig.dispose();
  const project = makeProject(); project.objects.push(actor);
  const providers = mockProviders(store); providers.motion = vi.fn(async () => Buffer.from('mock FBX'));
  const jobs = new MotionJobs(store, providers), input = { id: uid(), objectId: actor.id, prompt: 'Walk and wave', duration: 2 };
  const concurrent = await Promise.allSettled([jobs.create(project, input), jobs.create(project, input), jobs.create(project, { ...input, objectId: 'humanoid' })]);
  expect(concurrent.slice(0, 2).map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(concurrent[2]).toMatchObject({ status: 'rejected', reason: { code: 'ID_CONFLICT' } });
  await vi.waitFor(async () => expect((await jobs.get(input.id)).status).toBe('completed'));
  const generated = (await jobs.get(input.id)).animation!;
  expect(generated.tracks.every(track => track.keys.every(key => key.value.every(Number.isFinite)))).toBe(true);
  const animated = applyDirectorActions(project, [{ kind: 'generate_motion', objectId: actor.id, prompt: input.prompt, duration: 2, start: 0 }], { 0: generated });
  expect(animated.clips![0].objectId).toBe(actor.id);
  const posed = applyDirectorActions(animated, [{ kind: 'pose_character', objectId: actor.id, time: 1, joints: [{ target: 'arm.L', rotation: [10, 20, 70] }] }]);
  expect(sample(posed, 'arm.L', 'rotation', 1, actor.id)).toEqual([10, 20, 70]);
  expect(posed.clips![0].id).toBe(animated.clips![0].id);
  expect(posed.clips![0].tracks.filter(track => track.target !== 'arm.L')).toEqual(animated.clips![0].tracks.filter(track => track.target !== 'arm.L'));
  expect(posed.objects).toEqual(animated.objects);
  let manual = putKey(project, 'head', 'rotation', 0, [0, 0, 0], 'linear', undefined, actor.id);
  manual = putKey(manual, 'head', 'rotation', 2, [0, 30, 0], 'linear', undefined, actor.id);
  const manualPose = applyDirectorActions(manual, [{ kind: 'pose_character', objectId: actor.id, time: 1, joints: [{ target: 'arm.R', rotation: [0, 0, -30] }] }]);
  expect(manualPose.tracks.find(track => track.target === 'head')).toEqual(manual.tracks[0]);
  expect(sample(manualPose, 'arm.R', 'rotation', 1, actor.id)).toEqual([0, 0, -30]);
  const edited = applyDirectorActions(animated, [
    { kind: 'update_object', objectId: actor.id, position: [3, 0, 1], rotation: [0, 90, 0] },
    { kind: 'animate', objectId: actor.id, replaceClipId: animated.clips![0].id, name: 'Left hand up', start: 0, duration: 2,
      tracks: [{ target: 'arm.L', channel: 'rotation', keys: [{ time: 0, value: [0, 0, 0], ease: 'linear' }, { time: 2, value: [0, 0, 70], ease: 'linear' }] }] },
  ]);
  expect(edited.objects.find(object => object.id === actor.id)!.modelAssetId).toBe(asset.id);
  expect(edited.objects[0]).toEqual(project.objects[0]); expect(edited.clips).toHaveLength(1);
  expect(edited.clips![0].tracks[0].keys[1].value).toEqual([0, 0, 70]);
  await jobs.create(project, input); expect(providers.motion).toHaveBeenCalledTimes(1);
  await expect(jobs.create(project, { ...input, objectId: 'humanoid' })).rejects.toMatchObject({ code: 'ID_CONFLICT' });
});

it('rejects missing, hidden, prop and wrong-role rig targets before calling the motion provider', async () => {
  const store = new FileStore(directory); await store.init();
  const providers = mockProviders(store); providers.motion = vi.fn();
  const jobs = new MotionJobs(store, providers), project = makeProject();
  const box = makeObject('box'); project.objects.push(box);
  for (const objectId of ['missing', box.id]) await expect(jobs.create(project, { id: uid(), objectId, prompt: 'Wave', duration: 2 })).rejects.toMatchObject({ code: 'NO_HUMANOID' });
  project.objects[0].hidden = true;
  await expect(jobs.create(project, { id: uid(), objectId: 'humanoid', prompt: 'Wave', duration: 2 })).rejects.toMatchObject({ code: 'NO_HUMANOID' });
  project.objects[0].hidden = false;
  project.objects[0].modelAssetId = (await store.asset(Buffer.from('reference'), 'image/png', 'reference')).id;
  await expect(jobs.create(project, { id: uid(), objectId: 'humanoid', prompt: 'Wave', duration: 2 })).rejects.toMatchObject({ code: 'ASSET_ROLE' });
  expect(providers.motion).not.toHaveBeenCalled();
});
