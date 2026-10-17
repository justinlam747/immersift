import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createHandPredictor, measuredHandDistance, type PhoneHands } from '../src/core/phoneHands';
import { fuseHandSignals } from '../src/core/handSignalFusion';
import { createWristEstimator } from '../src/core/handEstimator';
import type { HandSilhouette, PhoneSensorFrame, SensorAnalysis } from '../src/core/phoneSensors';
import type { Vec3 } from '../src/core/project';

function packet(seq = 1, time = 0, wrist = new Vector3(0, 0, -.6), camera = new Vector3(), rotation = new Quaternion()): PhoneHands {
  const inverse = rotation.clone().invert(), local = wrist.clone().sub(camera).applyQuaternion(inverse);
  const offsets = Array.from({ length: 21 }, () => new Vector3());
  [[.025, .025], [.035, .08], [0, .085], [-.025, .075], [-.04, .065]].forEach(([x, y], finger) => {
    const root = 1 + finger * 4, direction = new Vector3(x, y, 0).normalize(); offsets[root].set(x, y, 0);
    for (let joint = 0; joint < 3; joint++) offsets[root + joint + 1].copy(offsets[root + joint]).addScaledVector(direction, .025 - joint * .004);
  });
  const landmarks = offsets.map(offset => {
    const point = wrist.clone().add(offset).sub(camera).applyQuaternion(inverse);
    return [.5 + point.x / -point.z, .5 - point.y / -point.z, 0] as Vec3;
  });
  return { type: 'hands', version: 1, seq, time, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: camera.toArray() as Vec3, cameraQuaternion: rotation.toArray(),
    hands: [{ side: 'Left', confidence: .95, landmarks, depth: -local.z, depthQuality: { support: 20, spread: .005 },
      worldLandmarks: offsets.map(offset => { const point = offset.clone().applyQuaternion(inverse); return [point.x, -point.y, -point.z] as Vec3; }) }] };
}
function mask(inside: (x: number, y: number) => boolean, side: HandSilhouette['side'] = 'Left', size = 32): HandSilhouette {
  const runs = [0]; let last = false;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const value = inside(x, y); if (value !== last) { runs.push(0); last = value; } runs[runs.length - 1]++;
  }
  return { side, width: size, height: size, runs, score: .98 };
}
function frame(hands = packet(), distance: number | ((x: number, y: number) => number) = .6, confidence = 2): PhoneSensorFrame {
  const values = new Uint8Array(32 * 32 * 4), view = new DataView(values.buffer);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) view.setFloat32((y * 32 + x) * 4, typeof distance === 'number' ? distance : distance(x, y), true);
  return { type: 'sensor-frame', version: 1, seq: hands.seq, time: hands.time, hands,
    rgb: { width: 640, height: 480, jpeg: '/9j/2Q==' },
    depth: { width: 32, height: 32, metres: Buffer.from(values).toString('base64'), confidence: Buffer.from(new Uint8Array(1024).fill(confidence)).toString('base64') } };
}
const analysis = (input: PhoneSensorFrame, silhouette: HandSilhouette): SensorAnalysis => ({ seq: input.seq, time: input.time,
  masks: [silhouette], inferenceMs: 14, model: 'sam2.1-tiny' });
const silhouette = (x: number, y: number) => y < 15 ? y >= 6 && x >= 10 && x <= 22 : x >= 15 && x <= 17 && y <= 20;

