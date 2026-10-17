import { expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createMediaPipeHands } from '../src/core/mediaPipeHands';
import { palmSpan } from '../src/core/handGeometry';
import { handFilterModes } from '../src/core/handSmoothing';
import type { HandSide, PhoneHands } from '../src/core/phoneHands';
import type { Vec3 } from '../src/core/project';

const view = { time: 0, position: [0, 1.7, 0] as Vec3, quaternion: [0, 0, 0, 1] as [number, number, number, number] };
const physical = new Vector3(-.08, -.02, -.5);
function packet(seq = 1, wrist = physical, side: HandSide = 'Left', curl = 0, rotation = new Quaternion()): PhoneHands {
  const roots = [[.04, .025], [.035, .08], [0, .085], [-.025, .075], [-.045, .065]];
  const points = Array.from({ length: 21 }, () => new Vector3());
  roots.forEach(([x, y], finger) => {
    const root = 1 + finger * 4, direction = new Vector3(x, y, 0).normalize();
    const axis = new Vector3(-direction.y, direction.x, 0).normalize();
    points[root].set(x, y, 0);
    for (let joint = 0; joint < 3; joint++) {
      direction.applyAxisAngle(axis, curl);
      points[root + joint + 1].copy(points[root + joint]).addScaledVector(direction, .025 - joint * .004);
    }
  });
  points.forEach(point => point.applyQuaternion(rotation));
  const landmarks = points.map(offset => {
    const point = wrist.clone().add(offset);
    return [.5 + point.x / -point.z, .5 - point.y / -point.z, -offset.z] as Vec3;
  });
  return { type: 'hands', version: 1, seq, time: seq / 30, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: [20, -10, 30], cameraQuaternion: [0, 1, 0, 0],
    hands: [{ side, confidence: .95, depth: 1.8, depthQuality: { support: 20, spread: .01 },
      forearm: { elbow: [.2, .3], confidence: 1 }, landmarks,
      worldLandmarks: points.map(offset => [offset.x, -offset.y, -offset.z] as Vec3) }] };
}
function track(tracker: ReturnType<typeof createMediaPipeHands>, input: PhoneHands) {
  tracker.ingest(tracker.resolve(input, input.hands[0]?.side ?? 'Left'), input.time);
  return tracker.sample(input.time, view);
}
const local = (snapshot: { target: Vec3 }) => new Vector3(...snapshot.target).sub(new Vector3(...view.position));

/** A physically fixed hand observed from a translated/rotated capture camera. */
function worldPacket(seq: number, wrist: Vector3, cameraPosition = new Vector3(), cameraQuaternion = new Quaternion(), side: HandSide = 'Left') {
  const inverseCamera = cameraQuaternion.clone().invert();
  const cameraWrist = wrist.clone().sub(cameraPosition).applyQuaternion(inverseCamera);
  const input = packet(seq, cameraWrist, side, 0, inverseCamera);
  input.cameraPosition = cameraPosition.toArray(); input.cameraQuaternion = cameraQuaternion.toArray();
  input.hands[0].depth = -cameraWrist.z;
  return input;
}

it('anchors both wrist filters and palm orientation before smoothing through camera pitch and translation', () => {
  const camera0 = new Vector3(20, -10, 30), cameraRotation0 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .7);
  const startingView = { ...view, position: [3, 1.7, 4] as Vec3, quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -.4).toArray() };
  const scale = 1.3, worldWrist = physical.clone().applyQuaternion(cameraRotation0).add(camera0);
  const expected = physical.clone().applyQuaternion(new Quaternion(...startingView.quaternion)).multiplyScalar(scale).add(new Vector3(...startingView.position));
  for (const mode of handFilterModes) {
    const tracker = createMediaPipeHands(); tracker.setFilter(mode);
    expect(tracker.setReference({ cameraPosition: camera0.toArray(), cameraQuaternion: cameraRotation0.toArray() }, startingView, scale, [3, 0, 4])).toBe(true);
    let palm: Quaternion | undefined;
    for (let frame = 1; frame <= 90; frame++) {
      const amount = Math.max(0, (frame - 30) / 60);
      const cameraPosition = camera0.clone().add(new Vector3(.06 * amount, -.04 * amount, .02 * amount).applyQuaternion(cameraRotation0));
      const cameraRotation = cameraRotation0.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.25 * amount));
      const input = worldPacket(frame, worldWrist, cameraPosition, cameraRotation);
      tracker.ingest(tracker.resolve(input, 'Left'), input.time);
      const hand = tracker.sample(input.time, { ...startingView, quaternion: [0, 0, 0, 1] })[0];
      expect(hand.depthSource).toBe('sensor');
      expect(new Vector3(...hand.target).distanceTo(expected)).toBeLessThan(1e-6);
      const currentPalm = new Quaternion(...hand.articulation!.palmQuaternion!);
      palm ??= currentPalm;
      expect(currentPalm.angleTo(palm)).toBeLessThan(1e-6);
    }
  }
});

