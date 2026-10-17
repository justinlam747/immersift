import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createWristEstimator, type HandDepthMeasurement } from '../src/core/handEstimator';
import { createHandPredictor, phoneHandsSchema, type HandSide, type PhoneHands } from '../src/core/phoneHands';
import type { Vec3 } from '../src/core/project';

const intrinsics: PhoneHands['intrinsics'] = [.85, 1.1, .5, .5];
const origin = new Vector3();
const sensor = (distance: number): HandDepthMeasurement[] => [{ distance, deviation: .012, source: 'sensor' }];
const point = (snapshot: { target: Vec3 }) => new Vector3(...snapshot.target);

function observe(estimator: ReturnType<typeof createWristEstimator>, world: Vector3, time: number, camera = origin, ranges?: HandDepthMeasurement[]) {
  const relative = world.clone().sub(camera);
  estimator.observe(camera, relative.clone().normalize(), ranges ?? sensor(relative.length()), time, .95);
}

function handOffsets(): Vector3[] {
  const offsets = Array.from({ length: 21 }, () => new Vector3());
  const roots = [[.04, .025], [.035, .08], [0, .085], [-.025, .075], [-.045, .065]];
  roots.forEach(([x, y], finger) => {
    const root = 1 + finger * 4, direction = new Vector3(x, y, 0).normalize();
    offsets[root].set(x, y, 0);
    for (let joint = 0; joint < 3; joint++) offsets[root + joint + 1].copy(offsets[root + joint]).addScaledVector(direction, .025 - joint * .004);
  });
  return offsets;
}

function packet(seq: number, time: number, wrists: Partial<Record<HandSide, Vector3>>, camera = origin, rotation = new Quaternion()): PhoneHands {
  const inverse = rotation.clone().invert();
  const hands = (['Left', 'Right'] as const).flatMap(side => {
    const wrist = wrists[side];
    if (!wrist) return [];
    const offsets = handOffsets();
    if (side === 'Right') offsets.forEach(offset => { offset.x *= -1; });
    const local = wrist.clone().sub(camera).applyQuaternion(inverse);
    const landmarks = offsets.map(offset => {
      const p = wrist.clone().add(offset).sub(camera).applyQuaternion(inverse);
      return [.5 + p.x / -p.z * intrinsics[0], .5 - p.y / -p.z * intrinsics[1], 0] as Vec3;
    });
    const worldLandmarks = offsets.map(offset => {
      const p = offset.clone().applyQuaternion(inverse);
      return [p.x, -p.y, -p.z] as Vec3;
    });
    return [{ side, confidence: .98, landmarks, worldLandmarks, depth: -local.z, depthQuality: { support: 25, spread: .004 } }];
  });
  return { type: 'hands', version: 1, seq, time, status: 'tracking', intrinsics,
    cameraPosition: camera.toArray() as Vec3, cameraQuaternion: rotation.toArray(), hands };
}

