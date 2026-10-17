import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { FINGERS, type FingerName } from '../src/core/fingerRig';
import { FINGER_FLEXION_LIMITS, handArticulation } from '../src/core/handPose';
import { createHandPredictor, type PhoneHands } from '../src/core/phoneHands';
import type { Vec3 } from '../src/core/project';

const intrinsics: PhoneHands['intrinsics'] = [.9, 1.2, .5, .5];
const roots: Record<FingerName, Vec3> = { thumb: [.04, .025, 0], index: [.035, .08, 0], middle: [0, .085, 0], ring: [-.025, .075, 0], pinky: [-.045, .065, 0] };
function landmarks(curls: Partial<Record<FingerName, Vec3>> = {}, rotation = new Quaternion()): Vec3[] {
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
  return points.map(point => {
    point.applyQuaternion(rotation);
    return [.5 + point.x * intrinsics[0], .75 - point.y * intrinsics[1], -point.z * intrinsics[0]];
  });
}
function packet(seq: number, curls: Partial<Record<FingerName, Vec3>> = {}, rotation?: Quaternion): PhoneHands {
  return { type: 'hands', version: 1, seq, time: seq / 15, status: 'tracking', intrinsics,
    cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: [{ side: 'Left', confidence: .95, landmarks: landmarks(curls, rotation) }] };
}