it('uses the capture camera pitch to lower or raise a same-pixel hand independently of virtual head sensitivity', () => {
  for (const mode of handFilterModes) for (const pitch of [-.5, .5]) {
    const tracker = createMediaPipeHands(); tracker.setFilter(mode);
    tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, 1, [0, 0, 0]);
    let hand;
    for (let frame = 1; frame <= 90; frame++) {
      const input = packet(frame), rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch * Math.min(1, (frame - 1) / 30));
      input.cameraPosition = [0, 0, 0]; input.cameraQuaternion = rotation.toArray(); input.hands[0].depth = .5;
      tracker.ingest(tracker.resolve(input, 'Left'), input.time);
      hand = tracker.sample(input.time, view)[0];
    }
    const expected = physical.clone().applyQuaternion(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch));
    expect(local(hand!).distanceTo(expected)).toBeLessThan(.002);
    expect(Math.sign(local(hand!).y - physical.y)).toBe(Math.sign(pitch));
  }
});

it('does not reproject delayed captures or missing hands through the latest head/camera pose', () => {
  const tracker = createMediaPipeHands();
  tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, 1, [0, 0, 0]);
  const captureRotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.4), input = packet();
  input.cameraPosition = [0, 0, 0]; input.cameraQuaternion = captureRotation.toArray(); input.hands[0].depth = .5;
  tracker.ingest(tracker.resolve(input, 'Left'), 1, { captureAge: .15 });
  const latestView = { ...view, position: [0, 2.1, 0] as Vec3, quaternion: new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), .8).toArray() };
  const before = tracker.sample(1, latestView)[0];
  expect(local(before).distanceTo(physical.clone().applyQuaternion(captureRotation))).toBeLessThan(1e-6);
  tracker.ingest({ ...input, seq: 2, time: 2 / 30, hands: [] }, 1.03);
  const missing = tracker.sample(1.03, { ...latestView, position: [0, 3, 0] })[0];
  expect(missing.phase).toBe('returning'); expect(missing.target).toEqual(before.target);
  expect(missing.articulation).toEqual(before.articulation);
});

it('preserves SLAM calibration through filter changes, hand switching and estimator resets, with explicit clearing', () => {
  const tracker = createMediaPipeHands(), origin = { cameraPosition: [20, -10, 30] as Vec3, cameraQuaternion: [0, 1, 0, 0] as [number, number, number, number] };
  tracker.setReference(origin, view, 1, [0, 0, 0]);
  const input = packet(); input.hands[0].depth = .5;
  tracker.ingest(tracker.resolve(input, 'Left'), input.time);
  const before = tracker.sample(input.time, view)[0];
  tracker.setFilter('one-euro'); expect(tracker.sample(input.time, view)[0].target).toEqual(before.target);
  tracker.reset();
  const right = packet(1, physical, 'Right'); right.hands[0].depth = .5;
  tracker.ingest(tracker.resolve(right, 'Right'), right.time);
  const rotatedView = { ...view, quaternion: new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), .5).toArray() };
  expect(tracker.sample(right.time, rotatedView)[1].target).toEqual(before.target);
  tracker.clearReference(); tracker.ingest(tracker.resolve(right, 'Right'), right.time);
  expect(local(tracker.sample(right.time, rotatedView)[1]).distanceTo(physical.clone().applyQuaternion(new Quaternion(...rotatedView.quaternion)))).toBeLessThan(1e-6);
});

it('adds gaze-steered virtual walking displacement without scaling reach or canceling vertical SLAM movement', () => {
  const tracker = createMediaPipeHands();
  tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, 1, [0, 0, 0]);
  const cameraPosition = new Vector3(.1, -.2, .05), input = worldPacket(1, physical.clone().add(cameraPosition), cameraPosition);
  tracker.ingest(tracker.resolve(input, 'Left'), input.time);
  const hand = tracker.sample(input.time, view, { cameraPosition: cameraPosition.toArray(), bodyPosition: [.3, 0, -.4] })[0];
  expect(local(hand).distanceTo(physical.clone().add(new Vector3(.3, -.2, -.4)))).toBeLessThan(1e-6);
});

it('retains camera-relative range when world-anchored palm geometry collapses', () => {
  const tracker = createMediaPipeHands();
  tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, 1, [0, 0, 0]);
  const cameraPosition = new Vector3(2, -.1, 1), worldWrist = physical.clone().add(cameraPosition);
  let before;
  for (let frame = 1; frame <= 30; frame++) {
    const input = worldPacket(frame, worldWrist, cameraPosition); delete input.hands[0].depth; delete input.hands[0].depthQuality;
    tracker.ingest(tracker.resolve(input, 'Left'), input.time); before = tracker.sample(input.time, view)[0];
  }
  for (let frame = 31; frame <= 45; frame++) {
    const input = worldPacket(frame, worldWrist, cameraPosition); delete input.hands[0].depth; delete input.hands[0].depthQuality;
    for (const index of [5, 9, 13, 17]) input.hands[0].landmarks[index] = [...input.hands[0].landmarks[0]];
    tracker.ingest(tracker.resolve(input, 'Left'), input.time);
    expect(tracker.sample(input.time, view)[0].target).toEqual(before!.target);
  }
});