describe('four-stage RGB, mapped depth, and silhouette fusion', () => {
  it('uses mask-supported high-confidence map samples and replaces the correlated native wrist patch', () => {
    const hands = packet();
    const input = frame(hands, (x, y) => silhouette(x, y) ? .6 : 1.7);
    const fused = fuseHandSignals(input, analysis(input, mask(silhouette)));
    expect(fused.packet.hands[0].depth).toBeCloseTo(.6);
    expect(fused.signals[0].depth).toMatchObject({ source: 'mapped' });
    expect(fused.signals[0].stages.map(stage => stage.name)).toEqual(['prediction', 'rgb', 'depth', 'silhouette']);
    expect(fused.signals[0].stages[3].status).toBe('validated');
    expect(fused.packet.hands[0].depthQuality!.support).toBeGreaterThanOrEqual(4);
    expect(hands.hands[0].depth).toBe(.6);
  });
  it('does not validate fingers or wrist from a mismatched or empty segmentation result', () => {
    const input = frame(), wrong = { ...analysis(input, mask(() => true)), seq: input.seq + 1 };
    const mismatched = fuseHandSignals(input, wrong);
    expect(mismatched.signals[0].stages[3].status).toBe('rejected');
    expect(mismatched.signals[0].landmarkSupport).toBeUndefined();
    const empty = fuseHandSignals(input, analysis(input, mask(() => false)));
    expect(empty.signals[0].stages[3].status).toBe('unavailable');
    expect(empty.signals[0].wristSupport).toBeUndefined();
    const sceneMask = fuseHandSignals(input, analysis(input, mask(() => true)));
    expect(sceneMask.signals[0].stages[3].status).toBe('unavailable');
    expect(sceneMask.signals[0].wristSupport).toBeUndefined();
  });
  it('rejects unconfident masked depth instead of reviving the native background observation', () => {
    const input = frame(packet(), 1.7, 0); delete input.hands.hands[0].depthQuality;
    const fused = fuseHandSignals(input, analysis(input, mask(silhouette)));
    expect(fused.packet.hands[0].depth).toBeUndefined();
    expect(fused.packet.hands[0].depthQuality).toBeUndefined();
    expect(fused.signals[0].depth.source).toBe('none');
  });
  it('does not pull a strong native foreground observation onto stable wall depth inside the hand mask', () => {
    const predictor = createHandPredictor();
    for (let index = 0; index < 300; index++) {
      const metadata = packet(index + 1, index / 30), input = frame(metadata, 1.7);
      predictor.ingest(metadata, index / 30);
      expect(predictor.enrich(input, analysis(input, mask(silhouette)), index / 30 + .02)).toBe(true);
      const tracked = predictor.sample(index / 30 + .03)[0];
      expect(tracked.target[2]).toBeCloseTo(-.6, 2);
      expect(tracked.fusion!.depth.source).toBe('native');
      expect(tracked.fusion!.mapRejected).toBe(true);
    }
    const withoutNative = frame(packet(), 1.7); delete withoutNative.hands.hands[0].depth; delete withoutNative.hands.hands[0].depthQuality;
    const rejected = fuseHandSignals(withoutNative, analysis(withoutNative, mask(silhouette)));
    expect(rejected.packet.hands[0].depth).toBeUndefined();
    expect(rejected.signals[0].depth.source).toBe('none');
  });
  it('retains the foreground native cluster when an unmasked depth patch mostly sees the wall', () => {
    const input = frame(packet(), (x, y) => x >= 15 && x <= 17 && y >= 15 && y <= 17 ? .6 : 1.7);
    const fused = fuseHandSignals(input);
    expect(fused.packet.hands[0].depth).toBeCloseTo(.6);
    expect(fused.signals[0].depth.source).toBe('mapped');
    const missingForeground = frame(packet(), 1.7);
    expect(fuseHandSignals(missingForeground).signals[0].depth.source).toBe('native');
    expect(fuseHandSignals(missingForeground).packet.hands[0].depth).toBe(.6);
  });
  it('rejects sensor images from another capture and preserves the metadata observation', () => {
    const input = frame(); input.seq++;
    const fused = fuseHandSignals(input);
    expect(fused.signals[0].stages.every(stage => stage.status === 'rejected')).toBe(true);
    expect(fused.packet.hands[0]).toEqual(input.hands.hands[0]);
  });
  it('uses camera pose and converts axial map depth to radial distance as the camera tilts', () => {
    const predictor = createHandPredictor(), physical = new Vector3(-.08, 1.4, -.7), camera = new Vector3(0, 1.6, 0);
    for (let index = 0; index < 30; index++) {
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.22 + index / 29 * .35);
      const metadata = packet(index + 1, index / 30, physical, camera, rotation), axial = metadata.hands[0].depth!;
      delete metadata.hands[0].depth; delete metadata.hands[0].depthQuality;
      const input = frame(metadata, axial), fused = fuseHandSignals(input);
      expect(measuredHandDistance(fused.packet, 'Left')).toBeCloseTo(physical.distanceTo(camera), 5);
      predictor.ingest(fused.packet, index / 30, { fusion: fused.signals });
      expect(new Vector3(...predictor.sample(index / 30 + .01)[0].target).distanceTo(physical)).toBeLessThan(.02);
    }
  });
  it('does not learn or apply an unsupported finger chain while retaining supported palm and wrist', () => {
    const input = frame(); input.hands.hands[0].landmarks[8] = [.9, .9, 0];
    const fused = fuseHandSignals(input, analysis(input, mask(silhouette))), predictor = createHandPredictor();
    predictor.ingest(fused.packet, 0, { fusion: fused.signals });
    const tracked = predictor.sample(.01)[0];
    expect(fused.signals[0].fingerSupport!.index).toBe(0);
    expect(tracked.quality!.fingers.index).toBe(0);
    expect(tracked.articulation!.trackedFingers).not.toContain('index');
    expect(tracked.quality!.wrist).toBeGreaterThan(.5);
  });
});

