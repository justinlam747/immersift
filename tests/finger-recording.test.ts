import { describe, expect, it } from 'vitest';
import { Quaternion } from 'three';
import { insertClip, transformClip } from '../src/core/clips';
import { FINGER_JOINTS } from '../src/core/fingerRig';
import { alignPhonePov, interpolatePovSample, povTake, type PovSample } from '../src/core/phonePov';
import { HUMANOID_ID, makeObject, makeProject, parseProject, putKey, sample, toQuaternion, validateProject, type Vec3 } from '../src/core/project';
import { createPovWalk } from '../src/core/phoneWalk';
import type { PhonePose } from '../src/core/phoneProtocol';

const pose = (time: number): PhonePose => ({ type: 'pose', version: 1, seq: 1, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] });
const map = () => alignPhonePov(pose(100), { position: [0, 0, 0], rotation: [0, 0, 0] });
const target = 'finger.index.2.L';

describe('optional finger performance tracks', () => {
  it('records opening and closing fingers with wrist rotation, then persists and retimes their motion', () => {
    const mapped = map();
    const samples = Array.from({ length: 121 }, (_, frame): PovSample => ({
      ...mapped(pose(100 + frame / 60))!,
      joints: Object.fromEntries([
        ...FINGER_JOINTS.map(joint => [joint.id, [Math.sin(frame * Math.PI / 120) * 80, 0, 0] as Vec3]),
        ['hand.L', [0, frame / 4, 0] as Vec3],
      ]),
    }));
    const asset = povTake(samples, { intervalFrames: 1, ease: 'linear' });
    expect(asset.tracks.filter(track => track.target.startsWith('finger.'))).toHaveLength(30);
    expect(asset.tracks.filter(track => track.target === 'hand.L')).toHaveLength(1);
    let project = insertClip(makeProject(), asset, HUMANOID_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 4);
    project = parseProject(JSON.stringify(validateProject(project)));
    for (let frame = 0; frame <= 60; frame++) {
      const time = 1 + frame / 15;
      for (const joint of [...FINGER_JOINTS, { id: 'hand.L' }]) {
        expect(toQuaternion(sample(project, joint.id, 'rotation', time)).angleTo(toQuaternion(samples[frame * 2].joints![joint.id]))).toBeLessThan(1e-6);
      }
    }
    expect(asset.tracks.find(track => track.target === target)!.keys.every(key => Math.abs(key.time * 30 - Math.round(key.time * 30)) < 1e-8)).toBe(true);
    const sparse = povTake(samples, { intervalFrames: 30, ease: 'linear' });
    expect(sparse.tracks.find(track => track.target === target)!.keys[1].rotationPath!.some(rotation => rotation[0] > 50)).toBe(true);
  });

  it('uses neutral finger baselines when tracking arrives after recording starts', () => {
    const mapped = map();
    const samples = Array.from({ length: 13 }, (_, frame): PovSample => ({
      ...mapped(pose(100 + frame / 60))!,
      ...(frame > 0 ? { joints: { [target]: [frame * 5, 0, 0] as Vec3 } } : {}),
    }));
    const asset = povTake(samples, { intervalFrames: 1, ease: 'linear' });
    const project = parseProject(JSON.stringify(insertClip(makeProject(), asset, HUMANOID_ID, 0)));
    expect(sample(project, target, 'rotation', 0)).toEqual([0, 0, 0]);
    expect(sample(project, target, 'rotation', .1)[0]).toBeCloseTo(30);
    expect(sample(project, target, 'rotation', .2)[0]).toBeCloseTo(60);
    expect(() => povTake([{ ...samples[0], joints: { 'hand.L': [0, 0, 0] } }, samples[2]])).toThrow(/Incomplete POV joint/);
  });

  it('interpolates optional fingers from and back to neutral without losing one-sided fields', () => {
    const mapped = map(), a = mapped(pose(100))!, b = { ...mapped(pose(100.1))!, joints: { [target]: [60, 0, 0] as Vec3 } };
    for (const [start, end] of [[a, b], [{ ...a, joints: b.joints }, { ...b, joints: undefined }]]) {
      const middle = interpolatePovSample(start, end, 100.05);
      expect(toQuaternion(middle.joints![target]).angleTo(toQuaternion([30, 0, 0]))).toBeLessThan(1e-7);
    }
  });

  it('preserves authored static finger poses through the locomotion baseline', () => {
    const project = makeProject();
    project.objects[0].pose = { [target]: [20, 0, 0] };
    const loaded = parseProject(JSON.stringify(project));
    const baseline = Object.fromEntries(FINGER_JOINTS.map(joint => [joint.id, sample(loaded, joint.id, 'rotation', 0)]));
    const walk = createPovWalk(baseline);
    const animated = walk.advance(.1, 1);
    expect(animated[target]).toEqual([20, 0, 0]);
    expect(animated['finger.index.2.R']).toEqual([0, 0, 0]);
  });

  it('accepts only known humanoid finger rotations and retains compatibility with old takes', () => {
    const project = putKey(makeProject(), target, 'rotation', 0, [45, 0, 0]);
    expect(parseProject(JSON.stringify(project)).tracks[0].target).toBe(target);
    for (const channel of ['position', 'scale'] as const) {
      expect(() => validateProject(putKey(makeProject(), target, channel, 0, [1, 1, 1]))).toThrow(/bone track/);
    }
    const prop = makeObject('box');
    expect(() => validateProject(putKey({ ...makeProject(), objects: [prop] }, target, 'rotation', 0, [45, 0, 0], 'linear', undefined, prop.id))).toThrow(/bone track/);
    for (const unknown of ['finger.index.4.L', 'finger.toe.2.R', 'finger.index.2.Left']) {
      expect(() => validateProject(putKey(makeProject(), unknown, 'rotation', 0, [45, 0, 0]))).toThrow(/bone track/);
      const invalid = makeProject(); invalid.objects[0].pose = { [unknown]: [45, 0, 0] };
      expect(() => validateProject(invalid)).toThrow(/static character pose/);
    }
    const mapped = map(), asset = povTake([mapped(pose(100))!, mapped(pose(100.1))!]);
    expect(asset.tracks.some(track => track.target.startsWith('finger.'))).toBe(false);
    const old = parseProject(JSON.stringify(insertClip(makeProject(), asset, HUMANOID_ID, 0)));
    expect(sample(old, target, 'rotation', .1)).toEqual([0, 0, 0]);
    expect(toQuaternion(sample(old, target, 'rotation', .1)).angleTo(new Quaternion())).toBe(0);
  });
});
