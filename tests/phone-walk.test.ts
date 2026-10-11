import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { createPovWalk } from '../src/core/phoneWalk';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import type { MotionSample } from '../src/core/phoneMotion';

const baseline = Object.fromEntries(BONES.map(bone => [bone.id, [...bone.rest] as Vec3]));
const sample = (time: number, position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0]): MotionSample => ({ time, position, quaternion: toQuaternion(rotation).toArray() });
function travel(direction: Vec3, duration = .25, fps = 60, scale: Vec3 = [1, 1, 1], rotation: Vec3 = [0, 0, 0]) {
  const walk = createPovWalk(baseline, scale);
  let joints = walk.update(sample(0, [0, 0, 0], rotation));
  for (let i = 1; i <= Math.round(duration * fps); i++) {
    const position = new Vector3(...direction).multiplyScalar(i / fps).applyQuaternion(toQuaternion(rotation)).toArray();
    joints = walk.update(sample(i / fps, position, rotation));
  }
  return { walk, joints };
}
const angle = (a: Vec3, b: Vec3) => toQuaternion(a).angleTo(toQuaternion(b));

describe('POV walking', () => {
  it('swings opposite legs and arms when walking forward, and reverses travel for backward steps', () => {
    const forward = travel([0, 0, 1.2]).joints, backward = travel([0, 0, -1.2]).joints;
    expect(forward['thigh.L'][0]).toBeLessThan(-5);
    expect(forward['thigh.R'][0]).toBeGreaterThan(5);
    expect(forward['arm.L'][0]).toBeGreaterThan(3);
    expect(forward['arm.R'][0]).toBeLessThan(-3);
    expect(forward['shin.L'][0]).toBeGreaterThan(5);
    expect(backward['thigh.L'][0]).toBeGreaterThan(5);
    expect(backward['thigh.R'][0]).toBeLessThan(-5);
  });

  it('steps sideways in body-local axes even when the character faces another heading', () => {
    const sideways = travel([1.2, 0, 0]).joints, turned = travel([1.2, 0, 0], .25, 60, [1, 1, 1], [0, 90, 0]).joints;
    expect(sideways['thigh.L'][2]).toBeGreaterThan(baseline['thigh.L'][2] + 4);
    expect(sideways['thigh.R'][2]).toBeLessThan(baseline['thigh.R'][2] - 4);
    expect(Math.abs(sideways['thigh.L'][0])).toBeLessThan(.1);
    for (const bone of BONES) expect(angle(turned[bone.id], sideways[bone.id])).toBeLessThan(1e-7);
  });

  it('preserves calibrated ancestors, head and hands and does not mutate its inputs or returned snapshots', () => {
    const posed: Record<string, Vec3> = { ...baseline, hips: [12, 8, -5], head: [-15, 40, 3], 'arm.L': [40, 15, 20] };
    const original = structuredClone(posed), walk = createPovWalk(posed);
    walk.update(sample(0));
    const first = walk.update(sample(.1, [0, 0, .12])), saved = structuredClone(first);
    const next = walk.update(sample(.2, [0, 0, .24]));
    for (const id of ['hips', 'spine', 'chest', 'neck', 'head', 'hand.L', 'hand.R']) expect(next[id]).toEqual(posed[id]);
    expect(angle(next['arm.L'], posed['arm.L'])).toBeGreaterThan(.05);
    expect(first).toEqual(saved);
    first.head[0] = 123;
    expect(walk.update(sample(.2, [0, 0, .24])).head).toEqual(posed.head);
    expect(posed).toEqual(original);
  });

  it('ignores vertical motion, rotation and small stationary tracking noise', () => {
    const walk = createPovWalk(baseline);
    for (let i = 0; i <= 120; i++) {
      const joints = walk.update(sample(i / 60, [i % 2 ? .0005 : -.0005, i / 60, 0], [0, i * 3, i]));
      for (const bone of BONES) expect(joints[bone.id]).toEqual(baseline[bone.id]);
    }
  });

  it('blends smoothly from idle and settles to the exact calibrated pose after stopping', () => {
    const walk = createPovWalk(baseline);
    let previous = walk.update(sample(0)), maxChange = 0;
    for (let i = 1; i <= 90; i++) {
      const joints = walk.update(sample(i / 60, [0, 0, Math.min(i, 30) / 60 * 1.2]));
      for (const bone of BONES) maxChange = Math.max(maxChange, angle(previous[bone.id], joints[bone.id]));
      previous = joints;
      if (i === 1) expect(angle(joints['thigh.L'], baseline['thigh.L'])).toBeLessThan(.01);
    }
    expect(maxChange).toBeLessThan(.12);
    for (const bone of BONES) expect(previous[bone.id]).toEqual(baseline[bone.id]);
  });

  it('preserves the held pose on a rebase and ignores relocation or elapsed pause time', () => {
    const reference = travel([0, 0, 1.2]), resumed = travel([0, 0, 1.2]);
    resumed.walk.rebase(sample(10, [20, 0, -40]));
    expect(resumed.walk.update(sample(10, [20, 0, -40]))).toEqual(resumed.joints);
    const after = resumed.walk.update(sample(10 + 1 / 60, [20, 0, -40]));
    for (const bone of BONES) expect(angle(after[bone.id], resumed.joints[bone.id])).toBeLessThan(.04);
    reference.walk.rebase(sample(.25, [0, 0, .3]));
    reference.walk.update(sample(.25 + 1 / 60, [0, 0, .3]));
    for (let i = 2; i <= 30; i++) {
      const distance = (i - 1) / 60 * 1.2;
      const expected = reference.walk.update(sample(.25 + i / 60, [0, 0, .3 + distance]));
      const actual = resumed.walk.update(sample(10 + i / 60, [20, 0, -40 + distance]));
      for (const bone of BONES) expect(angle(actual[bone.id], expected[bone.id])).toBeLessThan(1e-7);
    }
  });

  it('produces equivalent strides for proportional character sizes and stable results across sampling rates', () => {
    const small = travel([0, 0, 1.2], 1).joints, tall = travel([0, 0, 2.4], 1, 60, [1, 2, 1]).joints;
    const slowerRate = travel([0, 0, 1.2], 1, 30).joints;
    for (const bone of BONES) {
      expect(angle(small[bone.id], tall[bone.id])).toBeLessThan(1e-7);
      expect(angle(small[bone.id], slowerRate[bone.id])).toBeLessThan(.04);
    }
  });

  it('holds its last valid output through stale or missing samples', () => {
    const { walk, joints } = travel([0, 0, 1.2]);
    expect(walk.update(sample(.2, [100, 0, 100]))).toEqual(joints);
    expect(walk.update(sample(.3, [NaN, 0, 0]))).toEqual(joints);
    expect(walk.update(sample(20, [100, 0, 100]))).toEqual(joints);
    expect(walk.update(sample(20, [100, 0, 100]))).toEqual(joints);
  });
});
