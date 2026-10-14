import { expect, it } from 'vitest';
import type { PhoneHands } from '../src/core/phoneHands';
import { selectForearmOverlay, type ForearmObservation } from '../src/scene/forearmOverlay';

const source = (time = 10, width = 960, height = 540) => ({ key: 'video:' + time, time, rgb: { width, height } });
const arm = (wrist: [number, number] = [.4, .6], elbow: [number, number] = [.35, .85], confidence = .9) => ({ wrist, elbow, confidence });
const pose = (arms = [arm()], time = 10): ForearmObservation => ({ key: 'video:' + time, time, arms, inferenceMs: 22 });
function hands(wrists: { side: 'Left' | 'Right'; point: [number, number]; confidence?: number }[] = [{ side: 'Left', point: [.4, .6] }], time = 10): PhoneHands {
  return { type: 'hands', version: 1, seq: 1, time, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1],
    hands: wrists.map(({ side, point, confidence = .95 }) => ({ side, confidence,
      landmarks: Array.from({ length: 21 }, () => [point[0], point[1], 0] as [number, number, number]) })) };
}

it('draws a matched visible forearm from the selected hand wrist and reports capture offset', () => {
  const matches = selectForearmOverlay(source(), hands(), pose([arm([.41, .61])], 9.96));
  expect(matches).toEqual([{ side: 'Left', wrist: [.4, .6], elbow: [.35, .85], confidence: .9, offsetMs: 40 }]);
});

it('associates by image location rather than pose arm order or anatomical handedness', () => {
  const input = hands([{ side: 'Left', point: [.7, .6] }, { side: 'Right', point: [.3, .6] }]);
  const matches = selectForearmOverlay(source(), input, pose([arm([.3, .6], [.2, .8]), arm([.7, .6], [.8, .8])]));
  expect(matches.map(match => [match.side, match.elbow])).toEqual([['Left', [.8, .8]], ['Right', [.2, .8]]]);
});

it('uses image aspect when testing wrist proximity', () => {
  expect(selectForearmOverlay(source(), hands(), pose([arm([.4, .7])]))).toHaveLength(1);
  expect(selectForearmOverlay(source(), hands(), pose([arm([.5, .6])]))).toEqual([]);
  expect(selectForearmOverlay(source(10, 540, 960), hands(), pose([arm([.5, .6])]))).toHaveLength(1);
});

it('rejects a pose wrist on another hand even if its elbow appears plausible', () => {
  expect(selectForearmOverlay(source(), hands(), pose([arm([.7, .6], [.4, .85])]))).toEqual([]);
});

it('hides arms with low-confidence hands, wrists or elbows rather than inventing a match', () => {
  expect(selectForearmOverlay(source(), hands([{ side: 'Left', point: [.4, .6], confidence: .69 }]), pose())).toEqual([]);
  expect(selectForearmOverlay(source(), hands(), pose([arm([.4, .6], [.35, .85], .69)]))).toEqual([]);
  expect(selectForearmOverlay(source(), hands(), pose([arm([.4, .6], [.35, .85], NaN)]))).toEqual([]);
  expect(selectForearmOverlay(source(), hands([{ side: 'Left', point: [.4, .6], confidence: .7 }]), pose([arm([.4, .6], [.35, .85], .7)]))).toHaveLength(1);
});

it('rejects ambiguous competing pose arms and overlapping selected hands', () => {
  expect(selectForearmOverlay(source(), hands(), pose([arm(), arm([.42, .6], [.5, .85])]))).toEqual([]);
  const closeHands = hands([{ side: 'Left', point: [.4, .6] }, { side: 'Right', point: [.42, .6] }]);
  expect(selectForearmOverlay(source(), closeHands, pose())).toEqual([]);
});

it('rejects offscreen, non-finite, or degenerate wrist-to-elbow lines', () => {
  for (const badArm of [arm([.4, .6], [.35, 1.01]), arm([-.01, .6]), arm([.4, .6], [.4, .6]),
    arm([.4, .6], [NaN, .85]), arm([.41, .6], [.4, .6])]) {
    expect(selectForearmOverlay(source(), hands(), pose([badArm]))).toEqual([]);
  }
  expect(selectForearmOverlay(source(), hands([{ side: 'Left', point: [.4, -0.01] }]), pose())).toEqual([]);
});

it('expires old pose results as RGB advances and rejects unsynchronized hand observations', () => {
  expect(selectForearmOverlay(source(10.15), hands(), pose())).toHaveLength(1);
  expect(selectForearmOverlay(source(10.151), hands(), pose())).toEqual([]);
  expect(selectForearmOverlay(source(), hands(undefined, 10.101), pose())).toEqual([]);
  // Two individually acceptable offsets must not add up to a stale drawn wrist.
  expect(selectForearmOverlay(source(10.14), hands(undefined, 9.91), pose())).toEqual([]);
});

it('clears on a missing or unavailable hand observation, missing pose, or invalid image source', () => {
  expect(selectForearmOverlay(source(), undefined, pose())).toEqual([]);
  expect(selectForearmOverlay(source(), hands(), undefined)).toEqual([]);
  expect(selectForearmOverlay(source(), { ...hands(), status: 'unavailable', hands: [] }, pose())).toEqual([]);
  expect(selectForearmOverlay(source(), hands([]), pose())).toEqual([]);
  expect(selectForearmOverlay(source(10, 0), hands(), pose())).toEqual([]);
  expect(selectForearmOverlay(source(NaN), hands(), pose())).toEqual([]);
});
