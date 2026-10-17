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
    const map = alignPhonePov(start, target), aligned = map(start)!;
    expect(aligned.position).toEqual(target.position);
    expectQuaternion(aligned.quaternion, toQuaternion(target.rotation));
    expectQuaternion(aligned.headQuaternion, toQuaternion(target.headRotation!));
    const expectedView = toQuaternion(target.rotation).multiply(toQuaternion(target.parentRotation!)).multiply(toQuaternion(target.headRotation!)).multiply(toQuaternion([0, 180, 0]));
    expectQuaternion(aligned.view.quaternion, expectedView);
    const eye = new Vector3(0, 3.6, .1).applyQuaternion(toQuaternion(target.rotation)).add(new Vector3(...target.position));
    expect(new Vector3(...aligned.view.position).distanceTo(eye)).toBeLessThan(1e-8);
    const stationary = map({ ...start, time: start.time + .1 })!;
    expectQuaternion(stationary.quaternion, toQuaternion(target.rotation));
    expectQuaternion(stationary.headQuaternion, toQuaternion(target.headRotation!));
    expectQuaternion(stationary.view.quaternion, expectedView);
  });

  it('moves toward the head heading and reverses that direction when stepping backward', () => {
    const map = alignPhonePov(pose(), anchor);
    const forward = map(pose({ time: 1.1, position: [0, 0, -.2] }))!;
    expect(forward.position).toEqual([3, .2, 4.2]);
    const gaze = toQuaternion([0, 90, 0]);
    const turn = map(pose({ time: 1.2, position: [0, 0, -.2], quaternion: gaze.toArray() }))!;
    expect(turn.position).toEqual(forward.position);
    const steered = map(pose({ time: 1.3, position: [-.3, 0, -.2], quaternion: gaze.toArray() }))!;
    expect(new Vector3(...steered.position).distanceTo(new Vector3(3.3, .2, 4.2))).toBeLessThan(1e-8);
    const backward = map(pose({ time: 1.4, position: [-.1, 0, -.2], quaternion: gaze.toArray() }))!;
    expect(new Vector3(...backward.position).distanceTo(new Vector3(3.1, .2, 4.2))).toBeLessThan(1e-8);
    expectQuaternion(backward.view.quaternion, toQuaternion([0, 180, 0]).multiply(gaze));
  });

  it('uses horizontal travel distance for head-steered movement, including sideways travel', () => {
    const straight = alignPhonePov(pose(), anchor, 2), turned = alignPhonePov(pose(), anchor, 2);
    const travel = pose({ time: 1.1, position: [0, 4, -.3] });
    const forward = straight(travel)!, sideways = turned({ ...travel, quaternion: toQuaternion([0, 90, 0]).toArray() })!;
    expect(new Vector3(...forward.position).distanceTo(new Vector3(3, .2, 4.6))).toBeLessThan(1e-8);
    expect(new Vector3(...sideways.position).distanceTo(new Vector3(3.6, .2, 4))).toBeLessThan(1e-8);
    expect(sideways.position[1]).toBe(anchor.position[1]);
    expectQuaternion(sideways.view.quaternion, toQuaternion([0, 270, 0]));
  });

  it('smoothly brings the body around to gaze while the head keeps the exact view direction', () => {
    const still = alignPhonePov(pose(), anchor), moving = alignPhonePov(pose(), anchor);
    const gaze = toQuaternion([0, 90, 0]), expectedView = toQuaternion([0, 180, 0]).multiply(gaze);
    const turned = still(pose({ time: 1.1, quaternion: gaze.toArray() }))!;
    const walking = moving(pose({ time: 1.1, position: [0, 0, -.1], quaternion: gaze.toArray() }))!;
    const initialBody = new Quaternion(), targetBody = gaze;
    expect(new Quaternion(...turned.quaternion).angleTo(initialBody)).toBeGreaterThan(.01);
    expect(new Quaternion(...turned.quaternion).angleTo(targetBody)).toBeGreaterThan(.01);
    expect(new Quaternion(...walking.quaternion).angleTo(targetBody)).toBeLessThan(new Quaternion(...turned.quaternion).angleTo(targetBody));
    for (const mapped of [turned, walking]) {
      expectQuaternion(mapped.view.quaternion, expectedView);
      expectQuaternion(new Quaternion(...mapped.quaternion).multiply(new Quaternion(...mapped.headQuaternion)).multiply(toQuaternion([0, 180, 0])).toArray(), expectedView);
    }
    let settled = turned;
    for (let frame = 2; frame <= 30; frame++) settled = still(pose({ time: 1 + frame / 10, quaternion: gaze.toArray() }))!;
    expect(new Quaternion(...settled.quaternion).angleTo(targetBody)).toBeLessThan(.01);
    expect(new Quaternion(...settled.headQuaternion).angleTo(new Quaternion())).toBeLessThan(.01);
    expectQuaternion(settled.view.quaternion, expectedView);
  });

  it('accumulates a new travel direction after turning without rotating the path already walked', () => {
    const origin = pose({ position: [5, 1.5, -3] }), map = alignPhonePov(origin, anchor, 2);
    const first = map({ ...origin, time: 1.1, position: [5, 1.5, -3.5] })!;
    expect(new Vector3(...first.position).distanceTo(new Vector3(3, .2, 5))).toBeLessThan(1e-8);
    let turned = first;
    for (let frame = 1; frame <= 15; frame++) {
      turned = map({ ...origin, time: 1.1 + frame / 10, position: [5, 1.5, -3.5], quaternion: toQuaternion([0, 90, 0]).toArray() })!;
      expect(turned.position).toEqual(first.position);
    }
    const next = map({ ...origin, time: 2.7, position: [4.75, 1.5, -3.5], quaternion: toQuaternion([0, 90, 0]).toArray() })!;
    expect(new Vector3(...next.position).distanceTo(new Vector3(3.5, .2, 5))).toBeLessThan(1e-8);
    expect(new Quaternion(...turned.quaternion).angleTo(toQuaternion([0, 90, 0]))).toBeLessThan(.03);
  });

  it('holds the root for stale or out-of-order samples and restarts travel from the fresh phone position', () => {
    const map = alignPhonePov(pose(), anchor);
    const first = map(pose({ time: 1.1, position: [0, 0, -.1] }))!;
    for (const packet of [pose({ time: 1.1, position: [0, 0, -10] }), pose({ time: 1.05, position: [0, 0, -20] }), pose({ time: 2, position: [0, 0, -30] })]) {
      expect(map(packet)!.position).toEqual(first.position);
    }
    const resumed = map(pose({ time: 2.1, position: [0, 0, -30.1] }))!;
    expect(new Vector3(...resumed.position).distanceTo(new Vector3(3, .2, 4.2))).toBeLessThan(1e-8);
  });

  it.each([30, 60])('does not accumulate stationary AR jitter at %s Hz even at 10× sensitivity', rate => {
    const map = alignPhonePov(pose(), anchor, 10);
    for (let frame = 1; frame <= rate * 3; frame++) {
      const noise = frame % 2 ? .0005 : -.0005;
      const mapped = map(pose({ time: 1 + frame / rate, position: [noise, noise, 0] }))!;
      expect(mapped.position).toEqual(anchor.position);
      expectQuaternion(mapped.quaternion, toQuaternion(anchor.rotation));
    }
  });

  it('takes the short turn through the 180-degree heading boundary', () => {
    const origin = pose({ quaternion: toQuaternion([0, 170, 0]).toArray() });
    const map = alignPhonePov(origin, { ...anchor, rotation: [0, 170, 0] });
    let previous = toQuaternion([0, 170, 0]);
    for (let frame = 1; frame <= 20; frame++) {
      const mapped = map(pose({ time: 1 + frame / 10, quaternion: toQuaternion([0, -170, 0]).toArray() }))!;
      const current = new Quaternion(...mapped.quaternion), turn = previous.clone().invert().multiply(current);
      const localForward = new Vector3(0, 0, 1).applyQuaternion(turn);
      expect(localForward.x).toBeGreaterThan(0);
      expect(current.angleTo(previous)).toBeLessThan(10 * Math.PI / 180);
      expectQuaternion(mapped.view.quaternion, toQuaternion([0, 10, 0]));
      previous = current;
    }
    expect(previous.angleTo(toQuaternion([0, -170, 0]))).toBeLessThan(.01);
  });

  it.each(['pitch', 'roll'] as const)('keeps %s-only phone movement out of torso yaw through vertical and inverted poses', axis => {
    const map = alignPhonePov(pose(), anchor);
    [80, 89, 90, 91, 100, 179, 180, 181, 270, 360].forEach((angle, frame) => {
      const rotation = toQuaternion(axis === 'pitch' ? [angle, 0, 0] : [0, 0, angle]);
      const mapped = map(pose({ time: 1 + (frame + 1) / 10, position: [frame / 10, 0, 0], quaternion: rotation.toArray() }))!;
      expectQuaternion(mapped.quaternion, toQuaternion(anchor.rotation));
      expectQuaternion(mapped.view.quaternion, toQuaternion([0, 180, 0]).multiply(rotation));
    });
  });

  it.each(['pitch', 'roll', 'mixed'] as const)('follows real yaw with %s tilt after a tilted phone calibration', axis => {
    const origin = pose({ quaternion: toQuaternion([55, 25, -30]).toArray() });
    const target: PovAnchor = { ...anchor, rotation: [0, 55, 0] };
    const map = alignPhonePov(origin, target), yaw = toQuaternion([0, 45, 0]);
    const tilt = toQuaternion(axis === 'pitch' ? [100, 0, 0] : axis === 'roll' ? [0, 0, 100] : [60, 0, 90]);
    const turnedPhone = new Quaternion(...origin.quaternion).multiply(yaw).multiply(tilt);
    const expectedView = toQuaternion(target.rotation).multiply(toQuaternion([0, 180, 0])).multiply(yaw).multiply(tilt);
    let mapped = map(origin)!;
    for (let frame = 1; frame <= 30; frame++) {
      mapped = map(pose({ time: 1 + frame / 10, quaternion: turnedPhone.toArray() }))!;
      expectQuaternion(mapped.view.quaternion, expectedView);
    }
    expect(new Quaternion(...mapped.quaternion).angleTo(toQuaternion([0, 100, 0]))).toBeLessThan(.01);
  });

  it.each([{ rotation: [60, 0, 90] as Vec3 }, { rotation: [30, 0, 45] as Vec3 }])('keeps combined pitch/roll $rotation out of torso yaw', ({ rotation }) => {
    const map = alignPhonePov(pose(), anchor), phoneRotation = toQuaternion(rotation);
    for (let frame = 1; frame <= 30; frame++) {
      const mapped = map(pose({ time: 1 + frame / 10, quaternion: phoneRotation.toArray() }))!;
      expectQuaternion(mapped.quaternion, toQuaternion(anchor.rotation));
      expectQuaternion(mapped.view.quaternion, toQuaternion([0, 180, 0]).multiply(phoneRotation));
    }
  });

  it('keeps a rolling phone heading continuous as its pitch crosses vertical and is rebased', () => {
    const map = alignPhonePov(pose(), anchor);
    let phone = pose(), held = map(phone)!;
    for (let frame = 0; frame <= 20; frame++) {
      phone = pose({ time: 1.1 + frame / 10, quaternion: toQuaternion([80 + frame, 0, frame * 4.5]).toArray() });
      held = map(phone)!;
      expectQuaternion(held.quaternion, toQuaternion(anchor.rotation));
      expectQuaternion(held.view.quaternion, toQuaternion([0, 180, 0]).multiply(new Quaternion(...phone.quaternion)));
    }
    const rebase = alignPhonePov(phone, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)),
      headRotation: held.headRotation, bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading }, 8);
    for (let frame = 0; frame <= 10; frame++) {
      const mapped = rebase({ ...phone, time: phone.time + frame / 10 })!;
      expectQuaternion(mapped.quaternion, toQuaternion(anchor.rotation));
      expectQuaternion(mapped.view.quaternion, new Quaternion(...held.view.quaternion));
    }
  });

  it('responds to an upright 180-degree yaw change without mistaking it for inverted pitch or roll', () => {
    const map = alignPhonePov(pose(), anchor), yaw = toQuaternion([0, 180, 0]);
    let mapped = map(pose())!;
    for (let frame = 1; frame <= 30; frame++) mapped = map(pose({ time: 1 + frame / 10, quaternion: yaw.toArray() }))!;
    expect(new Quaternion(...mapped.quaternion).angleTo(yaw)).toBeLessThan(.01);
    expectQuaternion(mapped.view.quaternion, toQuaternion([0, 180, 0]).multiply(yaw));
  });

  it('keeps body heading while the phone tilts into an inverted pose', () => {
    const map = alignPhonePov(pose(), anchor), yaw = toQuaternion([0, 45, 0]);
    const turned = map(pose({ time: 1.1, quaternion: yaw.toArray() }))!;
    const invertedPhone = yaw.clone().multiply(toQuaternion([180, 0, 0]));
    const expectedView = toQuaternion([0, 180, 0]).multiply(invertedPhone);
    let mapped = turned;
    for (let frame = 1; frame <= 30; frame++) {
      mapped = map(pose({ time: 1.1 + frame / 10, quaternion: invertedPhone.toArray() }))!;
      expectQuaternion(mapped.view.quaternion, expectedView);
    }
    expect(new Quaternion(...mapped.quaternion).angleTo(yaw)).toBeLessThan(.01);
  });

  it.each(['pitch', 'roll'] as const)('finishes a torso turn after rebasing with inverted %s', axis => {
    const map = alignPhonePov(pose(), anchor), yaw = toQuaternion([0, 90, 0]);
    const turned = map(pose({ time: 1.1, quaternion: yaw.toArray() }))!;
    const invertedPhone = pose({ time: 1.2, quaternion: yaw.clone().multiply(toQuaternion(axis === 'pitch' ? [180, 0, 0] : [0, 0, 180])).toArray() });
    const held = map(invertedPhone)!;
    expect(held.viewHeading).toBe(turned.viewHeading);
    const rebase = alignPhonePov(invertedPhone, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)),
      headRotation: held.headRotation, bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading }, 8);
    let mapped = rebase(invertedPhone)!;
    expectQuaternion(mapped.quaternion, new Quaternion(...held.quaternion));
    expectQuaternion(mapped.headQuaternion, new Quaternion(...held.headQuaternion));
    for (let frame = 1; frame <= 30; frame++) {
      mapped = rebase({ ...invertedPhone, time: invertedPhone.time + frame / 10 })!;
      expectQuaternion(mapped.view.quaternion, new Quaternion(...held.view.quaternion));
      expect(mapped.viewHeading).toBeCloseTo(turned.viewHeading, 12);
    }
    expect(new Quaternion(...mapped.quaternion).angleTo(yaw)).toBeLessThan(.01);
  });

  it.each([90, -90])('preserves the torso target when rebasing at a vertical pitch of %s', pitch => {
    const map = alignPhonePov(pose(), anchor), yaw = toQuaternion([0, 90, 0]);
    map(pose({ time: 1.1, quaternion: yaw.toArray() }));
    const verticalPhone = pose({ time: 1.2, quaternion: yaw.clone().multiply(toQuaternion([pitch, 0, 0])).toArray() });
    const held = map(verticalPhone)!;
    const rebase = alignPhonePov(verticalPhone, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)),
      headRotation: held.headRotation, bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading });
    const aligned = rebase(verticalPhone)!;
    expectQuaternion(aligned.quaternion, new Quaternion(...held.quaternion));
    expectQuaternion(aligned.headQuaternion, new Quaternion(...held.headQuaternion));
    let mapped = aligned;
    for (let frame = 1; frame <= 30; frame++) {
      mapped = rebase({ ...verticalPhone, time: verticalPhone.time + frame / 10 })!;
      expectQuaternion(mapped.view.quaternion, new Quaternion(...held.view.quaternion));
    }
    expect(new Quaternion(...mapped.quaternion).angleTo(yaw)).toBeLessThan(.01);
    const pastVertical = rebase({ ...verticalPhone, time: 4.3, quaternion: yaw.clone().multiply(toQuaternion([pitch + Math.sign(pitch) * 10, 0, 0])).toArray() })!;
    expect(new Quaternion(...pastVertical.quaternion).angleTo(yaw)).toBeLessThan(.01);
  });

  it('calibrates displacement on the horizontal plane regardless of phone pitch and roll', () => {
    const start = pose({ position: [2, 1.4, -3], quaternion: toQuaternion([55, 25, -30]).toArray() });
    const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...start.quaternion));
    forward.y = 0; forward.normalize();
    const target: PovAnchor = { ...anchor, rotation: [0, 65, 0] };
    const next = alignPhonePov(start, target, 5)(pose({ time: 1.1, position: new Vector3(...start.position).add(forward).add(new Vector3(0, 2, 0)).toArray(), quaternion: start.quaternion }))!;
    const expected = new Vector3(0, 0, 5).applyQuaternion(toQuaternion(target.rotation)).add(new Vector3(...target.position));
    expect(new Vector3(...next.position).distanceTo(expected)).toBeLessThan(1e-8);
    expect(next.position[1]).toBe(target.position[1]);
    expect(new Vector3(...next.position).distanceTo(new Vector3(...target.position))).toBeCloseTo(5);
  });

  it('supports vertical phone calibration and rejects unreliable tracking or sensitivity', () => {
    const start = pose({ quaternion: toQuaternion([90, 0, 0]).toArray() });
    const mapped = alignPhonePov(start, anchor)(pose({ time: 1.1, position: [0, 0, -1], quaternion: start.quaternion }))!;
    expect(mapped.position[2]).toBeCloseTo(5);
    expect(mapped.position.every(Number.isFinite)).toBe(true);
    for (const tracking of ['limited', 'unavailable'] as const) {
      expect(alignPhonePov(pose(), anchor)(pose({ tracking }))).toBeNull();
      expect(() => alignPhonePov(pose({ tracking }), anchor)).toThrow(/tracking/);
    }
    for (const gain of [0, 11, NaN, Infinity]) expect(() => alignPhonePov(pose(), anchor, gain)).toThrow(/sensitivity/);
  });

  it.each([1, -1] as const)('keeps physical travel direction %s while phone pitch crosses vertical', direction => {
    const origin = pose({ quaternion: toQuaternion([90, 0, 0]).toArray() }), map = alignPhonePov(origin, anchor);
    [89, 90, 91, 100].forEach((pitch, frame) => {
      const mapped = map(pose({ time: 1.1 + frame / 10, position: [0, 0, -direction * .12 * (frame + 1)], quaternion: toQuaternion([pitch, 0, 0]).toArray() }))!;
      expect(mapped.travelDirection).toBe(direction);
      expect(new Vector3(...mapped.position).distanceTo(new Vector3(3, .2, 4 + direction * .12 * (frame + 1)))).toBeLessThan(1e-8);
      expect(mapped.viewHeading).toBeCloseTo(Math.PI, 12);
    });
  });

  it('preserves physical forward and backward motion when rebasing after looking past vertical', () => {
    const origin = pose({ quaternion: toQuaternion([90, 0, 0]).toArray() }), map = alignPhonePov(origin, anchor);
    const pastVertical = pose({ time: 1.1, position: [0, 0, -.12], quaternion: toQuaternion([91, 0, 0]).toArray() });
    const held = map(pastVertical)!;
    const rebase = alignPhonePov(pastVertical, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)),
      headRotation: held.headRotation, bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading, phoneAngles: held.phoneAngles });
    const aligned = rebase(pastVertical)!;
    expect(aligned.position).toEqual(held.position);
    expectQuaternion(aligned.view.quaternion, new Quaternion(...held.view.quaternion));
    const forward = rebase({ ...pastVertical, time: 1.2, position: [0, 0, -.24], quaternion: toQuaternion([100, 0, 0]).toArray() })!;
    expect(forward.travelDirection).toBe(1);
    expect(new Vector3(...forward.position).distanceTo(new Vector3(...held.position).add(new Vector3(0, 0, .12)))).toBeLessThan(1e-8);
    const backward = rebase({ ...pastVertical, time: 1.3, quaternion: toQuaternion([110, 0, 0]).toArray() })!;
    expect(backward.travelDirection).toBe(-1);
    expect(new Vector3(...backward.position).distanceTo(new Vector3(...held.position))).toBeLessThan(1e-8);
  });

  it('updates the physical forward heading after an upright 180-degree phone turn during a pause', () => {
    const held = alignPhonePov(pose(), anchor)(pose({ time: 1.1, position: [0, 0, -.12] }))!;
    const repositioned = pose({ time: 3, position: [2, 0, 5], quaternion: toQuaternion([0, 180, 0]).toArray() });
    const rebase = alignPhonePov(repositioned, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)),
      headRotation: held.headRotation, bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading, phoneAngles: held.phoneAngles });
    const aligned = rebase(repositioned)!;
    expect(aligned.position).toEqual(held.position);
    expectQuaternion(aligned.view.quaternion, new Quaternion(...held.view.quaternion));
    const forward = rebase({ ...repositioned, time: 3.1, position: [2, 0, 5.12] })!;
    expect(forward.travelDirection).toBe(1);
    expect(new Vector3(...forward.position).distanceTo(new Vector3(...held.position).add(new Vector3(0, 0, .12)))).toBeLessThan(1e-8);
    const backward = rebase({ ...repositioned, time: 3.2 })!;
    expect(backward.travelDirection).toBe(-1);
    expect(new Vector3(...backward.position).distanceTo(new Vector3(...held.position))).toBeLessThan(1e-8);
  });

  it('reanchors movement sensitivity at the held body and gaze without a jump', () => {
    const moved = pose({ time: 1.1, position: [.2, .1, -.3], quaternion: toQuaternion([15, 30, -10]).toArray() });
    const held = alignPhonePov(pose(), anchor, 2)(moved)!;
    expect(new Quaternion(...held.quaternion).angleTo(toQuaternion(anchor.rotation))).toBeGreaterThan(.1);
    const rebase = alignPhonePov(moved, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)), headRotation: held.headRotation,
      bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading }, 8);
    const aligned = rebase(moved)!;
    expect(aligned.position).toEqual(held.position);
    expectQuaternion(aligned.quaternion, new Quaternion(...held.quaternion));
    expectQuaternion(aligned.headQuaternion, new Quaternion(...held.headQuaternion));
    expectQuaternion(aligned.view.quaternion, new Quaternion(...held.view.quaternion));
    expect(new Vector3(...aligned.view.position).distanceTo(new Vector3(...held.view.position))).toBeLessThan(1e-8);
    const resumed = rebase({ ...moved, time: 10 })!;
    expectQuaternion(resumed.quaternion, new Quaternion(...held.quaternion));
    expectQuaternion(resumed.headQuaternion, new Quaternion(...held.headQuaternion));
    expectQuaternion(resumed.view.quaternion, new Quaternion(...held.view.quaternion));
  });

  it.each([false, true])('finishes an in-progress torso turn after rebasing while moving=%s', moving => {
    const turnedPhone = pose({ time: 1.1, quaternion: toQuaternion([0, 90, 0]).toArray() });
    const held = alignPhonePov(pose(), anchor)(turnedPhone)!;
    const rebase = alignPhonePov(turnedPhone, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)),
      headRotation: held.headRotation, bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading }, 8);
    const aligned = rebase(turnedPhone)!;
    expectQuaternion(aligned.quaternion, new Quaternion(...held.quaternion));
    expectQuaternion(aligned.headQuaternion, new Quaternion(...held.headQuaternion));
    expect(aligned.bodyHeadingOffset).toBe(held.bodyHeadingOffset);
    let settled = aligned;
    for (let frame = 1; frame <= 30; frame++) {
      settled = rebase({ ...turnedPhone, time: turnedPhone.time + frame / 10, position: [moving ? frame / 10 : 0, 0, 0] })!;
      expectQuaternion(settled.view.quaternion, new Quaternion(...held.view.quaternion));
    }
    expect(new Quaternion(...settled.quaternion).angleTo(toQuaternion([0, 90, 0]))).toBeLessThan(.01);
    expect(new Quaternion(...settled.headQuaternion).angleTo(new Quaternion())).toBeLessThan(.01);
  });

  it('preserves head-steered travel after a tilted calibration is rebased with new sensitivity', () => {
    const origin = pose({ position: [1, 1.5, 2], quaternion: toQuaternion([55, 25, -30]).toArray() });
    const moved = pose({ time: 1.1, position: [1.2, 1.6, 1.7], quaternion: toQuaternion([10, -40, 25]).toArray() });
    const next = pose({ time: 1.2, position: [1.5, 2, 1], quaternion: moved.quaternion });
    const map = alignPhonePov(origin, anchor, 2), held = map(moved)!;
    const rebased = alignPhonePov(moved, { ...anchor, position: held.position, rotation: fromQuaternion(new Quaternion(...held.quaternion)), headRotation: held.headRotation,
      bodyHeadingOffset: held.bodyHeadingOffset, viewHeading: held.viewHeading }, 8)(next)!;
    const expected = new Vector3(...map(next)!.position).sub(new Vector3(...held.position)).multiplyScalar(4).add(new Vector3(...held.position));
    expect(new Vector3(...rebased.position).distanceTo(expected)).toBeLessThan(1e-8);
    expectQuaternion(rebased.view.quaternion, new Quaternion(...held.view.quaternion));
    for (const bodyHeadingOffset of [NaN, Infinity]) expect(() => alignPhonePov(origin, { ...anchor, bodyHeadingOffset })).toThrow(/calibration/);
    for (const viewHeading of [NaN, Infinity]) expect(() => alignPhonePov(origin, { ...anchor, viewHeading })).toThrow(/calibration/);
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
        const map = alignPhonePov(origin, target);
        let mapped = map(origin)!;
        for (let frame = 1; frame <= 10; frame++) mapped = map(pose({ time: 1 + frame / 10, quaternion: toQuaternion([-25, 40, -12]).toArray() }))!;
        expect(new Quaternion(...mapped.quaternion).angleTo(toQuaternion(target.rotation))).toBeGreaterThan(.5);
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

  it('records and replays torso following with the compensated head preserving world gaze', () => {
    const map = alignPhonePov(pose({ time: 100 }), { position: [0, 0, 0], rotation: [0, 0, 0] });
    const samples = Array.from({ length: 121 }, (_, frame) => map(pose({ time: 100 + frame / 60,
      position: [frame / 60, 0, 0], quaternion: toQuaternion([0, frame * .75, 0]).toArray() }))!);
    const asset = povTake(samples);
    let project = insertClip(makeProject(), asset, HUMANOID_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 4);
    project = parseProject(JSON.stringify(project));
    expect(toQuaternion(sample(project, 'model', 'rotation', 5)).angleTo(new Quaternion())).toBeGreaterThan(1);
    for (let frame = 0; frame <= 60; frame++) {
      const time = 1 + frame / 15;
      const root = toQuaternion(sample(project, 'model', 'rotation', time));
      const head = toQuaternion(sample(project, 'head', 'rotation', time));
      expectQuaternion(root.toArray(), new Quaternion(...samples[frame * 2].quaternion));
      expectQuaternion(root.multiply(head).multiply(toQuaternion([0, 180, 0])).toArray(), new Quaternion(...samples[frame * 2].view.quaternion));
      expect(sample(project, 'model', 'position', time)[0]).toBeCloseTo(samples[frame * 2].position[0]);
    }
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
    const halfway = new Vector3(0, 0, .2).applyQuaternion(toQuaternion([0, 40, 0])).add(new Vector3(...anchor.position));
    expect(new Vector3(...middle.position).distanceTo(halfway)).toBeLessThan(1e-8);
    expectQuaternion(middle.headQuaternion, new Quaternion(...a.headQuaternion).slerp(new Quaternion(...b.headQuaternion), .5));
    expectQuaternion(toQuaternion(middle.joints!['thigh.L']).toArray(), toQuaternion(a.joints!['thigh.L']).slerp(toQuaternion(b.joints!['thigh.L']), .5));
    expect(middle.view.time).toBe(1.05);
    expectQuaternion(middle.view.quaternion, new Quaternion(...a.view.quaternion).slerp(new Quaternion(...b.view.quaternion), .5));
  });

  it('records pelvis offsets independently of root travel and replays them after persistence', () => {
    const map = alignPhonePov(pose({ time: 100 }), anchor);
    const samples = Array.from({ length: 61 }, (_, i): PovSample => ({ ...map(pose({ time: 100 + i / 60 }))!, hipsOffset: [.04 * Math.sin(i / 10), .02 * Math.cos(i / 10), 0] }));
    const asset = povTake(samples);
    const project = parseProject(JSON.stringify(insertClip(makeProject(), asset, HUMANOID_ID, 0)));
    expect(asset.tracks.filter(track => track.target === 'hips' && track.channel === 'position')).toHaveLength(1);
    for (let frame = 0; frame <= 30; frame++) {
      const actual = sample(project, 'hips', 'position', frame / 30), expected = samples[frame * 2].hipsOffset!;
      for (let axis = 0; axis < 3; axis++) expect(actual[axis]).toBeCloseTo(expected[axis], 5);
    }
    expect(sample(project, 'model', 'position', .5)).toEqual(anchor.position);
  });
});