it('keeps physical filtering response and movement limits identical on differently scaled humanoids', () => {
  for (const mode of handFilterModes) {
    const trackers = [1, 2].map(scale => {
      const tracker = createMediaPipeHands(); tracker.setFilter(mode);
      tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, scale, [0, 0, 0]);
      return tracker;
    });
    for (let frame = 1; frame <= 90; frame++) {
      const reached = physical.clone().add(new Vector3(.15, -.1, -.15).multiplyScalar(Math.min(1, Math.max(0, (frame - 30) / 30))));
      const input = worldPacket(frame, reached);
      const positions = trackers.map(tracker => {
        tracker.ingest(tracker.resolve(input, 'Left'), input.time);
        return local(tracker.sample(input.time, view)[0]);
      });
      expect(positions[1].multiplyScalar(.5).distanceTo(positions[0])).toBeLessThan(1e-9);
    }
  }
});

it('rejects malformed SLAM calibration/captures without corrupting the current anchored track', () => {
  const tracker = createMediaPipeHands(), camera = { cameraPosition: [0, 0, 0] as Vec3, cameraQuaternion: [0, 0, 0, 1] as [number, number, number, number] };
  tracker.setReference(camera, view, 1, [0, 0, 0]);
  const input = worldPacket(1, physical); tracker.ingest(tracker.resolve(input, 'Left'), input.time);
  const before = tracker.sample(input.time, view)[0];
  expect(tracker.setReference({ ...camera, cameraQuaternion: [0, 0, 0, 0] }, view, 1, [0, 0, 0])).toBe(false);
  expect(tracker.setReference(camera, view, 0, [0, 0, 0])).toBe(false);
  expect(tracker.ingest({ ...worldPacket(2, physical), cameraPosition: [0, NaN, 0] }, 2 / 30)).toBe(false);
  expect(tracker.sample(input.time, view)[0]).toEqual(before);
});

it('isolates the chosen arm, preserves capture depth, and rejects implausible range and elbow or AR world cues', () => {
  const tracker = createMediaPipeHands(), selected = tracker.resolve(packet(), 'Left');
  expect(selected.hands).toHaveLength(1); expect(selected.hands[0].depth).toBe(1.8);
  expect(selected.hands[0].depthQuality).toEqual({ support: 20, spread: .01 }); expect(selected.hands[0].forearm).toBeUndefined();
  expect(tracker.ingest(selected, 1)).toBe(true);
  const [left, right] = tracker.sample(1, view);
  expect(local(left).distanceTo(physical)).toBeLessThan(.001);
  expect(left.weight).toBeGreaterThan(0); expect(left.weight).toBeLessThan(.1); expect(right.weight).toBe(0);
  expect(left.fusion).toBeUndefined(); expect(left.uncertainty).toBeUndefined(); expect(left.forearm).toBeUndefined();
  expect(tracker.resolve(packet(2, physical, 'Right'), 'Left').hands).toEqual([]);
  tracker.ingest(tracker.resolve(packet(2, physical, 'Right'), 'Left'), 1.03);
  const missing = tracker.sample(1.03, view);
  expect(missing[0].phase).toBe('returning'); expect(missing[1].confidence).toBe(0);
  expect(missing[0].target).toEqual(left.target);
});

it('uses reliable LiDAR camera-plane depth for off-axis reach with either wrist filter', () => {
  const observedWrist = new Vector3(-.2, -.15, -.5), depth = .7;
  const expected = observedWrist.clone().multiplyScalar(depth / -observedWrist.z);
  for (const filter of handFilterModes) {
    const tracker = createMediaPipeHands(); tracker.setFilter(filter);
    const input = packet(1, observedWrist); input.hands[0].depth = depth;
    const hand = track(tracker, input)[0];
    expect(hand.depthSource).toBe('sensor');
    expect(local(hand).distanceTo(expected)).toBeLessThan(.001);
    expect(local(hand).length()).toBeGreaterThan(depth);
    expect(local(hand).distanceTo(observedWrist)).toBeGreaterThan(.2);
  }
});

it('falls back to palm geometry when depth is absent, unsupported, noisy or inconsistent with the hand', () => {
  for (const kind of ['absent', 'quality-absent', 'unsupported', 'noisy', 'background'] as const) {
    const input = packet();
    input.hands[0].depth = .7;
    if (kind === 'absent') { delete input.hands[0].depth; delete input.hands[0].depthQuality; }
    else if (kind === 'quality-absent') delete input.hands[0].depthQuality;
    else if (kind === 'unsupported') input.hands[0].depthQuality!.support = 3;
    else if (kind === 'noisy') input.hands[0].depthQuality!.spread = .08;
    else input.hands[0].depth = 1.1;
    const tracker = createMediaPipeHands(), hand = track(tracker, input)[0];
    expect(hand.depthSource).toBe('assumed');
    expect(local(hand).distanceTo(physical)).toBeLessThan(.001);
  }
});

