import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { createHandGrab, grabObjectAt, grabbedObjectTake, gripAmount, makeReachCup, type GrabObject } from '../src/core/handGrab';
import { FINGER_FLEXION_LIMITS, handArticulation, type HandArticulation } from '../src/core/handPose';
import type { HandSnapshot } from '../src/core/phoneHands';
import { defaultCameraRecording, type MotionSample } from '../src/core/phoneMotion';
import { makeProject, parseProject, putKey, type Vec3 } from '../src/core/project';
import { propGeometrySchema } from '../src/core/propGeometry';
import { reachHandPacket } from './fixtures/reachHands';

function hand(amount: number, overrides: Partial<HandSnapshot> = {}): HandSnapshot {
  const curls = Object.fromEntries(Object.entries(FINGER_FLEXION_LIMITS)
    .map(([finger, limits]) => [finger, limits.map(angle => angle * amount)])) as HandArticulation['curls'];
  return { side: 'Left', phase: 'visible', weight: 1, confidence: .95, captureAge: 0, target: [0, 1, 0],
    screen: [.5, .5], velocity: [0, 0], landmarks: [], articulation: { curls, trackedFingers: ['thumb', 'index', 'middle', 'ring', 'pinky'] }, ...overrides };
}
function articulatedHand(angles: Vec3): HandSnapshot {
  const packet = reachHandPacket(0, 0, angles), observed = packet.hands[0];
  return hand(0, { landmarks: observed.landmarks,
    articulation: handArticulation(observed.landmarks, packet.intrinsics, observed.side, observed.worldLandmarks) });
}
function frame(time: number, position: Vec3 = [0, 1.05, 0], quaternion: MotionSample['quaternion'] = [0, 0, 0, 1]): MotionSample {
  return { time, position, quaternion };
}
const cup: GrabObject = { id: 'cup', position: [.05, 1, 0], quaternion: [0, 0, 0, 1], dimensions: [.15, .12, .1], scale: [1, 1, 1] };
function pickup(grab: ReturnType<typeof createHandGrab>, object: GrabObject = cup, position: Vec3 = [0, 1.05, 0], start = 0) {
  grab.update(start, hand(0), frame(start, position), object);
  grab.update(start + .02, hand(1), frame(start + .02, position), object);
  grab.update(start + .16, hand(1), frame(start + .16, position), object);
}
function expectVector(actual: readonly number[], expected: readonly number[]) {
  expected.forEach((value, axis) => expect(actual[axis]).toBeCloseTo(value, 8));
}

