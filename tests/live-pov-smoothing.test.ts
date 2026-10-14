import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createHandGrab, type GrabObject, type HandObjectPose } from '../src/core/handGrab';
import { FINGER_FLEXION_LIMITS, type HandArticulation } from '../src/core/handPose';
import type { HandSnapshot } from '../src/core/phoneHands';
import { alignPhonePov } from '../src/core/phonePov';
import { createLiveHandObjects, createLivePovSmoothing, readPovHandFrame } from '../src/scene/livePovSmoothing';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import { buildMannequin } from '../src/scene/mannequin';

const distance = (a: Vec3, b: Vec3) => new Vector3(...a).distanceTo(new Vector3(...b));

it('advances the whole performance between packets without changing recorded samples', () => {
  const origin = { type: 'pose' as const, version: 1 as const, seq: 0, time: 0, tracking: 'normal' as const, position: [0, 0, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number] };
  const map = alignPhonePov(origin, { position: [0, 0, 0], rotation: [0, 0, 0] });
  const first = { ...map(origin)!, joints: { 'thigh.L': [0, 0, 0] as [number, number, number] }, hipsOffset: [0, 0, 0] as [number, number, number] };
  const target = { ...map({ ...origin, seq: 1, time: .03, position: [0, 0, -.1], quaternion: toQuaternion([0, 30, 0]).toArray() })!, joints: { 'thigh.L': [30, 0, 0] as [number, number, number] }, hipsOffset: [.04, .02, 0] as [number, number, number] };
  const before = structuredClone(target), smoothing = createLivePovSmoothing();
  smoothing.update(first, 1 / 60);
  const a = smoothing.update(target, 1 / 60), b = smoothing.update(target, 1 / 60);
  expect(a.position).not.toEqual(target.position); expect(a.joints['thigh.L'][0]).toBeGreaterThan(0); expect(a.joints['thigh.L'][0]).toBeLessThan(30);
  expect(b.joints['thigh.L'][0]).toBeGreaterThan(a.joints['thigh.L'][0]);
  expect(b.hipsOffset![0]).toBeGreaterThan(a.hipsOffset![0]);
  expect(b.position).not.toEqual(a.position); expect(b.view.quaternion).not.toEqual(a.view.quaternion);
  expect(smoothing.update(target, 1 / 60, { paused: true })).toEqual(target); expect(target).toEqual(before);
});

it('preserves latch and release continuity then converges to captured contact poses after 25 cm of display lag', () => {
  const objects = createLiveHandObjects();
  const raw: HandObjectPose = { objectId: 'cup', time: 1, position: [1, 1, 0], quaternion: [0, 0, 0, 1],
    attachment: { side: 'Left', position: [.1, 0, 0], quaternion: [0, 0, 0, 1] } };
  const frame = (x: number) => ({ time: 1, position: [x, 1, 0] as Vec3, quaternion: [0, 0, 0, 1] as [number, number, number, number] });
  const tick = (pose: HandObjectPose, palm: number) => objects.update([pose], () => frame(palm), 1 / 60)[0];
  expect(tick(raw, .65).position).toEqual(raw.position); // Captured palm .9, displayed palm .65.
  const moved = { ...raw, position: [1.1, 1, 0] as Vec3 };
  let rendered = tick(moved, 1);
  for (let step = 0; step < 60; step++) rendered = tick(moved, 1);
  expect(distance(rendered.position, moved.position)).toBeLessThan(1e-8);
  const released = { ...moved, time: 2, attachment: undefined, position: [1.3, 1, 0] as Vec3, quaternion: toQuaternion([0, 30, 0]).toArray() };
  const releasePosition = tick(released, 1).position;
  expect(releasePosition).toEqual(rendered.position);
  rendered = tick(released, 1);
  expect(rendered.position[0]).toBeGreaterThan(releasePosition[0]); expect(rendered.position[0]).toBeLessThan(released.position[0]);
  for (let step = 0; step < 60; step++) rendered = tick(released, 1);
  expect(distance(rendered.position, released.position)).toBeLessThan(1e-8);
  expect(new Quaternion(...rendered.quaternion).angleTo(new Quaternion(...released.quaternion))).toBeLessThan(1e-7);

  // Regripping where the cup is visibly resting must still satisfy actual capture contact.
  const grab = createHandGrab(), cup: GrabObject = { id: raw.objectId, position: released.position,
    quaternion: released.quaternion, dimensions: [.1, .1, .1], scale: [1, 1, 1] };
  const hand = (amount: number): HandSnapshot => ({ side: 'Left', phase: 'visible', weight: 1, confidence: .95,
    captureAge: 0, target: [0, 0, 0], screen: [.5, .5], velocity: [0, 0], landmarks: [],
    articulation: { curls: Object.fromEntries(Object.entries(FINGER_FLEXION_LIMITS).map(([finger, limits]) =>
      [finger, limits.map(angle => angle * amount)])) as HandArticulation['curls'] } });
  const contact = { ...frame(rendered.position[0]), position: rendered.position };
  grab.update(3, hand(0), contact, cup); grab.update(3.02, hand(1), contact, cup); grab.update(3.16, hand(1), contact, cup);
  expect(grab.held()).toBe(cup.id);
  const regripped = grab.poses()[0], before = structuredClone(regripped);
  expect(tick(regripped, 1.05).position).toEqual(rendered.position);
  for (let step = 0; step < 60; step++) rendered = tick(regripped, 1.3);
  expect(distance(rendered.position, regripped.position)).toBeLessThan(1e-8);
  expect(new Quaternion(...rendered.quaternion).angleTo(new Quaternion(...regripped.quaternion))).toBeLessThan(1e-7);
  expect(regripped).toEqual(before); expect(raw.position).toEqual([1, 1, 0]);
});