it('rejects an isolated depth spike and accepts a persistent changed distance without a reach jump', () => {
  const tracker = createMediaPipeHands(); tracker.setFilter('one-euro'); let previous;
  const depthPacket = (seq: number, depth: number) => {
    const input = packet(seq); input.hands[0].depth = depth; return input;
  };
  for (let frame = 1; frame <= 45; frame++) previous = track(tracker, depthPacket(frame, .4))[0];
  const spike = track(tracker, depthPacket(46, .75))[0];
  expect(spike.depthSource).toBe('assumed');
  expect(local(spike).distanceTo(local(previous!))).toBeLessThan(.001);
  const recovered = track(tracker, depthPacket(47, .4))[0];
  expect(recovered.depthSource).toBe('sensor');
  expect(local(recovered).distanceTo(local(previous!))).toBeLessThan(.001);
  expect(track(tracker, depthPacket(48, .75))[0].depthSource).toBe('assumed');
  const confirmed = track(tracker, depthPacket(49, .75))[0];
  expect(confirmed.depthSource).toBe('sensor');
  expect(local(confirmed).distanceTo(local(recovered))).toBeLessThanOrEqual(.8 / 30 + 1e-9);
  for (let frame = 50; frame <= 109; frame++) previous = track(tracker, depthPacket(frame, .75))[0];
  expect(local(previous!).distanceTo(physical.clone().multiplyScalar(.75 / -physical.z))).toBeLessThan(.01);
});

it('suppresses stationary camera landmark jitter while retaining the physical wrist location', () => {
  const tracker = createMediaPipeHands(); let rawSquared = 0, filteredSquared = 0;
  for (let frame = 1; frame <= 150; frame++) {
    const measured = physical.clone().add(new Vector3(.012 * Math.sin(frame * 2.4), .009 * Math.cos(frame * 1.9), .01 * Math.sin(frame * 2.1)));
    const hand = track(tracker, packet(frame, measured))[0];
    if (frame > 30) { rawSquared += measured.distanceToSquared(physical); filteredSquared += local(hand).distanceToSquared(physical); }
  }
  expect(Math.sqrt(filteredSquared / 120)).toBeLessThan(Math.sqrt(rawSquared / 120) * .35);
});

it('follows a deliberate reach in depth rather than retaining an assumed fixed 45 cm', () => {
  const tracker = createMediaPipeHands(); let hand;
  for (let frame = 1; frame <= 75; frame++) {
    const reach = Math.max(0, Math.min(1, (frame - 15) / 45));
    hand = track(tracker, packet(frame, new Vector3(-.08 + reach * .12, -.02 + reach * .08, -.35 - reach * .4)))[0];
    if (frame > 25) expect(local(hand).distanceTo(new Vector3(-.08 + reach * .12, -.02 + reach * .08, -.35 - reach * .4))).toBeLessThan(.06);
  }
  expect(local(hand!).distanceTo(new Vector3(.04, .06, -.75))).toBeLessThan(.015);
  expect(hand!.depthSource).toBe('assumed');
});

it('freezes the target through camera loss, lowers gradually and raises gradually with bounded reacquisition', () => {
  const tracker = createMediaPipeHands(); let before;
  for (let frame = 1; frame <= 45; frame++) before = track(tracker, packet(frame))[0];
  tracker.ingest({ ...packet(46), hands: [] }, 46 / 30);
  const firstLost = tracker.sample(46 / 30, view)[0];
  expect(firstLost.weight).toBeGreaterThan(.9); expect(firstLost.weight).toBeLessThan(before!.weight);
  expect(firstLost.phase).toBe('returning');
  const lost = tracker.sample(2, view)[0], resting = tracker.sample(5, view)[0];
  expect(lost.weight).toBeGreaterThan(0); expect(lost.weight).toBeLessThan(.4);
  expect(resting.weight).toBe(0); expect(resting.phase).toBe('resting');
  expect(resting.confidence).toBeCloseTo(.95); expect(resting.target).toEqual(before!.target);
  const returned = track(tracker, packet(151, new Vector3(.2, .1, -.7)))[0];
  expect(returned.weight).toBeGreaterThan(0); expect(returned.weight).toBeLessThan(.15);
  expect(local(returned).distanceTo(local(resting))).toBeLessThanOrEqual(.8 / 30 + 1e-9);
  let previous = returned;
  for (let frame = 152; frame <= 181; frame++) {
    const next = track(tracker, packet(frame, new Vector3(.2, .1, -.7)))[0];
    expect(local(next).distanceTo(local(previous))).toBeLessThanOrEqual(.8 / 30 + 1e-9);
    expect(next.weight).toBeGreaterThanOrEqual(previous.weight); previous = next;
  }
  expect(previous.weight).toBeGreaterThan(.9);
  expect(local(previous).distanceTo(new Vector3(.2, .1, -.7))).toBeLessThan(.01);
});

