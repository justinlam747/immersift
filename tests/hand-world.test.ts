import { expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { createHandCalibration } from '../src/core/handCalibration';
import { createHandWorldMapper } from '../src/core/handWorld';
import { createHandPredictor, type HandSnapshot, type PhoneHands } from '../src/core/phoneHands';
import type { Vec3 } from '../src/core/project';

const q: [number, number, number, number] = [0, 0, 0, 1];
const view = { time: 0, position: [0, 1.7, 0] as Vec3, quaternion: q };
const camera = { cameraPosition: [0, 0, 0] as Vec3, cameraQuaternion: q };
const target = (point: Vec3): HandSnapshot => ({ side: 'Left', phase: 'visible', weight: 1, target: point, screen: [.5, .5], velocity: [0, 0], landmarks: [], confidence: .95 });
function packet(seq: number, position: Vec3, point: Vec3, rotation = new Quaternion()): PhoneHands {
  const local = new Vector3(...point).sub(new Vector3(...position)).applyQuaternion(rotation.clone().invert());
  return { type: 'hands', version: 1, seq, time: seq / 15, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: position, cameraQuaternion: rotation.toArray(),
    hands: [{ side: 'Left', confidence: .95, landmarks: Array.from({ length: 21 }, () => [.5 + local.x / -local.z, .5 - local.y / -local.z, 0]) }] };
}
it('raises and lowers the virtual hand when camera and hand move together at the same image position', () => {
  const predictor = createHandPredictor(), map = createHandWorldMapper(camera, view, 1);
  let y = 0;
  for (let seq = 1; seq <= 30; seq++) {
    y = seq <= 15 ? (seq - 1) * .02 : (29 - seq) * .02;
    predictor.ingest(packet(seq, [0, y, 0], [0, y, -.45]), seq / 15);
    const hands = predictor.sample(seq / 15 + .03);
    const result = map(hands, { ...camera, cameraPosition: [0, y, 0] }, view)[0];
    if (seq === 15) expect(result.target[1]).toBeGreaterThan(1.92);
    if (seq === 30) expect(result.target[1]).toBeLessThan(1.74);
  }
});
it('preserves a stationary hand across camera translation and rotation with its true radial depth', () => {
  const point: Vec3 = [.05, -.12, -.5];
  const predictor = createHandPredictor(p => new Vector3(...point).distanceTo(new Vector3(...p.cameraPosition)));
  const map = createHandWorldMapper(camera, view, 1);
  let first: Vec3 | undefined;
  for (let seq = 1; seq <= 30; seq++) {
    const position: Vec3 = [0, (seq - 1) * .008, 0];
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), seq * .01);
    predictor.ingest(packet(seq, position, point, rotation), seq / 15);
    const result = map(predictor.sample(seq / 15 + .03), { cameraPosition: position, cameraQuaternion: rotation.toArray() }, view)[0];
    first ??= result.target;
    expect(new Vector3(...result.target).distanceTo(new Vector3(...first))).toBeLessThan(.00001);
  }
});
it('holds an unseen hand in world space while the phone rises and turns, then lets the predictor expire it', () => {
  const predictor = createHandPredictor(), map = createHandWorldMapper(camera, view, 1);
  predictor.ingest(packet(1, [0, 0, 0], [0, 0, -.45]), 0);
  const first = map(predictor.sample(.1), camera, view)[0];
  predictor.ingest({ ...packet(2, [0, .3, 0], [0, 0, -.45]), hands: [] }, .1);
  const held = map(predictor.sample(.4), { ...camera, cameraPosition: [0, .3, 0], cameraQuaternion: [0, .7, 0, .714142842854285] }, { ...view, quaternion: [0, .7, 0, .714142842854285] })[0];
  expect(held.phase).toBe('holding'); expect(held.target).toEqual(first.target);
  expect(predictor.sample(1.4)[0].weight).toBe(0);
});
it('keeps reach at body scale while horizontal locomotion follows the virtual character', () => {
  const map = createHandWorldMapper(camera, view, 2);
  const result = map([target([0, .2, -.4])], { ...camera, cameraPosition: [1, 0, 0] }, { ...view, position: [0, 1.7, -5] })[0];
  expect(result.target).toEqual([-2, 2.1, -5.8]);
});
it('uses a separate tripod camera origin and heading for both hands at body scale', () => {
  const map = createHandWorldMapper(camera, view, 2, { mount: 'tripod', cameraOffset: [.2, -.3, .8], cameraYaw: Math.PI });
  const targets = [target([-.1, -.1, -.4]), { ...target([.1, -.1, -.4]), side: 'Right' as const }];
  const mapped = map(targets, camera, view);
  expect(mapped[0].target[0]).toBeCloseTo(.6); expect(mapped[1].target[0]).toBeCloseTo(.2);
  expect(mapped.every(hand => Math.abs(hand.target[1] - .9) < 1e-8)).toBe(true);
  expect(mapped.every(hand => Math.abs(hand.target[2] + .8) < 1e-8)).toBe(true);
});
it('holds a tripod world hand when camera or virtual gaze moves without a new hand observation', () => {
  const map = createHandWorldMapper(camera, view, 1, { mount: 'tripod', cameraOffset: [0, 0, .8], cameraYaw: Math.PI });
  const stationary = { ...target([.05, -.12, -.4]), phase: 'holding' as const };
  const first = map([stationary], camera, view)[0];
  const next = map([stationary], { cameraPosition: [.2, .4, .3], cameraQuaternion: new Quaternion().setFromEuler(new Euler(.5, .8, .1)).toArray() },
    { ...view, position: [3, 1.7, -5], quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .7).toArray() })[0];
  expect(next.target).toEqual(first.target);
});
it('anchors tripod offsets to the body direction even when its initial head looks sideways', () => {
  const turnedView = { ...view, quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2).toArray() };
  const map = createHandWorldMapper(camera, turnedView, 1, { mount: 'tripod', cameraOffset: [0, .1, .8], cameraYaw: Math.PI, bodyQuaternion: q });
  const mapped = map([target([0, 0, -.4])], camera, turnedView)[0];
  expect(mapped.target[0]).toBeCloseTo(0); expect(mapped.target[1]).toBeCloseTo(1.8); expect(mapped.target[2]).toBeCloseTo(.4);
});
it('keeps physical height vertical when the initial phone has pitch and roll but the virtual gaze is level', () => {
  const rotation = new Quaternion().setFromEuler(new Euler(.5, .4, .3, 'YXZ'));
  const origin = { ...camera, cameraQuaternion: rotation.toArray() };
  const map = createHandWorldMapper(origin, view, 1);
  const hand = new Vector3(0, 0, -.45).applyQuaternion(rotation);
  const first = map([target(hand.toArray())], origin, view)[0];
  const raised = map([target(hand.clone().add(new Vector3(0, .2, 0)).toArray())], { ...origin, cameraPosition: [0, .2, 0] }, view)[0];
  expect(raised.target[1] - first.target[1]).toBeCloseTo(.2);
  expect(raised.target[0]).toBeCloseTo(first.target[0]); expect(raised.target[2]).toBeCloseTo(first.target[2]);
});
it('reconstructs a stationary palm through camera movement using calibrated reach instead of oracle depth', () => {
  const calibration = createHandCalibration(); calibration.start('Left', .3, .65);
  const geometry: Vec3[] = Array.from({ length: 21 }, () => [0, 0, 0]);
  geometry[5] = [.04, .035, 0]; geometry[17] = [-.04, .035, 0];
  for (const tip of [8, 12, 16, 20]) { geometry[tip - 2] = [0, .045, 0]; geometry[tip] = [0, .09, 0]; }
  const project = (seq: number, time: number, wrist: Vec3, position: Vec3, rotation = new Quaternion()): PhoneHands => {
    const p = packet(seq, position, wrist, rotation); p.time = time;
    p.hands[0].landmarks = geometry.map(point => {
      const local = new Vector3(...point).add(new Vector3(...wrist)).sub(new Vector3(...position)).applyQuaternion(rotation.clone().invert());
      return [.5 + local.x / -local.z, .5 - local.y / -local.z, 0];
    });
    p.hands[0].worldLandmarks = geometry.map(point => {
      const local = new Vector3(...point).applyQuaternion(rotation.clone().invert()); return [local.x, -local.y, -local.z];
    });
    return p;
  };
  for (let frame = 0; frame < 12; frame++) calibration.observe(project(frame + 1, frame / 10, [0, 0, -.3], [0, 0, 0]));
  expect(calibration.get().step).toBe('reach');
  for (let frame = 0; frame < 12; frame++) calibration.observe(project(frame + 13, 2 + frame / 10, [0, 0, -.65], [0, 0, 0]));
  expect(calibration.save()).toBe(true);
  const predictor = createHandPredictor(calibration.distance), map = createHandWorldMapper(camera, view, 1);
  const wrist: Vec3 = [0, 0, -.45];
  for (let frame = 0; frame < 50; frame++) {
    const position: Vec3 = [frame * .001, frame * .002, 0];
    const rotation = new Quaternion().setFromEuler(new Euler(frame * .002, frame * .002, 0, 'YXZ'));
    const p = project(frame + 100, 4 + frame / 15, wrist, position, rotation);
    predictor.ingest(p, p.time);
    const result = map(predictor.sample(p.time + .03), p, view)[0];
    expect(Math.abs(result.target[1] - 1.7)).toBeLessThan(.008);
    // Head-steered horizontal movement is a separate intentional remapping; test physical reconstruction here.
    expect(Math.abs(predictor.sample(p.time + .03)[0].target[0])).toBeLessThan(.006);
  }
});
