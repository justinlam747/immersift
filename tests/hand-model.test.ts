import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { FINGERS, type FingerName } from '../src/core/fingerRig';
import { createHandModel, handShape } from '../src/core/handModel';
import { FINGER_FLEXION_LIMITS } from '../src/core/handPose';
import type { PhoneHands } from '../src/core/phoneHands';
import type { Vec3 } from '../src/core/project';

const intrinsics: PhoneHands['intrinsics'] = [.9, 1.2, .5, .5];
const roots: Record<FingerName, Vec3> = { thumb: [.04, .025, 0], index: [.035, .08, 0], middle: [0, .085, 0], ring: [-.025, .075, 0], pinky: [-.045, .065, 0] };
function hand(curls: Partial<Record<FingerName, Vec3>> = {}, rotation = new Quaternion(), scale = 1): PhoneHands['hands'][number] {
  const points = Array.from({ length: 21 }, () => new Vector3());
  FINGERS.forEach((finger, order) => {
    const root = 1 + order * 4, direction = new Vector3(...roots[finger]).normalize();
    const axis = new Vector3(-direction.y, direction.x, 0).normalize();
    points[root].set(...roots[finger]);
    for (let joint = 0; joint < 3; joint++) {
      direction.applyAxisAngle(axis, curls[finger]?.[joint] ?? 0);
      points[root + joint + 1].copy(points[root + joint]).addScaledVector(direction, .025 - joint * .004);
    }
  });
  points.forEach(point => point.multiplyScalar(scale).applyQuaternion(rotation));
  return { side: 'Left', confidence: .95,
    landmarks: points.map(point => [.5 + point.x * intrinsics[0], .7 - point.y * intrinsics[1], -point.z * intrinsics[0]]),
    worldLandmarks: points.map(point => [point.x, -point.y, -point.z]),
  };
}