it('smooths finger closure and palm orientation without changing reach when making a fist', () => {
  const tracker = createMediaPipeHands(); let open;
  for (let frame = 1; frame <= 30; frame++) open = track(tracker, packet(frame))[0];
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), .6);
  const moving = track(tracker, packet(31, physical, 'Left', .8, rotation))[0];
  expect(moving.articulation!.curls.index[1]).toBeGreaterThan(.05);
  expect(moving.articulation!.curls.index[1]).toBeLessThan(.4);
  const beforePalm = new Quaternion(...open!.articulation!.palmQuaternion!), movingPalm = new Quaternion(...moving.articulation!.palmQuaternion!);
  expect(beforePalm.angleTo(movingPalm)).toBeGreaterThan(.02); expect(beforePalm.angleTo(movingPalm)).toBeLessThan(.3);
  let closed = moving;
  for (let frame = 32; frame <= 50; frame++) closed = track(tracker, packet(frame, physical, 'Left', .8, rotation))[0];
  expect(closed.articulation!.curls.index[1]).toBeCloseTo(.8, 2);
  expect(local(closed).distanceTo(physical)).toBeLessThan(.005);
  const invalid = packet(51); invalid.hands[0].worldLandmarks![7] = [...invalid.hands[0].worldLandmarks![6]];
  expect(track(tracker, invalid)[0].articulation).toBeUndefined();
});

it('rejects stale captures, weak or conflicting handedness, and rests when the feed expires', () => {
  const tracker = createMediaPipeHands();
  for (let frame = 1; frame <= 30; frame++) track(tracker, packet(frame));
  const before = tracker.sample(1, view)[0];
  expect(tracker.ingest(packet(29, new Vector3(.2, .1, -.7)), 1.02)).toBe(false);
  expect(tracker.ingest(packet(31), 1.03, { captureAge: .31 })).toBe(false);
  const weak = packet(31); weak.hands[0].confidence = .2;
  tracker.ingest(weak, 31 / 30);
  expect(tracker.sample(31 / 30, view)[0].phase).toBe('returning');
  const conflict = packet(32); conflict.hands[0].handedness = { side: 'Right', confidence: .99 };
  tracker.ingest(conflict, 32 / 30);
  expect(tracker.sample(32 / 30, view)[0].target).toEqual(before.target);
  expect(tracker.sample(4, view)[0].weight).toBe(0);
  tracker.reset(); expect(tracker.ingest(tracker.resolve(packet(1, physical, 'Right'), 'Right'), 5)).toBe(true);
  const reset = tracker.sample(5, view);
  expect(reset[0].confidence).toBe(0); expect(reset[1].phase).toBe('visible'); expect(reset[1].weight).toBeLessThan(.1);
});

it('keeps a stationary off-axis wrist at the same range while the palm turns in perspective', () => {
  for (const degrees of [0, 30, 50, 65, 80]) {
    const input = packet(1, physical, 'Left', 0, new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), degrees * Math.PI / 180));
    const hand = input.hands[0], width = new Vector3(...hand.worldLandmarks![5]).distanceTo(new Vector3(...hand.worldLandmarks![17]));
    expect(width / palmSpan(hand.landmarks, input.intrinsics, hand.worldLandmarks)!).toBeCloseTo(physical.length(), 5);
  }
});

it('does not turn relative 3D scale noise or a noisy edge-on palm angle into reach', () => {
  for (const mode of ['scale', 'angle'] as const) {
    const tracker = createMediaPipeHands(), values: number[] = [];
    for (let frame = 1; frame <= 240; frame++) {
      const yaw = mode === 'angle' ? 65 * Math.PI / 180 : 0;
      const input = packet(frame, physical, 'Left', 0, new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw));
      const error = Math.sin(frame / 30 * 2 * Math.PI);
      input.hands[0].worldLandmarks = input.hands[0].worldLandmarks!.map(point => {
        const value = new Vector3(...point);
        if (mode === 'scale') value.multiplyScalar(1 + .1 * error);
        else value.applyAxisAngle(new Vector3(0, 1, 0), 2 * Math.PI / 180 * error);
        return value.toArray();
      });
      const hand = track(tracker, input)[0];
      if (frame > 60) values.push(local(hand).length());
    }
    expect(Math.max(...values) - Math.min(...values)).toBeLessThan(.006);
    expect(values.at(-1)).toBeCloseTo(physical.length(), 2);
  }
});

it('holds the last range instead of correcting from collapsed or inconsistent palm geometry', () => {
  const tracker = createMediaPipeHands(); let before;
  for (let frame = 1; frame <= 45; frame++) before = track(tracker, packet(frame))[0];
  for (let frame = 46; frame <= 65; frame++) {
    const input = packet(frame);
    if (frame < 56) for (const index of [5, 9, 13, 17]) input.hands[0].landmarks[index] = [...input.hands[0].landmarks[0]];
    else input.hands[0].worldLandmarks![9] = [.3, -.3, .3];
    expect(palmSpan(input.hands[0].landmarks, input.intrinsics, input.hands[0].worldLandmarks)).toBeUndefined();
    const hand = track(tracker, input)[0];
    expect(local(hand).distanceTo(local(before!))).toBeLessThan(.001);
    expect(hand.confidence).toBeLessThan(.6);
    expect(hand.phase).toBe('visible');
  }
});