describe('one-hand prop pickup', () => {
  it('requires observed index, middle and ring flexion, normalized to their anatomical limits', () => {
    expect(gripAmount(hand(0))).toBe(0);
    expect(gripAmount(hand(.65))).toBeCloseTo(.65);
    expect(gripAmount(hand(2))).toBe(1);
    expect(gripAmount(hand(-1))).toBe(0);
    expect(gripAmount(hand(1, { articulation: undefined }))).toBeUndefined();
    const partial = hand(1); partial.articulation!.trackedFingers = ['thumb', 'index', 'middle'];
    expect(gripAmount(partial)).toBeUndefined();
  });

  it('recognizes a wrapped cup grip from native hand geometry without demanding a full fist', () => {
    const grab = createHandGrab(), wrapped = articulatedHand([.8, 1.25, .6]);
    wrapped.articulation!.curls.index.forEach((angle, joint) => expect(angle).toBeCloseTo([.8, 1.25, .6][joint]));
    expect(gripAmount(wrapped)).toBeGreaterThan(.4);
    expect(gripAmount(wrapped)).toBeLessThan(.6);
    grab.update(0, articulatedHand([0, 0, 0]), frame(0), cup);
    grab.update(.02, wrapped, frame(.02), cup);
    grab.update(.1, wrapped, frame(.1), cup);
    expect(grab.held()).toBeUndefined();
    grab.update(.16, wrapped, frame(.16), cup);
    expect(grab.held()).toBe(cup.id);
    grab.update(.3, wrapped, frame(.3, [.2, 1.2, 0]), cup);
    expectVector(grab.poses()[0].position, [.25, 1.15, 0]);
    grab.update(.4, articulatedHand([0, 0, 0]), frame(.4), cup);
    grab.update(.51, articulatedHand([0, 0, 0]), frame(.51), cup);
    expect(grab.held()).toBeUndefined();
  });

  it('does not mistake a slight finger bend for a deliberate cup grip', () => {
    const grab = createHandGrab(), relaxed = articulatedHand([.6, .9, .5]);
    expect(gripAmount(relaxed)).toBeGreaterThan(.28);
    expect(gripAmount(relaxed)).toBeLessThan(.4);
    grab.update(0, articulatedHand([0, 0, 0]), frame(0), cup);
    for (const time of [.02, .2, 1]) grab.update(time, relaxed, frame(time), cup);
    expect(grab.held()).toBeUndefined();
    expect(grab.poses()).toEqual([]);
  });

  it('explains missing input and an unarmed closed hand before reporting a usable grip', () => {
    const grab = createHandGrab();
    expect(grab.diagnostics()).toEqual({ status: 'no-object' });
    grab.update(0, hand(1), frame(0));
    expect(grab.diagnostics().status).toBe('no-object');
    grab.update(.02, hand(1), undefined, cup);
    expect(grab.diagnostics()).toEqual({ status: 'no-palm', grip: 1 });
    const partial = hand(1); partial.articulation!.trackedFingers = ['thumb', 'index', 'middle'];
    grab.update(.04, partial, frame(.04), cup);
    expect(grab.diagnostics()).toEqual({ status: 'incomplete-grip', distance: 0 });
    grab.update(.06, undefined, frame(.06), cup);
    expect(grab.diagnostics()).toEqual({ status: 'tracking', distance: 0 });
    grab.update(.08, hand(1), frame(.08), cup);
    expect(grab.diagnostics()).toEqual({ status: 'open-hand', grip: 1, distance: 0 });
    expect(grab.held()).toBeUndefined();
    grab.update(.1, hand(0), frame(.1), cup);
    expect(grab.diagnostics()).toEqual({ status: 'ready', grip: 0, distance: 0 });
  });

  it('reports contact blockers and the measured palm gap before the hand closes', () => {
    const grab = createHandGrab();
    grab.update(0, hand(0), frame(0), { ...cup, scale: [5, 5, 5] });
    expect(grab.diagnostics()).toEqual({ status: 'ready', grip: 0, distance: 0 });
    grab.update(.02, hand(0), frame(.02, [0, 1.05, -.2]), cup);
    expect(grab.diagnostics()).toMatchObject({ status: 'too-far', grip: 0 });
    expect(grab.diagnostics().distance).toBeCloseTo(.15);
    expect(grab.held()).toBeUndefined();
  });

  it('reports closing, holding and releasing while preserving isolated diagnostics across reset', () => {
    const grab = createHandGrab(), wrapped = articulatedHand([.8, 1.25, .6]);
    grab.update(0, hand(0), frame(0), cup);
    grab.update(.02, wrapped, frame(.02), cup);
    expect(grab.diagnostics()).toMatchObject({ status: 'closing', distance: 0 });
    expect(grab.diagnostics().grip).toBeCloseTo(gripAmount(wrapped)!);
    grab.update(.16, wrapped, frame(.16), cup);
    expect(grab.diagnostics().status).toBe('holding');
    const saved = grab.diagnostics(); saved.status = 'too-far'; saved.distance = 99; saved.grip = 0;
    expect(grab.diagnostics()).toMatchObject({ status: 'holding', distance: 0 });
    expect(grab.diagnostics().grip).toBeCloseTo(gripAmount(wrapped)!);
    grab.update(.2, hand(0), frame(.2), cup);
    expect(grab.diagnostics().status).toBe('releasing');
    expect(grab.held()).toBe(cup.id);
    grab.update(.31, hand(0), frame(.31), cup);
    expect(grab.diagnostics().status).toBe('ready');
    expect(grab.held()).toBeUndefined();
    grab.reset();
    expect(grab.diagnostics()).toEqual({ status: 'no-object' });
    expect(saved).toEqual({ status: 'too-far', distance: 99, grip: 0 });
  });

  it('attaches at the current hand-to-cup offset and follows translation and rotation without snapping', () => {
    const grab = createHandGrab(); pickup(grab);
    expect(grab.held()).toBe(cup.id);
    expectVector(grab.poses()[0].position, cup.position);
    const rotation = new Quaternion().setFromEuler(new Euler(0, Math.PI / 2, 0));
    const moved = frame(.2, [.4, 1.3, -.2], rotation.toArray());
    grab.update(.2, hand(1), moved, cup);
    const offset = new Vector3(...cup.position).sub(new Vector3(0, 1.05, 0));
    const expected = offset.applyQuaternion(rotation).add(new Vector3(...moved.position));
    expectVector(grab.poses()[0].position, expected.toArray());
    expectVector(grab.poses()[0].quaternion, rotation.toArray());
  });

  it('retains the cup orientation relative to a rotated hand and tests contact in the rotated cup frame', () => {
    const grab = createHandGrab();
    const cupRotation = new Quaternion().setFromEuler(new Euler(0, 0, Math.PI / 2));
    const object: GrabObject = { ...cup, dimensions: [.1, .5, .1], quaternion: cupRotation.toArray() };
    const contact = new Vector3(.02, .45, 0).applyQuaternion(cupRotation).add(new Vector3(...object.position)).toArray() as Vec3;
    const initialRotation = new Quaternion().setFromEuler(new Euler(.3, -.2, .1));
    grab.update(0, hand(0), frame(0, contact, initialRotation.toArray()), object);
    grab.update(.01, hand(1), frame(.01, contact, initialRotation.toArray()), object);
    grab.update(.15, hand(1), frame(.15, contact, initialRotation.toArray()), object);
    expect(grab.held()).toBe(cup.id);
    const movedRotation = new Quaternion().setFromEuler(new Euler(-.2, .6, .1));
    grab.update(.2, hand(1), frame(.2, contact, movedRotation.toArray()), object);
    const expectedRotation = movedRotation.clone().multiply(initialRotation.clone().invert()).multiply(cupRotation);
    expect(Math.abs(new Quaternion(...grab.poses()[0].quaternion).dot(expectedRotation))).toBeCloseTo(1, 8);
  });

  it('does not grab on an initial fist, from a distance, or merely by moving a closed hand into contact', () => {
    const grab = createHandGrab();
    grab.update(0, hand(1), frame(0), cup);
    grab.update(.2, hand(1), frame(.2), cup);
    expect(grab.held()).toBeUndefined();
    pickup(grab, cup, [0, 1.05, -1], .3);
    expect(grab.held()).toBeUndefined();
    grab.update(.6, hand(1), frame(.6), cup);
    grab.update(.8, hand(1), frame(.8), cup);
    expect(grab.held()).toBeUndefined();
    pickup(grab, cup, undefined, 1);
    expect(grab.held()).toBe(cup.id);
  });

  it('debounces closing and opening, keeps intermediate curls latched, and releases at its final pose', () => {
    const grab = createHandGrab();
    grab.update(0, hand(0), frame(0), cup);
    grab.update(.01, hand(1), frame(.01), cup);
    grab.update(.1, hand(1), frame(.1), cup);
    expect(grab.held()).toBeUndefined();
    grab.update(.11, hand(.34), frame(.11), cup);
    grab.update(.13, hand(1), frame(.13), cup);
    grab.update(.26, hand(1), frame(.26), cup);
    expect(grab.held()).toBe(cup.id);
    grab.update(.3, hand(.34), frame(.3, [.1, 1.1, 0]), cup);
    expect(grab.held()).toBe(cup.id);
    grab.update(.4, hand(0), frame(.4, [.2, 1.2, 0]), cup);
    grab.update(.45, hand(.34), frame(.45, [.2, 1.2, 0]), cup);
    expect(grab.held()).toBe(cup.id);
    grab.update(.5, hand(0), frame(.5, [.3, 1.3, 0]), cup);
    grab.update(.61, hand(0), frame(.61, [.3, 1.3, 0]), cup);
    expect(grab.held()).toBeUndefined();
    const released = grab.poses()[0];
    grab.update(.7, hand(0), frame(.7, [5, 5, 5]), cup);
    expect(grab.poses()[0]).toEqual(released);
  });

  it('releases after a sustained lost hand and requires opening again after reacquisition', () => {
    const grab = createHandGrab(); pickup(grab);
    grab.update(.3, undefined, frame(.3), cup);
    expect(grab.held()).toBe(cup.id);
    grab.update(.7, undefined, frame(.7), cup);
    expect(grab.held()).toBeUndefined();
    grab.update(.8, hand(1), frame(.8), cup);
    grab.update(1, hand(1), frame(1), cup);
    expect(grab.held()).toBeUndefined();
    pickup(grab, cup, undefined, 1.1);
    expect(grab.held()).toBe(cup.id);
  });

  it.each([
    { phase: 'predicting' as const }, { confidence: .5 }, { weight: .5 }, { captureAge: .31 }, { articulation: undefined },
  ])('does not attach using stale, low quality or unobserved grip evidence: %j', overrides => {
    const grab = createHandGrab();
    grab.update(0, hand(0), frame(0), cup);
    grab.update(.02, hand(1, overrides), frame(.02), cup);
    grab.update(.2, hand(1, overrides), frame(.2), cup);
    expect(grab.held()).toBeUndefined();
    expect(grab.poses()).toEqual([]);
    expect(grab.diagnostics()).toEqual({ status: 'articulation' in overrides ? 'incomplete-grip' : 'confidence' in overrides ? 'low-confidence' : 'tracking', distance: 0 });
  });

  it('accepts consistently delayed fresh grip packets and rejects captures beyond the shared age limit', () => {
    for (const age of [.2, .3]) {
      const grab = createHandGrab();
      grab.update(0, hand(0, { captureAge: age }), frame(0), cup);
      grab.update(.02, hand(1, { captureAge: age }), frame(.02), cup);
      grab.update(.16, hand(1, { captureAge: age }), frame(.16), cup);
      expect(grab.held()).toBe(cup.id);
      expect(grab.poses()[0].attachment?.side).toBe('Left');
      grab.release(); expect(grab.poses()[0].attachment).toBeUndefined();
    }
  });

  it('grabs a giant cup at its scaled exterior, follows the palm, and releases at its final pose', () => {
    const grab = createHandGrab(), giant: GrabObject = { ...cup, scale: [50, 50, 50] };
    const contact: Vec3 = [giant.position[0] + giant.dimensions[0] * giant.scale[0] / 2 + .04, 4, 0];
    pickup(grab, giant, contact);
    expect(grab.held()).toBe(giant.id);
    expectVector(grab.poses()[0].position, giant.position);
    const moved: Vec3 = [contact[0] + .4, contact[1] + .3, -.2];
    grab.update(.2, hand(1), frame(.2, moved), giant);
    expectVector(grab.poses()[0].position, [.45, 1.3, -.2]);
    grab.update(.3, hand(0), frame(.3, moved), giant);
    grab.update(.41, hand(0), frame(.41, moved), giant);
    expect(grab.held()).toBeUndefined();
    const released = grab.poses()[0];
    grab.update(.5, hand(0), frame(.5, [0, 0, 0]), giant);
    expect(grab.poses()[0]).toEqual(released);
  });

  it('still requires contact within nine centimeters of a giant cup scaled bounds', () => {
    const grab = createHandGrab(), giant: GrabObject = { ...cup, scale: [50, 50, 50] };
    const distant: Vec3 = [giant.position[0] + giant.dimensions[0] * giant.scale[0] / 2 + .1, 4, 0];
    pickup(grab, giant, distant);
    expect(grab.held()).toBeUndefined();
    expect(grab.poses()).toEqual([]);
    expect(grab.diagnostics().status).toBe('too-far');
    expect(grab.diagnostics().distance).toBeCloseTo(.1);
  });

  it('clears held state if its selected object disappears or changes', () => {
    const grab = createHandGrab(); pickup(grab);
    expect(grab.held()).toBe(cup.id);
    grab.update(.6, hand(1), frame(.6), { ...cup, id: 'other' });
    expect(grab.held()).toBeUndefined();
    pickup(grab, cup, undefined, .7); expect(grab.held()).toBe(cup.id);
    grab.update(1, hand(1), frame(1));
    expect(grab.held()).toBeUndefined();
    grab.reset(); expect(grab.poses()).toEqual([]);
  });

  it('ignores non-finite or out-of-order ticks and returns isolated pose snapshots', () => {
    const grab = createHandGrab(); pickup(grab);
    const saved = grab.poses()[0]; saved.position[0] = 99;
    expectVector(grab.poses()[0].position, cup.position);
    for (const time of [NaN, Infinity, .15, .16]) grab.update(time, hand(0), frame(time, [99, 99, 99]), cup);
    expectVector(grab.poses()[0].position, cup.position);
    expect(grab.held()).toBe(cup.id);
  });

  it('creates a valid cup and samples only visible props, including their scene animation', () => {
    const object = makeReachCup([.3, .8, -.4]), project = makeProject(); project.objects.push(object);
    expect(propGeometrySchema.safeParse(object.geometry).success).toBe(true);
    expect(parseProject(JSON.stringify(project)).objects.at(-1)).toEqual(object);
    expect(object.dimensions.every(value => value > 0 && value < .2)).toBe(true);
    const animated = putKey(project, 'model', 'position', 0, [.4, 1, -.2], 'smooth', undefined, object.id);
    expectVector(grabObjectAt(animated, object.id, 0)!.position, [.4, 1, -.2]);
    expect(grabObjectAt(project, project.objects[0].id, 0)).toBeUndefined();
    expect(grabObjectAt(project, 'missing', 0)).toBeUndefined();
    object.hidden = true; expect(grabObjectAt(project, object.id, 0)).toBeUndefined();
  });

  it('records pickup motion into prop animation tracks and rejects discontinuous capture', () => {
    const samples = [frame(10), frame(10.1, [.1, 1.1, 0]), frame(10.2, [.2, 1.2, 0])];
    const take = grabbedObjectTake(cup.id, samples, defaultCameraRecording);
    expect(take.objectId).toBe(cup.id); expect(take.asset.kind).toBe('box');
    expect(take.asset.tracks.map(track => track.channel)).toEqual(['position', 'rotation']);
    expect(take.asset.tracks.every(track => track.objectId === cup.id && track.target === 'model')).toBe(true);
    expectVector(take.asset.tracks[0].keys.at(-1)!.value, samples.at(-1)!.position);
    expect(() => grabbedObjectTake(cup.id, [frame(0), frame(1)], defaultCameraRecording)).toThrow('Tracking contains a gap');
  });
});
