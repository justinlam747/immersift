import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createPovWalk } from '../src/core/phoneWalk';
import { alignPhonePov } from '../src/core/phonePov';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import type { MotionSample } from '../src/core/phoneMotion';
import type { PhonePose } from '../src/core/phoneProtocol';

const baseline = Object.fromEntries(BONES.map(bone => [bone.id, [...bone.rest] as Vec3]));
const sample = (time: number, position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0]): MotionSample => ({ time, position, quaternion: toQuaternion(rotation).toArray() });
function travel(direction: Vec3, { duration = .25, fps = 60, scale = [1, 1, 1], rotation = [0, 0, 0], travelDirection = 1 }: {
  duration?: number; fps?: number; scale?: Vec3; rotation?: Vec3; travelDirection?: 1 | -1;
} = {}) {
  const walk = createPovWalk(baseline, scale);
  let joints = walk.update(sample(0, [0, 0, 0], rotation));
  for (let i = 1; i <= Math.round(duration * fps); i++) {
    const position = new Vector3(...direction).multiplyScalar(i / fps).applyQuaternion(toQuaternion(rotation)).toArray();
    joints = walk.update(sample(i / fps, position, rotation), travelDirection);
  }
  return { walk, joints };
}
const angle = (a: Vec3, b: Vec3) => toQuaternion(a).angleTo(toQuaternion(b));

describe('POV walking', () => {
  it('uses a regular forward cycle with opposite arm and leg swing', () => {
    const forward = travel([0, 0, 1.2]).joints;
    expect(angle(forward['thigh.L'], baseline['thigh.L'])).toBeGreaterThan(.02);
    expect(forward['thigh.L'][0]).toBeLessThan(-5);
    expect(forward['thigh.R'][0]).toBeGreaterThan(5);
    expect(forward['arm.L'][0]).toBeGreaterThan(3);
    expect(forward['arm.R'][0]).toBeLessThan(-3);
    expect(forward['shin.L'][0]).toBeGreaterThan(5);
  });

  it('reverses the leg and arm cycle for physical backward travel', () => {
    const forward = travel([0, 0, 1.2]).joints, backward = travel([0, 0, -1.2], { travelDirection: -1 }).joints;
    const turnedBackward = travel([0, 0, -1.2], { rotation: [0, 90, 0], travelDirection: -1 }).joints;
    expect(backward['thigh.L'][0]).toBeGreaterThan(5);
    expect(backward['thigh.R'][0]).toBeLessThan(-5);
    expect(backward['arm.L'][0]).toBeLessThan(-3);
    expect(backward['arm.R'][0]).toBeGreaterThan(3);
    expect(backward['shin.R'][0]).toBeGreaterThan(5);
    expect(backward['shin.L']).toEqual(baseline['shin.L']);
    const backwardLeg = toQuaternion(baseline['thigh.L']).invert().multiply(toQuaternion(backward['thigh.L']));
    const forwardLeg = toQuaternion(baseline['thigh.R']).invert().multiply(toQuaternion(forward['thigh.R']));
    expect(backwardLeg.angleTo(forwardLeg)).toBeLessThan(1e-7);
    for (const bone of BONES) expect(angle(turnedBackward[bone.id], backward[bone.id])).toBeLessThan(1e-7);
  });

  it.each([30, 60])('keeps forward and backward strides correct through an abrupt gaze turn at %i Hz', fps => {
    const gaze = toQuaternion([0, 150, 0]), physicalForward = new Vector3(0, 0, -1).applyQuaternion(gaze);
    for (const direction of [1, -1] as const) {
      const origin: PhonePose = { type: 'pose', version: 1, seq: 0, time: 0, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
      const map = alignPhonePov(origin, { position: [0, 0, 0], rotation: [0, 0, 0] });
      const turning = createPovWalk(baseline), reference = createPovWalk(baseline);
      turning.update(map(origin)!); reference.update(sample(0));
      for (let frame = 1; frame <= fps; frame++) {
        const time = frame / fps, distance = time * 1.2;
        const mapped = map({ ...origin, seq: frame, time, quaternion: gaze.toArray(), position: physicalForward.clone().multiplyScalar(distance * direction).toArray() })!;
        expect(mapped.travelDirection).toBe(direction);
        if (frame === 1) {
          // During this interval the torso still faces over 90 degrees away
          // from the new gaze, which previously inverted the walk cycle.
          const bodyForward = new Vector3(0, 0, 1).applyQuaternion(new Quaternion(...mapped.quaternion));
          expect(new Vector3(...mapped.position).dot(bodyForward) * direction).toBeLessThan(0);
        }
        const actual = turning.update(mapped, mapped.travelDirection);
        const expected = reference.update(sample(time, [0, 0, distance * direction]), direction);
        for (const bone of BONES) expect(angle(actual[bone.id], expected[bone.id])).toBeLessThan(1e-7);
      }
    }
  });

  it('keeps the same forward gait for a new travel direction or body heading', () => {
    const sideways = travel([1.2, 0, 0]).joints, turned = travel([1.2, 0, 0], { rotation: [0, 90, 0] }).joints;
    const forward = travel([0, 0, 1.2]).joints;
    for (const bone of BONES) {
      expect(angle(turned[bone.id], forward[bone.id])).toBeLessThan(1e-7);
      expect(angle(sideways[bone.id], forward[bone.id])).toBeLessThan(1e-7);
    }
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
    const small = travel([0, 0, 1.2], { duration: 1 }).joints, tall = travel([0, 0, 2.4], { duration: 1, scale: [2, 2, 2] }).joints;
    const slowerRate = travel([0, 0, 1.2], { duration: 1, fps: 30 }).joints;
    for (const bone of BONES) {
      expect(angle(small[bone.id], tall[bone.id])).toBeLessThan(.003);
      expect(angle(small[bone.id], slowerRate[bone.id])).toBeLessThan(1e-7);
    }
  });

  it('holds its last valid output through stale or missing samples', () => {
    const { walk, joints } = travel([0, 0, 1.2]);
    expect(walk.update(sample(.2, [100, 0, 100]))).toEqual(joints);
    expect(walk.update(sample(.3, [NaN, 0, 0]))).toEqual(joints);
    expect(walk.update(sample(20, [100, 0, 100]))).toEqual(joints);
    expect(walk.update(sample(20, [100, 0, 100]))).toEqual(joints);
  });

  it('keeps the calibrated pose when looking around or moving vertically without horizontal travel', () => {
    const walk = createPovWalk(baseline); walk.update(sample(0));
    for (let frame = 1; frame <= 240; frame++) {
      const joints = walk.update(sample(frame / 60, [0, Math.sin(frame / 60), 0], [frame / 2, frame, frame / 3]));
      expect(joints).toEqual(baseline);
    }
  });

  it('does not restart a new stride when travel turns a corner', () => {
    const straight = createPovWalk(baseline), turning = createPovWalk(baseline);
    for (let frame = 0; frame <= 120; frame++) {
      const distance = frame / 60 * 1.2, afterTurn = Math.max(0, distance - 1.2);
      const expected = straight.update(sample(frame / 60, [0, 0, distance]));
      const actual = turning.update(sample(frame / 60, [afterTurn, 0, Math.min(distance, 1.2)], [0, frame > 60 ? 90 : 0, 0]));
      for (const bone of BONES) expect(angle(actual[bone.id], expected[bone.id])).toBeLessThan(1e-7);
    }
  });
});
