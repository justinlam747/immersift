import { expect, it } from 'vitest';
import { createHandCalibration, estimatedHandDistance } from '../src/core/handCalibration';
import { createHandPredictor, type PhoneHands } from '../src/core/phoneHands';
import { Quaternion, Vector3 } from 'three';

function packet(time: number, span = .16, side: 'Left' | 'Right' = 'Left'): PhoneHands {
  const landmarks: [number, number, number][] = Array.from({ length: 21 }, () => [.4, .5, 0]);
  landmarks[5] = [.4 + span / 2, .5, 0]; landmarks[17] = [.4 - span / 2, .5, 0];
  for (const tip of [8, 12, 16, 20]) { landmarks[tip - 2] = [.4, .45, 0]; landmarks[tip] = [.4, .3, 0]; }
  return { type: 'hands', version: 1, seq: Math.round(time * 100) + 1, time, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: [{ side, confidence: .95, landmarks }] };
}
function hold(calibration: ReturnType<typeof createHandCalibration>, start: number, span: number) {
  for (let index = 0; index < 12; index++) calibration.observe(packet(start + index / 10, span));
}
it('captures stable rest and full reach and saves a bounded per-hand estimate', () => {
  const c = createHandCalibration(); expect(c.start('Left', .3, .65)).toBe(true);
  hold(c, 0, .16); expect(c.get().step).toBe('reach');
  hold(c, 2, .08); expect(c.get().step).toBe('test');
  expect(c.get().profiles.Left).toBeUndefined();
  expect(c.distance(packet(4, .16), 'Left')).toBeCloseTo(.3);
  expect(c.distance(packet(4.4, .08), 'Left')).toBeCloseTo(.65);
  expect(c.save()).toBe(true); expect(c.get().step).toBe('idle');
  const profile = c.get().profiles.Left!;
  expect(estimatedHandDistance(packet(5, .1066666667), 'Left', profile)).toBeCloseTo(.475);
  expect(c.distance(packet(6, .4), 'Left')).toBeCloseTo(.3);
  expect(c.distance(packet(7, .01), 'Left')).toBeCloseTo(.65);
  expect(c.distance(packet(8, .08, 'Right'), 'Right')).toBe(.45);
  c.start('Left', .3, .65); c.cancel(); expect(c.get().profiles.Left).toEqual(profile);
  c.reset(); expect(c.get().profiles).toEqual({});
});
it('rejects bad distances, missing/wrong/uncertain hands and moving-camera calibration windows', () => {
  const c = createHandCalibration();
  expect(c.start('Left', .6, .7)).toBe(true);
  for (const distances of [[.1, .65], [.3, .35], [.3, 2], [NaN, .65]]) expect(c.start('Left', ...distances as [number, number])).toBe(false);
  c.start('Left', .3, .65);
  hold(c, 0, .16); expect(c.get().step).toBe('reach');
  hold(c, 2, .16); expect(c.get().step).toBe('reach'); // No actual change in apparent distance.
  c.cancel(); c.start('Left', .3, .65);
  for (let i = 0; i < 30; i++) {
    const p = packet(i / 10); p.cameraPosition[0] = i * .05; c.observe(p);
  }
  expect(c.get().step).toBe('rest');
  c.observe(packet(4, .16, 'Right')); expect(c.get().progress).toBe(0);
  const uncertain = packet(5); uncertain.hands[0].confidence = .7; c.observe(uncertain); expect(c.get().progress).toBe(0);
  c.observe({ ...packet(6), hands: [] }); expect(c.get().progress).toBe(0);
  c.observe(packet(5)); expect(c.get().progress).toBe(0); // Out-of-order frames cannot complete a hold.
  const closed = packet(7); for (const tip of [8, 12, 16, 20]) closed.hands[0].landmarks[tip] = [.4, .49, 0];
  c.observe(closed); expect(c.get().progress).toBe(0);
  const cropped = packet(8); cropped.hands[0].landmarks[8][1] = -.05;
  c.observe(cropped); expect(c.get().progress).toBe(0);
});
it('feeds reach into prediction and keeps the estimate across edge exits and uncertain observations', () => {
  const c = createHandCalibration(); c.start('Left', .3, .65); hold(c, 0, .16); hold(c, 2, .08); c.save();
  const predictor = createHandPredictor(c.distance), p = packet(4, .08);
  predictor.ingest(p, 0); const target = predictor.sample(.1)[0].target;
  expect(Math.hypot(...target)).toBeCloseTo(.65);
  p.hands[0].confidence = .7; p.hands[0].landmarks[0][1] = .01;
  expect(c.distance(p, 'Left')).toBeCloseTo(.65);
  p.hands[0].landmarks[17] = [...p.hands[0].landmarks[5]];
  expect(c.distance(p, 'Left')).toBeCloseTo(.65);
});