describe('MediaPipe hand articulation', () => {
  it('prefers native hand-relative geometry for articulation while image landmarks still locate the wrist', () => {
    const p = packet(1, { index: [.4, .8, .6] });
    p.hands[0].worldLandmarks = p.hands[0].landmarks.map(([x, y, z]) => [(x - .5) / intrinsics[0], (y - .75) / intrinsics[1], z / intrinsics[0]]);
    p.hands[0].landmarks = Array.from({ length: 21 }, () => [.5, .75, 0]);
    const predictor = createHandPredictor(); predictor.ingest(p, 0);
    const result = predictor.sample(.1)[0];
    result.articulation!.curls.index.forEach((value, joint) => expect(value).toBeCloseTo([.4, .8, .6][joint]));
    expect(result.screen[0]).toBeCloseTo(.5); expect(result.screen[1]).toBeCloseTo(.75);
  });
  it('maps straight fingers to zero and each bent joint to its own flexion', () => {
    const open = handArticulation(landmarks(), intrinsics)!;
    for (const finger of FINGERS) for (const value of open.curls[finger]) expect(value).toBeCloseTo(0, 6);
    const closed = handArticulation(landmarks({ index: [.4, .8, .6], thumb: [.2, .3, .4] }), intrinsics)!;
    closed.curls.index.forEach((value, joint) => expect(value).toBeCloseTo([.4, .8, .6][joint]));
    closed.curls.thumb.forEach((value, joint) => expect(value).toBeCloseTo([.2, .3, .4][joint]));
    for (const finger of ['middle', 'ring', 'pinky'] as const) for (const value of closed.curls[finger]) expect(value).toBeCloseTo(0, 6);
  });
  it('bounds excessive flexion and does not change curl as the palm rotates', () => {
    const curls = { middle: [2, 2.6, 2] as Vec3 }, rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), .9);
    const original = handArticulation(landmarks(curls), intrinsics)!, turned = handArticulation(landmarks(curls, rotation), intrinsics)!;
    original.curls.middle.forEach((value, joint) => expect(value).toBeCloseTo(FINGER_FLEXION_LIMITS.middle[joint]));
    for (const finger of FINGERS) turned.curls[finger].forEach((value, joint) => expect(value).toBeCloseTo(original.curls[finger][joint], 6));
    const expected = rotation.clone().multiply(new Quaternion(...original.palmQuaternion!));
    expect(new Quaternion(...turned.palmQuaternion!).angleTo(expected)).toBeCloseTo(0, 6);
  });
  it.each(['Left', 'Right'] as const)('keeps a flat splayed or backward-extended %s hand open', side => {
    const spread = landmarks();
    const root = new Vector3(...roots.index), direction = root.clone().normalize().applyAxisAngle(new Vector3(0, 0, 1), .6);
    let length = 0;
    for (let joint = 0; joint < 3; joint++) {
      length += .025 - joint * .004;
      const point = root.clone().addScaledVector(direction, length);
      spread[6 + joint] = [.5 + point.x * intrinsics[0], .75 - point.y * intrinsics[1], 0];
    }
    const mirrored = (points: Vec3[]) => side === 'Right' ? points.map(([x, y, z]) => [1 - x, y, z] as Vec3) : points;
    for (const points of [spread, landmarks({ index: [-.4, -.3, -.2] })]) {
      for (const value of handArticulation(mirrored(points), intrinsics, side)!.curls.index) expect(value).toBeCloseTo(0, 6);
    }
    const closed = handArticulation(mirrored(landmarks({ index: [.4, .8, .6] })), intrinsics, side)!;
    closed.curls.index.forEach((value, joint) => expect(value).toBeCloseTo([.4, .8, .6][joint]));
  });
  it('rejects malformed and collapsed finger chains instead of producing an invented fist', () => {
    expect(handArticulation([], intrinsics)).toBeUndefined();
    const invalid = landmarks(); invalid[8][2] = NaN;
    expect(handArticulation(invalid, intrinsics)).toBeUndefined();
    const collapsed = landmarks(); collapsed[7] = [...collapsed[6]];
    expect(handArticulation(collapsed, intrinsics)).toBeUndefined();
    const unbounded = landmarks(); unbounded[7][0] = Number.MAX_VALUE;
    expect(handArticulation(unbounded, intrinsics)).toBeUndefined();
    expect(handArticulation(landmarks(), [0, 1, .5, .5])).toBeUndefined();
  });
  it('smooths closing and reacquisition, holds finger pose through occlusion, then fades and resets', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1), 0);
    const open = predictor.sample(.03)[0];
    predictor.ingest(packet(2, { index: [.6, 1, .8] }), .067);
    const moving = predictor.sample(.08)[0];
    expect(moving.articulation!.curls.index[1]).toBeGreaterThan(open.articulation!.curls.index[1]);
    expect(moving.articulation!.curls.index[1]).toBeLessThan(1);
    predictor.sample(.15); predictor.ingest({ ...packet(3), hands: [] }, .17);
    const held = predictor.sample(.5)[0];
    expect(held.phase).toBe('holding'); expect(held.landmarks).toEqual([]);
    expect(held.articulation!.curls.index[1]).toBeGreaterThan(moving.articulation!.curls.index[1]);
    predictor.ingest(packet(10), .55);
    const reacquired = predictor.sample(.56)[0];
    expect(reacquired.articulation!.curls.index[1]).toBeGreaterThan(0);
    expect(reacquired.articulation!.curls.index[1]).toBeLessThan(held.articulation!.curls.index[1]);
    predictor.ingest({ ...packet(11), hands: [] }, .6);
    expect(predictor.sample(1.45)[0]).toMatchObject({ phase: 'returning' });
    expect(predictor.sample(1.9)[0].weight).toBe(0);
    predictor.reset(); expect(predictor.sample(2)[0].articulation).toBeUndefined();
  });
  it('compensates camera rotation so a physically stationary palm keeps the same orientation', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1), 0);
    const first = predictor.sample(.03)[0];
    const camera = new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), .5);
    const next = packet(2, {}, camera.clone().invert()); next.cameraQuaternion = camera.toArray();
    predictor.ingest(next, .067);
    const current = predictor.sample(.13)[0];
    expect(new Quaternion(...current.articulation!.palmQuaternion!).angleTo(new Quaternion(...first.articulation!.palmQuaternion!))).toBeCloseTo(0, 6);
  });
  it('predicts an exiting wrist without extrapolating its finger pose or borrowing the other hand', () => {
    const predictor = createHandPredictor(), first = packet(1, { index: [.4, .8, .6] });
    first.hands[0].landmarks.forEach(point => { point[1] -= .6; });
    predictor.ingest(first, 0); predictor.sample(.03);
    const outgoing = packet(2, { index: [.4, .8, .6] });
    outgoing.hands[0].landmarks.forEach(point => { point[1] -= .7; });
    predictor.ingest(outgoing, .067);
    const visible = predictor.sample(.08)[0];
    predictor.ingest({ ...packet(3), hands: [] }, .134);
    const [predicted, other] = predictor.sample(.17);
    expect(predicted.phase).toBe('predicting'); expect(predicted.landmarks).toEqual([]);
    predicted.articulation!.curls.index.forEach((value, joint) => expect(value).toBeCloseTo(visible.articulation!.curls.index[joint]));
    expect(other.articulation).toBeUndefined(); expect(other.weight).toBe(0);
  });
});