describe('POV wrist estimation against known physical positions', () => {
  it('reduces stationary measurement jitter without shifting the physical wrist', () => {
    const estimator = createWristEstimator(), physical = new Vector3(-.08, .06, -.7);
    let rawSquared = 0, filteredSquared = 0, count = 0;
    for (let frame = 0; frame < 120; frame++) {
      const measured = physical.clone().add(new Vector3(.008 * Math.sin(frame * 2.4), .006 * Math.cos(frame * 1.9), .009 * Math.sin(frame * 2.1)));
      observe(estimator, measured, frame / 30);
      if (frame >= 20) {
        rawSquared += measured.distanceToSquared(physical);
        filteredSquared += estimator.position().distanceToSquared(physical);
        count++;
      }
    }
    expect(Math.sqrt(filteredSquared / count)).toBeLessThan(Math.sqrt(rawSquared / count) * .7);
    expect(estimator.position().distanceTo(physical)).toBeLessThan(.01);
  });

  it('follows a deliberate measured reach instead of retaining the initial distance', () => {
    const estimator = createWristEstimator();
    for (let frame = 0; frame <= 60; frame++) {
      const physical = new Vector3(-.1 + frame / 60 * .25, .04 + frame / 60 * .12, -.45 - frame / 60 * .4);
      observe(estimator, physical, frame / 30);
      if (frame > 10) expect(estimator.position().distanceTo(physical)).toBeLessThan(.035);
    }
    expect(estimator.position().distanceTo(new Vector3(.15, .16, -.85))).toBeLessThan(.015);
  });

  it('keeps a stationary hand in the room while the camera translates, pitches, and yaws', () => {
    const predictor = createHandPredictor(), physical = new Vector3(-.08, .02, -.75);
    for (let frame = 0; frame < 45; frame++) {
      const camera = new Vector3(.06 * Math.sin(frame / 12), .04 * Math.sin(frame / 9), .025 * Math.cos(frame / 10));
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, .4, 0).normalize(), .22 * Math.sin(frame / 11));
      const time = frame / 30;
      expect(predictor.ingest(packet(frame + 1, time, { Left: physical }, camera, rotation), time)).toBe(true);
      const snapshot = predictor.sample(time + .02)[0];
      expect(point(snapshot).distanceTo(physical)).toBeLessThan(.015);
    }
  });

  it('tracks physical vertical movement when a visible hand follows the camera tilt', () => {
    const predictor = createHandPredictor(), camera = new Vector3(0, 1.6, 0);
    for (let frame = 0; frame <= 45; frame++) {
      const physical = new Vector3(-.08, 1.2 + frame / 45 * .6, -.65);
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.3 + frame / 45 * .6);
      const time = frame / 30;
      predictor.ingest(packet(frame + 1, time, { Left: physical }, camera, rotation), time);
      const snapshot = predictor.sample(time + .02)[0];
      expect(point(snapshot).distanceTo(physical)).toBeLessThan(.035);
    }
    expect(predictor.sample(1.52)[0].target[1]).toBeGreaterThan(1.77);
  });

  it('ignores a single background-depth outlier, retains depth through dropout, and reacquires measured reach', () => {
    const estimator = createWristEstimator(), physical = new Vector3(0, 0, -.65);
    for (let frame = 0; frame < 30; frame++) observe(estimator, physical, frame / 30);
    estimator.observe(origin, new Vector3(0, 0, -1), sensor(1.6), 1, .95);
    expect(estimator.position().distanceTo(physical)).toBeLessThan(.015);
    for (let frame = 31; frame < 45; frame++) observe(estimator, physical, frame / 30, origin, []);
    expect(estimator.position().distanceTo(physical)).toBeLessThan(.02);
    expect(estimator.depth().age).toBeGreaterThan(.4);
    const reached = new Vector3(0, 0, -.9);
    for (let frame = 45; frame < 65; frame++) observe(estimator, reached, frame / 30);
    expect(estimator.position().distanceTo(reached)).toBeLessThan(.025);
    expect(estimator.depth()).toMatchObject({ source: 'sensor', age: 0 });
  });

  it('keeps an assumed reach away from the camera and exposes uncertainty during occlusion', () => {
    const estimator = createWristEstimator();
    for (let frame = 0; frame < 900; frame++) {
      const angle = .3 * Math.sin(frame / 12), ray = new Vector3(Math.sin(angle), .08, -Math.cos(angle)).normalize();
      estimator.observe(origin, ray, [{ distance: .45, deviation: .2, source: 'assumed' }], frame / 30, .95);
      expect(estimator.position().length()).toBeGreaterThan(.3);
      // Bearing changes provide no evidence that the hand moved farther away.
      expect(Math.abs(estimator.position().length() - .45)).toBeLessThan(.01);
    }
    expect(estimator.depth().source).toBe('assumed');
    expect(estimator.uncertainty(.8)).toBeGreaterThan(estimator.uncertainty(0));
    expect(estimator.predict(10, true).distanceTo(estimator.position())).toBeLessThan(.28);
    const measured = createWristEstimator();
    for (let frame = 0; frame < 30; frame++) observe(measured, new Vector3(0, 0, -.65), frame / 30);
    expect(measured.uncertainty(.8)).toBeGreaterThan(measured.uncertainty(0) + .03);
    expect(estimator.uncertainty()).toBeGreaterThan(measured.uncertainty() + .15);
  });

  it('does not rewind capture-time state for duplicate or out-of-order observations', () => {
    const estimator = createWristEstimator();
    for (let frame = 0; frame < 20; frame++) observe(estimator, new Vector3(frame * .003, 0, -.7), frame / 30);
    const before = estimator.position(), velocity = estimator.velocity(), uncertainty = estimator.uncertainty();
    observe(estimator, new Vector3(-1, 1, -1.5), 19 / 30);
    observe(estimator, new Vector3(-1, 1, -1.5), .1);
    expect(estimator.position().distanceTo(before)).toBe(0);
    expect(estimator.velocity().distanceTo(velocity)).toBe(0);
    expect(estimator.uncertainty()).toBe(uncertainty);
  });
  it('retains measured range through a long sensor dropout with changing wrist bearings', () => {
    const estimator = createWristEstimator();
    for (let frame = 0; frame < 600; frame++) {
      const angle = .3 * Math.sin(frame / 12), ray = new Vector3(Math.sin(angle), .08, -Math.cos(angle)).normalize();
      estimator.observe(origin, ray, frame < 30 ? sensor(.65) : [], frame / 30, .95);
      expect(Math.abs(estimator.position().length() - .65)).toBeLessThan(.02);
    }
    expect(estimator.depth().source).toBe('sensor');
    expect(estimator.depth().age).toBeGreaterThan(18);
  });
});