it('uses geometry quality rather than handedness certainty for selected-hand tracking', () => {
  const tracker = createMediaPipeHands();
  for (let frame = 1; frame <= 150; frame++) {
    const input = packet(frame); input.hands[0].confidence = frame % 2 ? .69 : .71;
    const hand = track(tracker, input)[0];
    expect(hand.phase).toBe('visible');
    if (frame > 90) { expect(hand.weight).toBeGreaterThan(.99); expect(hand.confidence).toBeGreaterThan(.9); }
  }
  const conflict = packet(151); conflict.hands[0].handedness = { side: 'Right', confidence: .99 };
  tracker.ingest(conflict, conflict.time);
  expect(tracker.sample(conflict.time, view)[0].phase).toBe('returning');
});

it('keeps a continuous 15 Hz feed visible despite admitted camera processing latency', () => {
  for (const captureAge of [.15, .2]) {
    const tracker = createMediaPipeHands(); let last;
    for (let tick = 4; tick <= 360; tick++) {
      const now = tick / 60;
      if (tick % 4 === 0) {
        const input = packet(tick / 4); input.time = now - captureAge;
        tracker.ingest(tracker.resolve(input, 'Left'), now, { captureAge });
      }
      last = tracker.sample(now, view)[0];
      expect(last.phase).toBe('visible');
      expect(last.captureAge).toBeGreaterThanOrEqual(captureAge - 1e-9);
      if (tick > 180) expect(last.weight).toBeGreaterThan(.99);
    }
    const expired = tracker.sample(6.2, view)[0];
    expect(expired.phase).toBe('returning'); expect(expired.weight).toBeLessThan(last!.weight);
    expect(expired.target).toEqual(last!.target);
    expect(tracker.ingest(packet(91), 6.2, { captureAge: .31 })).toBe(false);
  }
});

it('steadies Euro wrist jitter and still follows a deliberate reach', () => {
  const tracker = createMediaPipeHands(); tracker.setFilter('one-euro');
  let rawSquared = 0, filteredSquared = 0, last;
  for (let frame = 1; frame <= 150; frame++) {
    const measured = physical.clone().add(new Vector3(.012 * Math.sin(frame * 2.4), .009 * Math.cos(frame * 1.9), .01 * Math.sin(frame * 2.1)));
    last = track(tracker, packet(frame, measured))[0];
    if (frame > 30) { rawSquared += measured.distanceToSquared(physical); filteredSquared += local(last).distanceToSquared(physical); }
  }
  expect(Math.sqrt(filteredSquared / rawSquared)).toBeLessThan(.35);
  for (let frame = 151; frame <= 225; frame++) {
    const reach = Math.min(1, (frame - 150) / 45), target = physical.clone().add(new Vector3(.12, .08, -.2).multiplyScalar(reach));
    last = track(tracker, packet(frame, target))[0];
    expect(local(last).distanceTo(target)).toBeLessThan(.055);
  }
  expect(local(last!).distanceTo(physical.clone().add(new Vector3(.12, .08, -.2)))).toBeLessThan(.01);
});

it('switches filters live without changing displayed pose, visibility, learned scale or observation freshness', () => {
  const tracker = createMediaPipeHands();
  for (let frame = 1; frame <= 60; frame++) track(tracker, packet(frame, physical, 'Left', .8));
  for (const [index, mode] of [...handFilterModes, 'kalman', 'one-euro'].entries()) {
    const now = 2 + index * .001, before = tracker.sample(now, view)[0];
    tracker.setFilter(mode as typeof handFilterModes[number]);
    const after = tracker.sample(now, view)[0];
    expect(after.target).toEqual(before.target); expect(after.articulation).toEqual(before.articulation);
    expect(after.phase).toBe(before.phase); expect(after.weight).toBe(before.weight); expect(after.captureAge).toBe(before.captureAge);
    expect(after.side).toBe('Left'); expect(tracker.sample(now, view)[1].weight).toBe(0);
  }
  const input = packet(61, physical, 'Left', .8);
  input.hands[0].worldLandmarks = input.hands[0].worldLandmarks!.map(point => new Vector3(...point).multiplyScalar(1.15).toArray());
  const afterSizeNoise = track(tracker, input)[0];
  expect(local(afterSizeNoise).distanceTo(physical)).toBeLessThan(.001);
  const expired = tracker.sample(2.4, view)[0];
  tracker.setFilter('kalman');
  const switchedExpired = tracker.sample(2.4, view)[0];
  expect(switchedExpired.phase).toBe('returning'); expect(switchedExpired.captureAge).toBe(expired.captureAge);
  expect(switchedExpired.target).toEqual(expired.target); expect(switchedExpired.weight).toBe(expired.weight);
});

