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