describe('POV hand engine identity and presentation timing', () => {
  it('compensates a known processing delay and bounds prediction when capture data stops', () => {
    const delayed = createHandPredictor(), uncompensated = createHandPredictor(), speed = .4, delay = .07;
    let correctedError = 0, delayedError = 0;
    for (let frame = 0; frame < 45; frame++) {
      const time = frame / 30, physical = new Vector3(-.24 + speed * time, 0, -.75);
      const input = packet(frame + 1, time, { Left: physical });
      delayed.ingest(input, time + delay, { captureAge: delay });
      uncompensated.ingest(input, time + delay);
      const displayTime = time + delay + .01, actual = new Vector3(-.24 + speed * (time + delay + .01), 0, -.75);
      const corrected = delayed.sample(displayTime)[0], stale = uncompensated.sample(displayTime)[0];
      if (frame > 15) {
        correctedError += point(corrected).distanceTo(actual);
        delayedError += point(stale).distanceTo(actual);
      }
    }
    expect(correctedError).toBeLessThan(delayedError * .65);
    const last = delayed.sample(1.55)[0], expired = delayed.sample(3)[0];
    expect(point(expired).distanceTo(point(last))).toBeLessThan(.12);
    expect(expired).toMatchObject({ phase: 'resting', weight: 0 });
  });

  it('rejects stale capture data without advancing sequence or replacing the useful observation', () => {
    const predictor = createHandPredictor(), physical = new Vector3(-.1, 0, -.7);
    expect(predictor.ingest(packet(1, 0, { Left: physical }), 1)).toBe(true);
    predictor.sample(1.05);
    expect(predictor.ingest(packet(2, .04, { Left: new Vector3(.3, .2, -1) }), 1.4, { captureAge: .4 })).toBe(false);
    expect(point(predictor.sample(1.41)[0]).distanceTo(physical)).toBeLessThan(.01);
    expect(predictor.ingest(packet(2, .04, { Left: physical }), 1.42, { captureAge: .05 })).toBe(true);
    expect(predictor.sample(1.43)[0].captureAge).toBeCloseTo(.06);
    expect(predictor.ingest(packet(3, .05, { Left: physical }), 1.44, { captureAge: Infinity })).toBe(false);
  });

  it('keeps both physical identities through crossed trajectories and incorrect handedness hints', () => {
    const predictor = createHandPredictor();
    let left = new Vector3(), right = new Vector3();
    for (let frame = 0; frame <= 32; frame++) {
      left = new Vector3(-.16 + frame * .01, .022, -.75);
      right = new Vector3(.16 - frame * .01, -.022, -.75);
      const time = frame / 30, input = packet(frame + 1, time, { Left: left, Right: right });
      if (frame >= 8) input.hands.forEach(hand => {
        hand.handedness = { side: hand.side === 'Left' ? 'Right' : 'Left', confidence: .98 };
        hand.side = hand.handedness.side;
      });
      if (frame % 2) input.hands.reverse();
      expect(predictor.ingest(input, time)).toBe(true);
      const snapshots = predictor.sample(time + .02);
      expect(point(snapshots[0]).distanceTo(left)).toBeLessThan(.035);
      expect(point(snapshots[1]).distanceTo(right)).toBeLessThan(.035);
    }
    const [leftTracked, rightTracked] = predictor.sample(32 / 30 + .02);
    expect(leftTracked.target[0]).toBeGreaterThan(.12);
    expect(rightTracked.target[0]).toBeLessThan(-.12);
  });

  it('continues a geometrically valid wrist despite low handedness certainty and separately rejects collapsed fingers', () => {
    const predictor = createHandPredictor(), physical = new Vector3(-.08, 0, -.7), input = packet(1, 0, { Left: physical });
    input.hands[0].confidence = .1;
    input.hands[0].handedness = { side: 'Left', confidence: .1 };
    predictor.ingest(input, 0);
    const tracked = predictor.sample(.05)[0];
    expect(point(tracked).distanceTo(physical)).toBeLessThan(.01);
    expect(tracked.quality!.wrist).toBeGreaterThan(.8);
    const malformed = packet(2, 1 / 30, { Left: physical });
    malformed.hands[0].worldLandmarks![7] = [...malformed.hands[0].worldLandmarks![6]];
    predictor.ingest(malformed, 1 / 30);
    const partlyTracked = predictor.sample(.06)[0];
    expect(partlyTracked.quality!.wrist).toBeGreaterThan(.8);
    expect(partlyTracked.quality!.fingers.index).toBe(0);
    expect(partlyTracked.quality!.fingers.middle).toBeGreaterThan(.5);
  });
  it('uses reliable depth to preserve identities when wrists share a viewing ray', () => {
    const predictor = createHandPredictor(), left = new Vector3(-.05, .02, -.5), right = new Vector3(-.09, .036, -.9);
    for (let frame = 0; frame < 45; frame++) {
      const time = frame / 30, input = packet(frame + 1, time, { Left: left, Right: right });
      if (frame >= 10) input.hands.forEach(hand => {
        hand.side = hand.side === 'Left' ? 'Right' : 'Left';
        hand.handedness = { side: hand.side, confidence: .98 };
      });
      predictor.ingest(input, time);
      const snapshots = predictor.sample(time + .01);
      expect(point(snapshots[0]).distanceTo(left)).toBeLessThan(.04);
      expect(point(snapshots[1]).distanceTo(right)).toBeLessThan(.04);
    }
  });

  it('ignores delayed older frames without swapping identities or reactivating missing hands', () => {
    const predictor = createHandPredictor(), left = new Vector3(-.12, 0, -.7), right = new Vector3(.12, 0, -.7);
    predictor.ingest(packet(1, 0, { Left: left, Right: right }), 0); predictor.sample(.02);
    predictor.ingest(packet(3, .1, { Right: right }), .1);
    expect(predictor.ingest(packet(2, .05, { Left: right, Right: left }), .12)).toBe(false);
    expect(predictor.ingest(packet(4, .09, { Left: right, Right: left }), .13)).toBe(false);
    const snapshots = predictor.sample(.15);
    expect(snapshots[0].phase).toBe('holding');
    expect(snapshots[1].phase).toBe('visible');
    expect(point(snapshots[0]).distanceTo(left)).toBeLessThan(.01);
    expect(point(snapshots[1]).distanceTo(right)).toBeLessThan(.01);
  });
});