it('corrects palm foreshortening and holds depth when the palm is nearly edge-on', () => {
  const c = createHandCalibration(); c.start('Left', .3, .65); hold(c, 0, .16); hold(c, 2, .08); c.save();
  expect(c.distance(packet(4, .16), 'Left')).toBeCloseTo(.3);
  const turned = packet(4.067, .08);
  turned.hands[0].landmarks[5][2] = -.069282; turned.hands[0].landmarks[17][2] = .069282;
  expect(c.distance(turned, 'Left')).toBeCloseTo(.3, 4);
  const edge = packet(4.134, .02);
  edge.hands[0].landmarks[5][2] = -.08; edge.hands[0].landmarks[17][2] = .08;
  expect(c.distance(edge, 'Left')).toBeCloseTo(.3, 4);
  // Native hand-relative world geometry gives the same correction independently of image z noise.
  const world = packet(4.2, .08), rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 3);
  world.hands[0].worldLandmarks = Array.from({ length: 21 }, () => [0, 0, 0]);
  world.hands[0].worldLandmarks![5] = new Vector3(.04, 0, 0).applyQuaternion(rotation).toArray();
  world.hands[0].worldLandmarks![17] = new Vector3(-.04, 0, 0).applyQuaternion(rotation).toArray();
  expect(c.distance(world, 'Left')).toBeCloseTo(.3, 4);
});
it('bounds a one-frame depth jump, converges on deliberate reach, and ignores duplicate/out-of-order depth frames', () => {
  const c = createHandCalibration(); c.start('Left', .3, .65); hold(c, 0, .16); hold(c, 2, .08); c.save();
  c.distance(packet(4, .16), 'Left');
  const changed = c.distance(packet(4 + 1 / 15, .08), 'Left');
  expect(changed).toBeGreaterThan(.3); expect(changed).toBeLessThanOrEqual(.401);
  expect(c.distance(packet(4 + 1 / 15, .16), 'Left')).toBe(changed);
  expect(c.distance(packet(4, .16), 'Left')).toBe(changed);
  for (let frame = 2; frame <= 12; frame++) c.distance(packet(4 + frame / 15, .08), 'Left');
  expect(c.distance(packet(5, .08), 'Left')).toBeCloseTo(.65, 3);
});
it('prefers measured depth per hand, smooths sensor changes and retains reach through missing samples', () => {
  const c = createHandCalibration(); c.start('Left', .3, .65); hold(c, 0, .16); hold(c, 2, .08); c.save();
  const p = packet(4, .16); p.hands[0].depth = .8;
  const radial = .8 * Math.hypot(1, .1);
  expect(estimatedHandDistance(p, 'Left', c.get().profiles.Left)).toBeCloseTo(radial);
  expect(c.distance(p, 'Left')).toBeCloseTo(radial);
  expect(c.distance(packet(4, .08, 'Right'), 'Right')).toBe(.45);
  const predictor = createHandPredictor(c.distance); predictor.ingest(p, 0);
  expect(predictor.sample(.1)[0].target[2]).toBeCloseTo(-.8);
  const changed = packet(4 + 1 / 15, .16); changed.hands[0].depth = .3;
  expect(c.distance(changed, 'Left')).toBeGreaterThan(radial - .101);
  expect(c.distance(p, 'Left')).toBe(c.distance(changed, 'Left'));
  const right = packet(5, .16, 'Right'); right.hands[0].depth = .6;
  const previous = c.distance(right, 'Right');
  expect(c.distance(packet(5.067, .16, 'Right'), 'Right')).toBe(previous);
  c.cancel(); expect(c.distance(packet(6, .16, 'Right'), 'Right')).toBe(.45);
  expect(c.distance(packet(6, .16), 'Left')).toBeCloseTo(.3);
});
