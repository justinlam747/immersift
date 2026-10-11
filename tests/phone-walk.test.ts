import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { createPovWalk } from '../src/core/phoneWalk';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import type { MotionSample } from '../src/core/phoneMotion';
import { createDefaultPovLegRig } from '../src/core/phoneFeet';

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
  it('places steps along forward and backward travel while retaining opposite arm swing', () => {
    const forward = travel([0, 0, 1.2]).joints, backward = travel([0, 0, -1.2]).joints;
    expect(angle(forward['thigh.L'], baseline['thigh.L'])).toBeGreaterThan(.02);
    expect(angle(backward['thigh.R'], forward['thigh.R'])).toBeGreaterThan(.1);
    expect(forward['arm.L'][0]).toBeGreaterThan(3);
    expect(forward['arm.R'][0]).toBeLessThan(-3);
    expect(forward['shin.L'][0]).toBeGreaterThan(5);
    const ahead = travel([0, 0, 1.2]).walk.feet()!, behind = travel([0, 0, -1.2]).walk.feet()!;
    expect(ahead.feet.L.position[2]).toBeGreaterThan(behind.feet.L.position[2]);
  });

  it('steps sideways in body-local axes even when the character faces another heading', () => {
    const sideways = travel([1.2, 0, 0]).joints, turned = travel([1.2, 0, 0], .25, 60, [1, 1, 1], [0, 90, 0]).joints;
    expect(Math.max(...['L', 'R'].map(side => Math.abs(sideways[`thigh.${side}`][2] - baseline[`thigh.${side}`][2])))).toBeGreaterThan(4);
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

  it('does not start steps for small stationary tracking noise', () => {
    const walk = createPovWalk(baseline);
    for (let i = 0; i <= 120; i++) {
      const joints = walk.update(sample(i / 60, [i % 2 ? .0005 : -.0005, 0, 0]));
      for (const bone of BONES) expect(joints[bone.id]).toEqual(baseline[bone.id]);
    }
  });

  it('blends smoothly from idle and settles to the exact calibrated pose after stopping', () => {
    const walk = createPovWalk(baseline);
    let previous = walk.update(sample(0)), maxChange = 0;
    for (let i = 1; i <= 150; i++) {
      const joints = walk.update(sample(i / 60, [0, 0, Math.min(i, 30) / 60 * 1.2]));
      for (const bone of BONES) maxChange = Math.max(maxChange, angle(previous[bone.id], joints[bone.id]));
      previous = joints;
      if (i === 1) expect(angle(joints['thigh.L'], baseline['thigh.L'])).toBeLessThan(.03);
    }
    expect(maxChange).toBeLessThan(.15);
    for (const bone of BONES) expect(previous[bone.id]).toEqual(baseline[bone.id]);
  });

  it('preserves the held pose on a rebase and ignores relocation or elapsed pause time', () => {
    const reference = travel([0, 0, 1.2]), resumed = travel([0, 0, 1.2]);
    resumed.walk.rebase(sample(10, [20, 0, -40]));
    expect(resumed.walk.update(sample(10, [20, 0, -40]))).toEqual(resumed.joints);
    const after = resumed.walk.update(sample(10 + 1 / 60, [20, 0, -40]));
    for (const bone of BONES) expect(angle(after[bone.id], resumed.joints[bone.id])).toBeLessThan(.15);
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
    const small = travel([0, 0, 1.2], 1).joints, tall = travel([0, 0, 2.4], 1, 60, [2, 2, 2]).joints;
    const slowerRate = travel([0, 0, 1.2], 1, 30).joints;
    for (const bone of BONES) {
      expect(angle(small[bone.id], tall[bone.id])).toBeLessThan(.003);
      expect(angle(small[bone.id], slowerRate[bone.id])).toBeLessThan(.12);
    }
  });

  it('holds its last valid output through stale or missing samples', () => {
    const { walk, joints } = travel([0, 0, 1.2]);
    expect(walk.update(sample(.2, [100, 0, 100]))).toEqual(joints);
    expect(walk.update(sample(.3, [NaN, 0, 0]))).toEqual(joints);
    expect(walk.update(sample(20, [100, 0, 100]))).toEqual(joints);
    expect(walk.update(sample(20, [100, 0, 100]))).toEqual(joints);
  });

  it('holds the stance foot in world space while the other foot lifts and lands', () => {
    const rig = createDefaultPovLegRig(), walk = createPovWalk(baseline, [1, 1, 1], rig);
    let previousFeet = walk.feet(), stanceChecks = 0, lifted = false;
    for (let frame = 0; frame <= 90; frame++) {
      const pose = sample(frame / 60, [0, 0, frame / 60 * .6]);
      const joints = walk.update(pose), feet = walk.feet()!;
      if (feet.swing && previousFeet?.swing === feet.swing) {
        const stance = feet.swing === 'L' ? 'R' : 'L';
        expect(feet.feet[stance]).toEqual(previousFeet.feet[stance]);
        const actual = rig.feet({ ...pose, position: [pose.position[0], walk.rootOffset(), pose.position[2]] }, joints, [1, 1, 1])[stance];
        expect(new Vector3(...actual.position).distanceTo(new Vector3(...feet.feet[stance].position))).toBeLessThan(.04);
        stanceChecks++;
        if (feet.feet[feet.swing].position[1] > feet.feet[stance].position[1] + .025) lifted = true;
      }
      previousFeet = feet;
    }
    expect(stanceChecks).toBeGreaterThan(20); expect(lifted).toBe(true);
  });

  it('repositions feet during a body turn without translating the root', () => {
    const walk = createPovWalk(baseline); walk.update(sample(0));
    const start = walk.feet()!;
    let steps = 0;
    let final = baseline;
    for (let frame = 1; frame <= 240; frame++) {
      const joints = walk.update(sample(frame / 60, [0, 0, 0], [0, Math.min(frame, 60) * 1.5, 0]));
      final = joints;
      if (walk.feet()!.swing) steps++;
      expect(Object.values(joints).flat().every(Number.isFinite)).toBe(true);
    }
    expect(steps).toBeGreaterThan(20);
    expect(walk.feet()!.feet.L.position).not.toEqual(start.feet.L.position);
    expect(walk.feet()!.swing).toBeNull();
    expect(walk.feet()!.active).toBe(false);
    expect(walk.rootOffset()).toBe(0);
    expect(final).toEqual(baseline);
  });

  it.each([45, 60, 90, 120, 180])('finishes a gradually settling %i-degree torso turn and restores hip height', yaw => {
    const walk = createPovWalk(baseline);
    let joints = baseline;
    for (let frame = 0; frame <= 600; frame++) joints = walk.update(sample(frame / 60, [0, 0, 0], [0, yaw * (1 - Math.exp(-frame / 60 / .35)), 0]));
    expect(walk.feet()!.active).toBe(false); expect(walk.feet()!.swing).toBeNull();
    expect(walk.rootOffset()).toBe(0); expect(joints).toEqual(baseline);
  });
});