describe('optional native depth and forearm evidence', () => {
  it('accepts bounded optional evidence while keeping invalid native values out of the engine', () => {
    const input = packet(1, 0, { Left: new Vector3(-.1, 0, -.7) });
    input.hands[0].forearm = { elbow: [.3, .8], confidence: .9 };
    input.hands[0].handedness = { side: 'Right', confidence: .2 };
    expect(phoneHandsSchema.safeParse(input).success).toBe(true);
    const bare = structuredClone(input); delete bare.hands[0].forearm; delete bare.hands[0].handedness; delete bare.hands[0].depthQuality;
    expect(phoneHandsSchema.safeParse(bare).success).toBe(true);
    for (const forearm of [{ elbow: [-.01, .8], confidence: .9 }, { elbow: [.3, 1.01], confidence: .9 },
      { elbow: [.3, .8], confidence: 1.01 }, { elbow: [.3, .8], confidence: NaN }, { elbow: [.3, .8], confidence: .9, depth: .5 }]) {
      expect(phoneHandsSchema.safeParse({ ...input, hands: [{ ...input.hands[0], forearm }] }).success).toBe(false);
    }
    for (const depthQuality of [{ support: 0, spread: .01 }, { support: 1.5, spread: .01 }, { support: 5001, spread: .01 },
      { support: 25, spread: -.01 }, { support: 25, spread: Infinity }]) {
      expect(phoneHandsSchema.safeParse({ ...input, hands: [{ ...input.hands[0], depthQuality }] }).success).toBe(false);
    }
    const missingDepth = structuredClone(input); delete missingDepth.hands[0].depth;
    expect(phoneHandsSchema.safeParse(missingDepth).success).toBe(false);
  });

  it('uses reliable forearm direction only while visible and does not invent an elbow from weak evidence', () => {
    const predictor = createHandPredictor(), rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), .5);
    const input = packet(1, 0, { Left: new Vector3(-.1, 0, -.7) }, origin, rotation);
    input.hands[0].forearm = { elbow: [.3, .8], confidence: .9 };
    predictor.ingest(input, 0);
    const visible = predictor.sample(.05)[0];
    expect(visible.forearm!.confidence).toBeGreaterThan(.7);
    expect(visible.forearm!.confidence).toBeLessThanOrEqual(.9);
    expect(predictor.sample(.15)[0].forearm!.confidence).toBeLessThan(visible.forearm!.confidence);
    expect(new Vector3(...visible.forearm!.direction).length()).toBeCloseTo(1);
    expect(visible.forearm!.direction[1]).toBeLessThan(0);
    expect(predictor.sample(.5)[0].forearm).toBeUndefined();
    const weak = packet(2, .6, { Left: new Vector3(-.1, 0, -.7) });
    weak.hands[0].forearm = { elbow: [.3, .8], confidence: .4 };
    predictor.ingest(weak, .6);
    expect(predictor.sample(.65)[0].forearm).toBeUndefined();
  });
  it('retains and fades sparse observed elbow cues between ordinary hand frames', () => {
    const predictor = createHandPredictor(), physical = new Vector3(-.1, 0, -.7);
    const first = packet(1, 0, { Left: physical }); first.hands[0].forearm = { elbow: [.3, .8], confidence: .9 };
    predictor.ingest(first, 0);
    const initial = predictor.sample(.02)[0].forearm!;
    for (let frame = 1; frame <= 16; frame++) {
      predictor.ingest(packet(frame + 1, frame / 30, { Left: physical }), frame / 30);
      const hand = predictor.sample(frame / 30 + .01)[0];
      expect(hand.phase).toBe('visible');
      expect(hand.forearm!.direction).toEqual(initial.direction);
      expect(hand.forearm!.confidence).toBeLessThan(initial.confidence);
    }
    predictor.ingest(packet(20, .64, { Left: physical }), .64);
    expect(predictor.sample(.65)[0].forearm).toBeUndefined();
  });
});