describe('persistent constrained hand geometry', () => {
  it('tracks a first visible palm independently when every fingertip is cropped', () => {
    const model = createHandModel(), rotation = new Quaternion().setFromAxisAngle(new Vector3(1, .3, 0).normalize(), .7);
    const observation = hand({}, rotation), full = createHandModel().observe(observation, intrinsics, .067);
    for (const tip of [4, 8, 12, 16, 20]) observation.landmarks[tip][0] = 1.1;
    const partial = model.observe(observation, intrinsics, .067);
    expect(partial.quality.wrist).toBeGreaterThan(.9);
    expect(partial.quality.palm).toBeGreaterThan(.9);
    expect(Object.values(partial.quality.fingers)).toEqual([0, 0, 0, 0, 0]);
    expect(partial.articulation!.trackedFingers).toEqual([]);
    expect(new Quaternion(...partial.articulation!.palmQuaternion!).angleTo(new Quaternion(...full.articulation!.palmQuaternion!))).toBeLessThan(.00001);
  });
  it('uses native relative geometry with poor image z, independently of handedness certainty', () => {
    const model = createHandModel(), observation = hand({ index: [.4, .8, .6] });
    observation.landmarks = Array.from({ length: 21 }, () => [.5, .7, 0]);
    observation.confidence = .05;
    const result = model.observe(observation, intrinsics, 1 / 15);
    expect(result.quality.wrist).toBeGreaterThan(.9);
    expect(result.quality.palm).toBeGreaterThan(.9);
    expect(result.quality.fingers.index).toBeGreaterThan(.9);
    result.articulation!.curls.index.forEach((value, joint) => expect(value).toBeCloseTo([.4, .8, .6][joint]));
  });
  it('holds a collapsed finger while independently updating its valid siblings', () => {
    const model = createHandModel();
    const previous = model.observe(hand({ index: [.3, .7, .4] }), intrinsics, .067);
    const partial = hand({ middle: [.5, .9, .6] });
    partial.worldLandmarks![7] = [...partial.worldLandmarks![6]];
    const current = model.observe(partial, intrinsics, .067);
    expect(current.quality.fingers.index).toBe(0);
    expect(current.articulation!.curls.index).toEqual(previous.articulation!.curls.index);
    current.articulation!.curls.middle.forEach((value, joint) => expect(value).toBeCloseTo([.5, .9, .6][joint]));
    expect(current.quality.wrist).toBeGreaterThan(.9);
  });
  it.each(['missing', 'cropped'] as const)('keeps the other fingers usable when a finger is %s', damage => {
    const model = createHandModel();
    const previous = model.observe(hand({ pinky: [.2, .6, .4] }), intrinsics, .067);
    const partial = hand({ index: [.4, .8, .5] });
    if (damage === 'missing') { partial.worldLandmarks![20] = [NaN, NaN, NaN]; partial.landmarks[20] = [NaN, NaN, NaN]; }
    else partial.landmarks[20][0] = 1.1;
    const result = model.observe(partial, intrinsics, .067);
    expect(result.quality.fingers.pinky).toBe(0);
    expect(result.articulation!.curls.pinky).toEqual(previous.articulation!.curls.pinky);
    expect(result.quality.fingers.index).toBeGreaterThan(.9);
    result.articulation!.curls.index.forEach((value, joint) => expect(value).toBeCloseTo([.4, .8, .5][joint]));
  });
  it('keeps a learned scale-normalized bone signature stable through rotation, curl and uniform size changes', () => {
    const model = createHandModel(), original = hand();
    const initial = model.observe(original, intrinsics, .067);
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 1);
    const moved = hand({ index: [.5, 1, .6], middle: [.4, .9, .7], thumb: [.3, .4, .2] }, rotation, 1.15);
    const changed = model.observe(moved, intrinsics, .067);
    expect(initial.shape).toHaveLength(20);
    expect(initial.shape.every(value => value > 0)).toBe(true);
    changed.shape.forEach((value, index) => expect(value).toBeCloseTo(initial.shape[index], 8));
    handShape(moved, intrinsics).forEach((value, index) => expect(value).toBeCloseTo(initial.shape[index], 8));
    changed.articulation!.curls.index.forEach((value, joint) => expect(value).toBeCloseTo([.5, 1, .6][joint]));
  });
  it('rejects deformed bones without teaching the personalized hand their wrong lengths', () => {
    const model = createHandModel();
    const baseline = model.observe(hand({ index: [.3, .7, .4] }), intrinsics, .067);
    const deformed = hand();
    const base = new Vector3(...deformed.worldLandmarks![6]), tip = new Vector3(...deformed.worldLandmarks![7]);
    deformed.worldLandmarks![7] = tip.sub(base).multiplyScalar(2).add(base).toArray() as Vec3;
    for (let i = 0; i < 30; i++) {
      const current = model.observe(deformed, intrinsics, .067);
      expect(current.quality.fingers.index).toBe(0);
      expect(current.articulation!.curls.index).toEqual(baseline.articulation!.curls.index);
      expect(current.shape).toEqual(baseline.shape);
    }
    expect(model.observe(hand(), intrinsics, .067).quality.fingers.index).toBeGreaterThan(.9);
  });
  it('does not learn an obviously stretched finger from the first bad observation', () => {
    const model = createHandModel(), bad = hand();
    bad.worldLandmarks![7][0] += .4;
    const rejected = model.observe(bad, intrinsics, .067);
    expect(rejected.quality.fingers.index).toBe(0);
    expect(rejected.shape.slice(4, 8)).toEqual([0, 0, 0, 0]);
    const recovered = model.observe(hand(), intrinsics, .067);
    expect(recovered.quality.fingers.index).toBeGreaterThan(.9);
    expect(recovered.shape.slice(4, 8).every(value => value > 0)).toBe(true);
  });
  it('bounds each joint and leaves unobserved fingers open instead of inventing a fist', () => {
    const model = createHandModel(), first = hand({ middle: [2, 2.6, 2] });
    first.worldLandmarks![7] = [...first.worldLandmarks![6]];
    const result = model.observe(first, intrinsics, .067);
    expect(result.articulation!.curls.index).toEqual([0, 0, 0]);
    result.articulation!.curls.middle.forEach((value, joint) => expect(value).toBeCloseTo(FINGER_FLEXION_LIMITS.middle[joint]));
  });
  it('keeps collapsed legacy wrists usable without invented articulation and resets held geometry', () => {
    const model = createHandModel();
    const collapsed = hand(); delete collapsed.worldLandmarks;
    collapsed.landmarks = Array.from({ length: 21 }, () => [.5, .7, 0]);
    const empty = model.observe(collapsed, intrinsics, .067);
    expect(empty.quality.wrist).toBeGreaterThan(0);
    expect(empty.quality.wrist).toBeLessThan(.9);
    expect(empty.articulation).toBeUndefined();
    const previous = model.observe(hand({ index: [.3, .7, .4] }), intrinsics, .067);
    const held = model.observe(collapsed, intrinsics, .067);
    expect(held.articulation!.curls).toEqual(previous.articulation!.curls);
    expect(held.articulation!.palmQuaternion).toBeUndefined();
    model.reset(); expect(model.observe(collapsed, intrinsics, .067).articulation).toBeUndefined();
    expect(model.observe(collapsed, intrinsics, .067).shape.every(value => value === 0)).toBe(true);
  });
  it('supports image-only relative geometry and rejects malformed intrinsics or wrist positions', () => {
    const model = createHandModel(), image = hand({ ring: [.3, .7, .4] }); delete image.worldLandmarks;
    const result = model.observe(image, intrinsics, .067);
    result.articulation!.curls.ring.forEach((value, joint) => expect(value).toBeCloseTo([.3, .7, .4][joint]));
    expect(result.quality.fingers.ring).toBeGreaterThan(.75);
    expect(model.observe(image, [0, 1, .5, .5], .067).quality.wrist).toBe(0);
    image.landmarks[0][0] = NaN;
    expect(model.observe(image, intrinsics, .067).quality.wrist).toBe(0);
  });
});