it('preserves Euro mode through reset and side changes while clearing prior-hand filter history', () => {
  const tracker = createMediaPipeHands(); tracker.setFilter('one-euro');
  for (let frame = 1; frame <= 45; frame++) track(tracker, packet(frame, physical, 'Left', .8));
  tracker.reset();
  const fresh = createMediaPipeHands(); fresh.setFilter('one-euro');
  for (let frame = 1; frame <= 5; frame++) {
    const input = packet(frame, new Vector3(.15, -.1, -.6), 'Right', frame > 1 ? .8 : 0);
    expect(track(tracker, input)).toEqual(track(fresh, input));
  }
  const moved = new Vector3(-.2, .1, -.4), input = packet(6, moved, 'Left');
  const switched = track(tracker, input);
  expect(switched[1].weight).toBe(0); expect(switched[0].weight).toBeLessThan(.1);
  expect(local(switched[0]).distanceTo(moved)).toBeLessThan(.001);
  expect(switched[0].articulation!.curls.index[1]).toBeCloseTo(0);
});

it('retains Euro thumb direction in the palm frame and never presents malformed fingers as a fresh fist', () => {
  const tracker = createMediaPipeHands(); tracker.setFilter('one-euro');
  let before;
  for (let frame = 1; frame <= 30; frame++) before = track(tracker, packet(frame))[0];
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .8);
  let rotated;
  for (let frame = 31; frame <= 60; frame++) rotated = track(tracker, packet(frame, physical, 'Left', 0, rotation))[0];
  expect(new Quaternion(...rotated!.articulation!.palmQuaternion!).angleTo(new Quaternion(...before!.articulation!.palmQuaternion!))).toBeGreaterThan(.7);
  expect(new Vector3(...rotated!.articulation!.thumbDirection!).distanceTo(new Vector3(...before!.articulation!.thumbDirection!))).toBeLessThan(1e-6);
  expect(local(rotated!).distanceTo(physical)).toBeLessThan(.001);
  for (let frame = 61; frame <= 90; frame++) track(tracker, packet(frame, physical, 'Left', .8));
  const invalid = packet(91); invalid.hands[0].worldLandmarks![7] = [...invalid.hands[0].worldLandmarks![6]];
  const malformed = track(tracker, invalid)[0];
  expect(malformed.phase).toBe('visible'); expect(malformed.articulation).toBeUndefined();
  tracker.setFilter('kalman'); expect(tracker.sample(invalid.time, view)[0].articulation).toBeUndefined();
  tracker.setFilter('one-euro'); expect(tracker.sample(invalid.time, view)[0].articulation).toBeUndefined();
});

it('keeps Euro loss and reacquisition bounded and rejects stale or nonmonotonic captures', () => {
  const tracker = createMediaPipeHands(); tracker.setFilter('one-euro'); let before;
  for (let frame = 1; frame <= 45; frame++) before = track(tracker, packet(frame))[0];
  tracker.ingest({ ...packet(46), hands: [] }, 46 / 30);
  const lost = tracker.sample(46 / 30, view)[0];
  expect(lost.phase).toBe('returning'); expect(lost.weight).toBeLessThan(before!.weight); expect(lost.target).toEqual(before!.target);
  const rest = tracker.sample(5, view)[0]; expect(rest.phase).toBe('resting');
  const returned = track(tracker, packet(151, new Vector3(.2, .1, -.7)))[0];
  expect(returned.weight).toBeLessThan(.15); expect(local(returned).distanceTo(local(rest))).toBeLessThanOrEqual(.8 / 30 + 1e-9);
  const beforeRejected = tracker.sample(151 / 30, view)[0];
  expect(tracker.ingest(packet(151, physical), 5.04)).toBe(false);
  expect(tracker.ingest({ ...packet(152), time: NaN }, 5.04)).toBe(false);
  expect(tracker.ingest(packet(152), 5.04, { captureAge: .31 })).toBe(false);
  expect(tracker.sample(151 / 30, view)[0]).toEqual(beforeRejected);
});

it('amplifies the filtered wrist reach at either rig scale without changing sensed depth or articulation', () => {
  for (const mode of handFilterModes) for (const scale of [1, 2]) {
    const trackers = [1, 1.5].map(gain => {
      const tracker = createMediaPipeHands(); tracker.setFilter(mode); expect(tracker.setReachScale(gain)).toBe(true);
      tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, scale, [0, 0, 0]);
      return tracker;
    });
    for (let frame = 1; frame <= 90; frame++) {
      const wrist = physical.clone().add(new Vector3(.1, -.08, -.15).multiplyScalar(Math.max(0, Math.min(1, (frame - 30) / 30))));
      const input = worldPacket(frame, wrist), hands = trackers.map(tracker => {
        tracker.ingest(tracker.resolve(input, 'Left'), input.time);
        return tracker.sample(input.time, view)[0];
      });
      expect(local(hands[1]).distanceTo(local(hands[0]).multiplyScalar(1.5))).toBeLessThan(1e-9);
      expect(hands[1].depthSource).toBe('sensor'); expect(hands[1].captureAge).toBe(hands[0].captureAge);
      expect(hands[1].articulation).toEqual(hands[0].articulation);
    }
  }
});