it('interpolates MediaPipe arm packets and keeps the held cup attached to the displayed real rig palm', async () => {
  const bytes = await readFile('public/models/humanoid.glb');
  const rig = buildMannequin((await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene);
  const origin = { type: 'pose' as const, version: 1 as const, seq: 0, time: 0, tracking: 'normal' as const,
    position: [0, 0, 0] as Vec3, quaternion: [0, 0, 0, 1] as [number, number, number, number] };
  const baseline = { ...alignPhonePov(origin, { position: [0, 0, 0], rotation: [0, 0, 0] })(origin)!,
    scale: [1, 1, 1] as Vec3, joints: Object.fromEntries(BONES.map(bone => [bone.id, [...bone.rest] as Vec3])) };
  const target = { ...baseline, time: .2, joints: { ...baseline.joints, 'arm.L': [35, 25, -20] as Vec3, 'forearm.L': [65, 0, 0] as Vec3 } };
  const apply = (pose: typeof baseline) => {
    rig.root.position.fromArray(pose.position); rig.root.quaternion.fromArray(pose.quaternion); rig.root.scale.fromArray(pose.scale);
    for (const [id, rotation] of Object.entries(pose.joints)) rig.setJointPose(id, rotation);
    rig.setHipsOffset(pose.hipsOffset ?? [0, 0, 0]); rig.root.updateMatrixWorld(true);
  };
  const hand = (amount: number): HandSnapshot => ({ side: 'Left', phase: 'visible', weight: 1, confidence: .95,
    captureAge: .2, target: [0, 0, 0], screen: [.5, .5], velocity: [0, 0], landmarks: [],
    articulation: { curls: Object.fromEntries(Object.entries(FINGER_FLEXION_LIMITS).map(([finger, limits]) =>
      [finger, limits.map(angle => angle * amount)])) as HandArticulation['curls'] } });
  try {
    const smoothing = createLivePovSmoothing(), objects = createLiveHandObjects(), grab = createHandGrab();
    apply(baseline); const palm = readPovHandFrame(rig, 'Left', 0)!;
    const cup: GrabObject = { id: 'cup', position: new Vector3(...palm.position).add(new Vector3(.02, -.03, .01)).toArray(),
      quaternion: toQuaternion([10, 20, -5]).toArray(), dimensions: [.1, .1, .1], scale: [1, 1, 1] };
    grab.update(0, hand(0), palm, cup);
    grab.update(.02, hand(1), { ...palm, time: .02 }, cup);
    grab.update(.16, hand(1), { ...palm, time: .16 }, cup);
    expect(grab.held()).toBe(cup.id);
    smoothing.update(baseline, 1 / 60);
    objects.update(grab.poses(), side => readPovHandFrame(rig, side, 0), 1 / 60);
    apply(target); const rawPalm = readPovHandFrame(rig, 'Left', .2)!;
    grab.update(.2, hand(1), rawPalm, cup);
    const raw = structuredClone(grab.poses());
    const mediaPipeSettings = { paused: false, handTracking: true, handInput: 'mediapipe' };
    let lastDistance = Infinity, lastPosition = new Vector3();
    for (let frame = 0; frame < 6; frame++) {
      const display = smoothing.update(target, 1 / 60, mediaPipeSettings);
      apply(display);
      const displayPalm = readPovHandFrame(rig, 'Left', .2)!;
      const rendered = objects.update(raw, side => readPovHandFrame(rig, side, .2), 1 / 60)[0];
      const offset = new Vector3(...rendered.position).sub(new Vector3(...displayPalm.position))
        .applyQuaternion(new Quaternion(...displayPalm.quaternion).invert());
      expect(offset.distanceTo(new Vector3(...raw[0].attachment!.position))).toBeLessThan(1e-8);
      const relativeRotation = new Quaternion(...displayPalm.quaternion).invert().multiply(new Quaternion(...rendered.quaternion));
      expect(relativeRotation.angleTo(new Quaternion(...raw[0].attachment!.quaternion))).toBeLessThan(1e-7);
      const distance = new Vector3(...displayPalm.position).distanceTo(new Vector3(...rawPalm.position));
      expect(distance).toBeGreaterThan(.0001); expect(distance).toBeLessThan(lastDistance);
      if (frame) expect(new Vector3(...rendered.position).distanceTo(lastPosition)).toBeGreaterThan(.0001);
      lastDistance = distance; lastPosition.fromArray(rendered.position);
    }
    expect(grab.poses()).toEqual(raw); // Presentation does not modify captured packet transforms.
    grab.release();
    const released = objects.update(grab.poses(), side => readPovHandFrame(rig, side, .2), 1 / 60)[0];
    expect(released.position).toEqual(lastPosition.toArray());
    apply(target);
    let settled = released;
    for (let step = 0; step < 60; step++) settled = objects.update(grab.poses(), side => readPovHandFrame(rig, side, .2), 1 / 60)[0];
    expect(distance(settled.position, grab.poses()[0].position)).toBeLessThan(1e-8);
    grab.reset(); expect(objects.update(grab.poses(), () => undefined, 1 / 60)).toEqual([]);
    expect(objects.update([{ ...raw[0], attachment: undefined }], () => undefined, 1 / 60)[0].position).toEqual(raw[0].position);
  } finally { rig.dispose(); }
});
