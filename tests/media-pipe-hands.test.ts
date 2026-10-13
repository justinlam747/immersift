import { expect, it } from 'vitest';
import { createMediaPipeHands } from '../src/core/mediaPipeHands';
import type { PhoneHands } from '../src/core/phoneHands';

const view = { time: 0, position: [0, 1.7, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number] };
const packet = (seq = 1, x = .5): PhoneHands => ({ type: 'hands', version: 1, seq, time: seq / 30, status: 'tracking',
  intrinsics: [1, 1, .5, .5], cameraPosition: [20, -10, 30], cameraQuaternion: [0, 1, 0, 0],
  hands: [{ side: 'Right', confidence: .9, depth: 1.8, depthQuality: { support: 20, spread: .01 },
    forearm: { elbow: [.2, .3], confidence: 1 }, landmarks: Array.from({ length: 21 }, () => [x, .5, 0]) }] });

it('drives just the selected left hand directly, ignoring depth, elbow and AR world position', () => {
  const tracker = createMediaPipeHands(), selected = tracker.resolve(packet(), 'Left');
  expect(selected.hands).toHaveLength(1); expect(selected.hands[0].depth).toBeUndefined(); expect(selected.hands[0].forearm).toBeUndefined();
  expect(tracker.ingest(selected, 1)).toBe(true);
  const [left, right] = tracker.sample(1, view);
  expect(left.target).toEqual([0, 1.7, -.45]); expect(left.weight).toBe(1); expect(right.weight).toBe(0);
  expect(left.fusion).toBeUndefined(); expect(left.uncertainty).toBeUndefined(); expect(left.forearm).toBeUndefined();
});

it('has no smoothing or extrapolation, and releases missing/stale hands instead of predicting', () => {
  const tracker = createMediaPipeHands(); tracker.ingest(tracker.resolve(packet(), 'Left'), 1);
  tracker.ingest(tracker.resolve(packet(2, .8), 'Left'), 1.03);
  const observed = tracker.sample(1.03, view)[0].target;
  expect(observed[0]).toBeGreaterThan(.12); expect(tracker.sample(1.12, view)[0].target).toEqual(observed);
  expect(tracker.sample(1.22, view)[0].weight).toBe(0);
  expect(tracker.ingest(tracker.resolve(packet(1), 'Left'), 1.22)).toBe(false);
  tracker.ingest({ ...packet(3), hands: [] }, 1.23); expect(tracker.sample(1.23, view)[0].weight).toBe(0);
  tracker.reset(); expect(tracker.ingest(tracker.resolve(packet(), 'Right'), 2)).toBe(true);
  expect(tracker.sample(2, view)[1].weight).toBe(1);
});