it('keeps an amplified world wrist anchored through camera pitch and translation instead of following the virtual head', () => {
  for (const mode of handFilterModes) {
    const tracker = createMediaPipeHands(); tracker.setFilter(mode); tracker.setReachScale(1.5);
    tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, 1, [0, 0, 0]);
    for (let frame = 1; frame <= 90; frame++) {
      const amount = Math.max(0, (frame - 30) / 60), camera = new Vector3(.06, -.04, .02).multiplyScalar(amount);
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.25 * amount);
      const input = worldPacket(frame, physical, camera, rotation);
      tracker.ingest(tracker.resolve(input, 'Left'), input.time);
      const hand = tracker.sample(input.time, { ...view, position: [3, 2.1, -4], quaternion: [0, 1, 0, 0] })[0];
      expect(local(hand).distanceTo(physical.clone().multiplyScalar(1.5))).toBeLessThan(1e-6);
    }
  }
});

it('adds virtual walking once while amplifying camera-relative reach, including a scaled humanoid', () => {
  for (const mode of handFilterModes) for (const scale of [1, 2]) {
    const tracker = createMediaPipeHands(); tracker.setFilter(mode); tracker.setReachScale(1.5);
    tracker.setReference({ cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, view, scale, [0, 0, 0]);
    const camera = new Vector3(.1, -.2, .05), input = worldPacket(1, physical.clone().add(camera), camera);
    tracker.ingest(tracker.resolve(input, 'Left'), input.time);
    const hand = tracker.sample(input.time, view, { cameraPosition: camera.toArray(), bodyPosition: [.3, 0, -.4] })[0];
    const expected = physical.clone().add(new Vector3(0, camera.y, 0)).multiplyScalar(scale * 1.5).add(new Vector3(.3, 0, -.4));
    expect(local(hand).distanceTo(expected)).toBeLessThan(1e-6);
  }
});

it('smoothly changes live reach amplification without resetting grip, observation age or physical filter state', () => {
  for (const mode of handFilterModes) {
    const tracker = createMediaPipeHands(); tracker.setFilter(mode); let before;
    for (let frame = 1; frame <= 60; frame++) before = track(tracker, packet(frame, physical, 'Left', .8))[0];
    expect(tracker.setReachScale(1.5)).toBe(true);
    expect(tracker.sample(2, view)[0]).toEqual(before);
    const changed = tracker.sample(2.02, view)[0], expectedGain = 1 + .5 * (1 - Math.exp(-.02 / .12));
    expect(local(changed).distanceTo(physical.clone().multiplyScalar(expectedGain))).toBeLessThan(1e-6);
    expect(changed.articulation!.curls.index[1]).toBeCloseTo(.8, 3);
    expect(changed.captureAge).toBeCloseTo(.02); expect(changed.phase).toBe('visible');
    expect(changed.weight).toBeGreaterThanOrEqual(before!.weight);
    for (const invalid of [NaN, Infinity, .99, 2.01]) {
      expect(tracker.setReachScale(invalid)).toBe(false);
      expect(tracker.sample(2.02, view)[0]).toEqual(changed);
    }
    const malformed = packet(61); malformed.hands[0].worldLandmarks![7] = [...malformed.hands[0].worldLandmarks![6]];
    tracker.ingest(tracker.resolve(malformed, 'Left'), malformed.time);
    expect(tracker.sample(malformed.time, view)[0].articulation).toBeUndefined();
    tracker.setReachScale(1.8);
    expect(tracker.sample(malformed.time, view)[0].articulation).toBeUndefined();
  }
});

it('retains the selected reach amplification through reference, reset, side and filter changes', () => {
  const tracker = createMediaPipeHands(); tracker.setReachScale(1.5);
  expect(local(track(tracker, packet())[0]).distanceTo(physical.clone().multiplyScalar(1.5))).toBeLessThan(1e-6);
  tracker.setFilter('one-euro'); tracker.reset();
  const right = packet(1, physical, 'Right'); right.hands[0].depth = .5;
  expect(local(track(tracker, right)[1]).distanceTo(physical.clone().multiplyScalar(1.5))).toBeLessThan(1e-6);
  tracker.setReference({ cameraPosition: right.cameraPosition, cameraQuaternion: right.cameraQuaternion }, view, 2, [0, 0, 0]);
  expect(local(track(tracker, right)[1]).distanceTo(physical.clone().multiplyScalar(3))).toBeLessThan(1e-6);
  tracker.clearReference();
  expect(local(track(tracker, right)[1]).distanceTo(physical.clone().multiplyScalar(1.5))).toBeLessThan(1e-6);
});