describe('bounded fixed-lag estimator replacement', () => {
  it('replaces historical correlated depth and replays later movement exactly once', () => {
    const replayed = createWristEstimator(), reference = createWristEstimator(), camera = new Vector3(), ray = new Vector3(0, 0, -1);
    for (let index = 0; index < 8; index++) {
      const distance = .6 + index * .004;
      reference.observe(camera, ray, [{ source: 'sensor', distance, deviation: .012 }], index / 30, .95);
      replayed.observe(camera, ray, [{ source: 'sensor', distance: index === 4 ? .7 : distance, deviation: .012 }], index / 30, .95);
    }
    expect(replayed.replace(4 / 30, { ranges: [{ source: 'sensor', distance: .616, deviation: .012 }], quality: .95 })).toBe(true);
    expect(replayed.position().distanceTo(reference.position())).toBeLessThan(1e-10);
    const uncertainty = replayed.uncertainty();
    replayed.replace(4 / 30, { ranges: [{ source: 'sensor', distance: .616, deviation: .012 }], quality: .95 });
    expect(replayed.uncertainty()).toBeCloseTo(uncertainty, 12);
    expect(replayed.position().distanceTo(reference.position())).toBeLessThan(1e-10);
  });
  it('refuses evidence beyond the bounded history', () => {
    const estimator = createWristEstimator(), camera = new Vector3(), ray = new Vector3(0, 0, -1);
    for (let index = 0; index < 30; index++) estimator.observe(camera, ray, [], index / 30, .95);
    const before = estimator.position(), uncertainty = estimator.uncertainty();
    expect(estimator.replace(0, { ranges: [{ source: 'sensor', distance: 1.5, deviation: .01 }] })).toBe(false);
    expect(estimator.position().distanceTo(before)).toBe(0); expect(estimator.uncertainty()).toBe(uncertainty);
  });
  it('preserves saved hand identity and visibility age when an older SAM capture arrives', () => {
    const predictor = createHandPredictor(), first = packet(), captured = frame(first);
    predictor.ingest(first, 0); predictor.sample(.02);
    const next = packet(2, .08, new Vector3(.02, 0, -.6));
    next.hands[0].side = 'Right'; next.hands[0].handedness = { side: 'Right', confidence: .98 };
    predictor.ingest(next, .08); predictor.sample(.09);
    expect(predictor.enrich(captured, analysis(captured, mask(silhouette)), .1)).toBe(true);
    const tracked = predictor.sample(.11)[0];
    expect(tracked.side).toBe('Left'); expect(tracked.fusion!.side).toBe('Left');
    expect(tracked.fusion!.seq).toBe(1); expect(tracked.fusion!.captureAge).toBeCloseTo(.11);
    expect(tracked.captureAge).toBeCloseTo(.03); expect(tracked.phase).toBe('visible');
    expect(predictor.enrich(captured, analysis(captured, mask(silhouette)), .12)).toBe(false);
    expect(predictor.enrich(captured, undefined, .12)).toBe(false);
    expect(predictor.enrich(captured, { ...analysis(captured, mask(silhouette)), seq: 99 }, .12)).toBe(false);
    predictor.ingest(packet(3, .12, new Vector3(.025, 0, -.6)), .12);
    expect(predictor.sample(.13)[0].fusion!.seq).toBe(1);
    expect(predictor.sample(.13)[0].fusion!.captureAge).toBeCloseTo(.13);
    predictor.ingest(packet(4, .27, new Vector3(.025, 0, -.6)), .27);
    expect(predictor.sample(.28)[0].fusion!.seq).toBe(4);
  });
  it('does not resurrect an absent hand or add an unknown historical capture', () => {
    const predictor = createHandPredictor(), first = packet(), captured = frame(first);
    predictor.ingest(first, 0); predictor.sample(.02);
    predictor.ingest({ ...packet(2, .1), hands: [] }, .1);
    expect(predictor.enrich(captured, analysis(captured, mask(silhouette)), .12)).toBe(true);
    expect(predictor.sample(.12)[0].phase).toBe('holding');
    const unknown = frame(packet(3, .11));
    expect(predictor.enrich(unknown, undefined, .13)).toBe(false);
  });
  it('enriches only the selected reassigned identity when the sensor frame contains both hands', () => {
    const predictor = createHandPredictor();
    const left = packet(1, 0, new Vector3(-.12, 0, -.6)), right = packet(1, 0, new Vector3(.12, 0, -.8)).hands[0];
    right.side = 'Right'; left.hands.push(right); predictor.ingest(left, 0); predictor.sample(.02);
    const raw = packet(2, .05, new Vector3(.11, 0, -.8)), other = packet(2, .05, new Vector3(-.11, 0, -.6)).hands[0];
    other.side = 'Right'; raw.hands.push(other);
    const resolved = predictor.resolve(raw); expect(resolved.hands[1].side).toBe('Left');
    predictor.ingest({ ...resolved, hands: resolved.hands.filter(hand => hand.side === 'Left') }, .05, { resolved: true });
    const input = frame(raw, x => x < 16 ? .6 : .8);
    expect(predictor.enrich(input, undefined, .07)).toBe(true);
    const tracked = predictor.sample(.08);
    expect(tracked[0].target[2]).toBeCloseTo(-.6, 2);
    expect(tracked[0].fusion!.side).toBe('Left');
    expect(tracked[1].phase).toBe('holding');
    expect(tracked[1].fusion!.seq).toBe(1);
  });
  it('undoes finger learning at a delayed masked capture and replays newer independent valid geometry', () => {
    const predictor = createHandPredictor(), first = packet();
    const points = first.hands[0].worldLandmarks!, base = new Vector3(...points[5]);
    for (const index of [6, 7, 8]) points[index] = new Vector3(...points[index]).sub(base).multiplyScalar(.5).add(base).toArray() as Vec3;
    first.hands[0].landmarks[8] = [.9, .9, 0];
    const input = frame(first), masked = analysis(input, mask(silhouette));
    predictor.ingest(first, 0); predictor.sample(.01);
    predictor.ingest(packet(2, .05), .05); predictor.sample(.06);
    // The shortened chain learned before segmentation makes the next real chain appear stretched.
    expect(predictor.sample(.07)[0].quality!.fingers.index).toBe(0);
    expect(predictor.enrich(input, masked, .08)).toBe(true);
    const corrected = predictor.sample(.09)[0];
    expect(corrected.quality!.fingers.index).toBeGreaterThan(.5);
    expect(corrected.articulation!.trackedFingers).toContain('index');
    expect(corrected.fusion!.seq).toBe(1);
    // A newer observation is replayed with its own evidence, rather than using the old mask to reject its tip.
    expect(corrected.quality!.wrist).toBeGreaterThan(.8);
  });
  it('reports a temporal depth rejection instead of claiming that a wall range was applied', () => {
    const predictor = createHandPredictor();
    for (let index = 0; index < 20; index++) predictor.ingest(packet(index + 1, index / 30), index / 30);
    const outlier = packet(21, 20 / 30); outlier.hands[0].depth = 1.7;
    predictor.ingest(outlier, 20 / 30);
    const snapshot = predictor.sample(20 / 30 + .01)[0];
    expect(snapshot.fusion!.stages[2].status).toBe('rejected');
    expect(snapshot.target[2]).toBeCloseTo(-.6, 2);
  });
  it('marks an unsupported first wrist as an uncertain prior and removes measurement trust', () => {
    const predictor = createHandPredictor(), first = packet(), input = frame(first);
    predictor.ingest(first, 0);
    const palmOnly = mask((x, y) => y >= 6 && y <= 12 && x >= 10 && x <= 22);
    expect(predictor.enrich(input, analysis(input, palmOnly), .03)).toBe(true);
    const snapshot = predictor.sample(.04)[0];
    expect(snapshot.fusion!.stages[1].status).toBe('rejected');
    expect(snapshot.fusion!.stages[0].detail).toContain('prior');
    expect(snapshot.fusion!.stages[2].status).toBe('unavailable');
    expect(snapshot.depthSource).toBe('assumed');
    expect(snapshot.confidence).toBe(0);
    expect(snapshot.phase).toBe('holding'); expect(snapshot.weight).toBe(0);
    expect(snapshot.uncertainty).toBeGreaterThan(.2);
  });
});
