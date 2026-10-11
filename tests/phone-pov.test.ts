import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { alignPhonePov, interpolatePovSample, povTake, type PovAnchor, type PovSample } from '../src/core/phonePov';
import type { PhonePose } from '../src/core/phoneProtocol';
import { BONES, HUMANOID_ID, fromQuaternion, makeProject, parseProject, sample, toQuaternion, type Vec3 } from '../src/core/project';
import { insertClip, transformClip } from '../src/core/clips';
import { buildMannequin } from '../src/scene/mannequin';

const pose = (changes: Partial<PhonePose> = {}): PhonePose => ({ type: 'pose', version: 1, seq: 1, time: 1, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1], ...changes });
const anchor: PovAnchor = { position: [3, .2, 4], rotation: [0, 0, 0] };
const expectQuaternion = (actual: number[], expected: Quaternion) => expect(new Quaternion(...actual).angleTo(expected)).toBeLessThan(1e-7);

describe('phone humanoid POV', () => {
  it('maps the phone camera forward to the humanoid eyes without moving the initial pose', () => {
    const start = pose({ position: [8, 1.5, -6], quaternion: toQuaternion([20, 35, -12]).toArray() });
    const target: PovAnchor = { ...anchor, rotation: [0, 75, 0], parentRotation: [10, 0, -5], headRotation: [-8, 20, 3], eyeOffset: [0, 1.8, .1], scale: [1, 2, 1] };
    const aligned = alignPhonePov(start, target)(start)!;
    expect(aligned.position).toEqual(target.position);
    expectQuaternion(aligned.quaternion, toQuaternion(target.rotation));
    expectQuaternion(aligned.headQuaternion, toQuaternion(target.headRotation!));
    const expectedView = toQuaternion(target.rotation).multiply(toQuaternion(target.parentRotation!)).multiply(toQuaternion(target.headRotation!)).multiply(toQuaternion([0, 180, 0]));
    expectQuaternion(aligned.view.quaternion, expectedView);
    const eye = new Vector3(0, 3.6, .1).applyQuaternion(toQuaternion(target.rotation)).add(new Vector3(...target.position));
    expect(new Vector3(...aligned.view.position).distanceTo(eye)).toBeLessThan(1e-8);
  });

  it('keeps looking independent from backward and sideways motion', () => {
    const map = alignPhonePov(pose(), anchor);
    const backward = map(pose({ position: [0, 0, 1] }))!;
    const sideways = map(pose({ position: [1, 0, 0] }))!;
    expect(backward.position[2]).toBeCloseTo(3);
    expect(sideways.position[0]).toBeCloseTo(2);
    for (const mapped of [backward, sideways]) {
      expectQuaternion(mapped.headQuaternion, new Quaternion());
      expectQuaternion(mapped.quaternion, new Quaternion());
      const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...mapped.view.quaternion));
      expect(forward.distanceTo(new Vector3(0, 0, 1))).toBeLessThan(1e-8);
    }
    const looking = map(pose({ position: [0, 0, 1], quaternion: toQuaternion([15, 35, -10]).toArray() }))!;
    expect(looking.position).toEqual(backward.position);
    expectQuaternion(looking.quaternion, new Quaternion());
    expect(new Quaternion(...looking.headQuaternion).angleTo(new Quaternion())).toBeGreaterThan(.5);
    expectQuaternion(looking.view.quaternion, toQuaternion([0, 180, 0]).multiply(toQuaternion([15, 35, -10])));
  });

  it('calibrates displacement on the horizontal plane regardless of phone pitch and roll', () => {
    const start = pose({ position: [2, 1.4, -3], quaternion: toQuaternion([55, 25, -30]).toArray() });
    const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...start.quaternion));
    forward.y = 0; forward.normalize();
    const target: PovAnchor = { ...anchor, rotation: [0, 65, 0] };
    const next = alignPhonePov(start, target, 5)(pose({ position: new Vector3(...start.position).add(forward).add(new Vector3(0, 2, 0)).toArray(), quaternion: start.quaternion }))!;
    const expected = new Vector3(0, 0, 5).applyQuaternion(toQuaternion(target.rotation)).add(new Vector3(...target.position));
    expect(new Vector3(...next.position).distanceTo(expected)).toBeLessThan(1e-8);
    expect(next.position[1]).toBe(target.position[1]);
    expect(new Vector3(...next.position).distanceTo(new Vector3(...target.position))).toBeCloseTo(5);
  });

  it('supports vertical phone calibration and rejects unreliable tracking or sensitivity', () => {
    const start = pose({ quaternion: toQuaternion([90, 0, 0]).toArray() });
    const mapped = alignPhonePov(start, anchor)(pose({ position: [0, 0, -1], quaternion: start.quaternion }))!;
    expect(mapped.position[2]).toBeCloseTo(5);
    expect(mapped.position.every(Number.isFinite)).toBe(true);
    for (const tracking of ['limited', 'unavailable'] as const) {
      expect(alignPhonePov(pose(), anchor)(pose({ tracking }))).toBeNull();
      expect(() => alignPhonePov(pose({ tracking }), anchor)).toThrow(/tracking/);
    }
    for (const gain of [0, 11, NaN, Infinity]) expect(() => alignPhonePov(pose(), anchor, gain)).toThrow(/sensitivity/);
  });

  it('reanchors movement sensitivity at the held body and gaze without a jump', () => {
    const moved = pose({ position: [.2, .1, -.3], quaternion: toQuaternion([15, 30, -10]).toArray() });
    const held = alignPhonePov(pose(), anchor, 2)(moved)!;
    const rebase = alignPhonePov(moved, { ...anchor, position: held.position, headRotation: held.headRotation, movementYaw: held.movementYaw }, 8);
    const aligned = rebase(moved)!;
    expect(aligned.position).toEqual(held.position);
    expectQuaternion(aligned.headQuaternion, new Quaternion(...held.headQuaternion));
    expectQuaternion(aligned.view.quaternion, new Quaternion(...held.view.quaternion));
    expect(aligned.view.position).toEqual(held.view.position);
  });

  it('preserves walking axes after looking around when a tilted calibration is rebased', () => {
    const origin = pose({ position: [1, 1.5, 2], quaternion: toQuaternion([55, 25, -30]).toArray() });
    const moved = pose({ position: [1.2, 1.6, 1.7], quaternion: toQuaternion([10, -40, 25]).toArray() });
    const next = pose({ position: [1.5, 2, 1], quaternion: moved.quaternion });
    const map = alignPhonePov(origin, anchor, 2), held = map(moved)!;
    const rebased = alignPhonePov(moved, { ...anchor, position: held.position, headRotation: held.headRotation, movementYaw: held.movementYaw }, 8)(next)!;
    const expected = new Vector3(...map(next)!.position).sub(new Vector3(...held.position)).multiplyScalar(4).add(new Vector3(...held.position));
    expect(new Vector3(...rebased.position).distanceTo(expected)).toBeLessThan(1e-8);
    expectQuaternion(rebased.view.quaternion, new Quaternion(...held.view.quaternion));
    expect(rebased.movementYaw).toBe(held.movementYaw);
    expect(() => alignPhonePov(origin, { ...anchor, movementYaw: NaN })).toThrow(/calibration/);
  });

  it('maps gaze to the actual humanoid head rig with neutral and posed ancestors', async () => {
    const bytes = await readFile('public/models/humanoid.glb');
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    const model = buildMannequin(gltf.scene);
    const head = model.bones.get('head')!, neutralFrame = head.getWorldQuaternion(new Quaternion());
    try {
      for (const ancestors of [[], [[12, -8, 0], [5, 10, 0], [-4, 6, -3], [8, -5, 2]]] as Vec3[][]) {
        const joints = ['hips', 'spine', 'chest', 'neck'];
        const parent = new Quaternion();
        for (const definition of BONES) model.setJointPose(definition.id, definition.rest);
        ancestors.forEach((rotation, index) => { model.setJointPose(joints[index], rotation); parent.multiply(toQuaternion(rotation)); });
        const target: PovAnchor = { ...anchor, rotation: [0, 75, 0], parentRotation: fromQuaternion(parent), headRotation: [-10, 20, 5] };
        const origin = pose({ quaternion: toQuaternion([20, -15, 10]).toArray() });
        const mapped = alignPhonePov(origin, target)(pose({ quaternion: toQuaternion([-25, 40, -12]).toArray() }))!;
        model.root.quaternion.copy(new Quaternion(...mapped.quaternion));
        model.setJointPose('head', mapped.headRotation);
        model.root.updateMatrixWorld(true);
        // Remove imported bind orientation to recover the editor's +Z gaze axis.
        const actualGaze = new Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(new Quaternion()).multiply(neutralFrame.clone().invert()));
        const expectedGaze = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...mapped.view.quaternion));
        expect(actualGaze.distanceTo(expectedGaze)).toBeLessThan(1e-7);
      }
    } finally { model.dispose(); }
  });

  it('records and replays body translation and an independent head turn on the frame grid', () => {
    const map = alignPhonePov(pose({ time: 100 }), { position: [0, 0, 0], rotation: [0, 0, 0] });
    const samples: PovSample[] = Array.from({ length: 121 }, (_, i) => map(pose({ time: 100 + i / 60, position: [0, 0, i / 60], quaternion: toQuaternion([0, 0, i * 3]).toArray() }))!);
    const asset = povTake(samples, { intervalFrames: 6, ease: 'linear' });
    expect(asset.kind).toBe('humanoid');
    expect(asset.duration).toBe(2);
    expect(asset.tracks.map(track => `${track.target}:${track.channel}`)).toEqual(['model:position', 'model:rotation', 'head:rotation']);
    expect(asset.tracks.every(track => track.objectId === HUMANOID_ID)).toBe(true);
    // Camera -Z and character +Z use opposite roll signs.
    expect(asset.tracks[2].keys.at(-1)!.value[2]).toBeCloseTo(-360);
    let project = insertClip(makeProject(), asset, HUMANOID_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 4);
    project = parseProject(JSON.stringify(project));
    expect(sample(project, 'model', 'position', 3)[2]).toBeCloseTo(-1);
    expect(sample(project, 'model', 'rotation', 3)).toEqual([0, 0, 0]);
    expectQuaternion(toQuaternion(sample(project, 'head', 'rotation', 3)).toArray(), toQuaternion([0, 0, 180]));
    expect(asset.tracks[2].keys.every(key => Math.abs(key.time * 30 - Math.round(key.time * 30)) < 1e-8)).toBe(true);
  });

  it('rejects recording gaps and short takes using the existing recorder rules', () => {
    const first = alignPhonePov(pose(), anchor)(pose())!;
    expect(() => povTake([first])).toThrow(/movement/);
    expect(() => povTake([first, { ...first, time: first.time + 1 }])).toThrow(/gap/);
    expect(() => povTake([first, { ...first, time: first.time + .01 }])).toThrow(/one frame/);
  });

  it('replays walking joints on the frame grid and retains the gait arc between sparse keys', () => {
    const map = alignPhonePov(pose({ time: 100 }), anchor);
    const samples = Array.from({ length: 121 }, (_, i): PovSample => ({
      ...map(pose({ time: 100 + i / 60, position: [0, 0, -i / 60], quaternion: toQuaternion([0, i / 2, 0]).toArray() }))!,
      joints: { 'thigh.L': [Math.sin(i * Math.PI / 30) * 25, 0, -3], 'shin.L': [Math.max(0, Math.cos(i * Math.PI / 30)) * 35, 0, 0], chest: [10, 5, -2] },
    }));
    const asset = povTake(samples);
    const project = parseProject(JSON.stringify(insertClip(makeProject(), asset, HUMANOID_ID, 0)));
    for (const target of ['thigh.L', 'shin.L', 'chest']) {
      expect(asset.tracks.filter(track => track.target === target)).toHaveLength(1);
      for (let frame = 0; frame <= 60; frame++) {
        expectQuaternion(toQuaternion(sample(project, target, 'rotation', frame / 30)).toArray(), toQuaternion(samples[frame * 2].joints![target]));
      }
    }
    expect(asset.tracks.find(track => track.target === 'chest')!.keys).toHaveLength(2);
    const sparse = povTake(samples, { intervalFrames: 30, ease: 'linear' });
    expect(sparse.tracks.find(track => track.target === 'thigh.L')!.keys[1].rotationPath!.some(rotation => Math.abs(rotation[0]) > 20)).toBe(true);
    expect(sample(project, 'model', 'position', 1)[1]).toBe(anchor.position[1]);
    expect(() => povTake([samples[0], { ...samples[2], joints: undefined }])).toThrow(/Incomplete POV joint/);
  });

  it('interpolates root, gaze and walk pose together at the end of the recording window', () => {
    const map = alignPhonePov(pose(), anchor);
    const a: PovSample = { ...map(pose())!, joints: { 'thigh.L': [0, 0, -3] } };
    const b: PovSample = { ...map(pose({ time: 1.1, position: [0, 1, -.4], quaternion: toQuaternion([0, 40, 0]).toArray() }))!, joints: { 'thigh.L': [30, 0, -3] } };
    const middle = interpolatePovSample(a, b, 1.05);
    expect(middle.time).toBe(1.05);
    expect(middle.position[1]).toBe(anchor.position[1]);
    expect(middle.position[2]).toBeCloseTo(anchor.position[2] + .2);
    expectQuaternion(middle.headQuaternion, new Quaternion(...a.headQuaternion).slerp(new Quaternion(...b.headQuaternion), .5));
    expectQuaternion(toQuaternion(middle.joints!['thigh.L']).toArray(), toQuaternion(a.joints!['thigh.L']).slerp(toQuaternion(b.joints!['thigh.L']), .5));
    expect(middle.view.time).toBe(1.05);
    expectQuaternion(middle.view.quaternion, new Quaternion(...a.view.quaternion).slerp(new Quaternion(...b.view.quaternion), .5));
  });
});
