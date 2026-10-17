import { expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createOneEuroFilter, createOneEuroPoseFilter, createOneEuroQuaternionFilter } from '../src/core/handSmoothing';
import { FINGERS } from '../src/core/fingerRig';
import type { HandArticulation } from '../src/core/handPose';

it('steadies resting measurements while adapting faster than fixed smoothing during deliberate movement', () => {
  const adaptive = createOneEuroFilter({ minCutoff: 1, beta: 1 }), fixed = createOneEuroFilter({ minCutoff: 1, beta: 0 });
  let rawNoise = 0, filteredNoise = 0;
  for (let frame = 0; frame < 180; frame++) {
    const raw = .5 + .02 * Math.sin(frame * 2.4), filtered = adaptive.filter(raw, frame / 30)!;
    fixed.filter(raw, frame / 30);
    if (frame >= 30) { rawNoise += (raw - .5) ** 2; filteredNoise += (filtered - .5) ** 2; }
  }
  expect(Math.sqrt(filteredNoise / rawNoise)).toBeLessThan(.25);
  let moving = 0, delayed = 0;
  for (let frame = 180; frame <= 188; frame++) {
    const raw = .5 + (frame - 179) / 18;
    moving = adaptive.filter(raw, frame / 30)!; delayed = fixed.filter(raw, frame / 30)!;
  }
  expect(1 - moving).toBeLessThan((1 - delayed) * .6);
});

it('uses capture timestamps in seconds and ignores invalid, duplicate and out-of-order samples', () => {
  const filter = createOneEuroFilter({ minCutoff: 1, beta: 0 });
  expect(filter.filter(NaN, 1)).toBeUndefined();
  expect(filter.filter(.2, 1)).toBe(.2);
  const next = filter.filter(.8, 1.1)!;
  expect(next).toBeGreaterThan(.2); expect(next).toBeLessThan(.8);
  for (const [value, time] of [[1, 1.1], [1, 1], [Infinity, 1.2], [.5, NaN]]) expect(filter.filter(value, time)).toBe(next);
  const reference = createOneEuroFilter({ minCutoff: 1, beta: 0 });
  reference.filter(.2, 1); reference.filter(.8, 1.1);
  expect(filter.filter(.5, 1.2)).toBe(reference.filter(.5, 1.2));
  const fast = createOneEuroFilter({ beta: 0 }), slow = createOneEuroFilter({ beta: 0 });
  fast.filter(0, 0); slow.filter(0, 0);
  expect(fast.filter(1, .01)).toBeLessThan(slow.filter(1, .1)!);
});

it('seeds mode changes, resets state and restarts after a bounded tracking gap', () => {
  const filter = createOneEuroFilter({ maxGap: .3 });
  filter.reset(.4, 2);
  expect(filter.filter(.8, 2)).toBe(.4);
  expect(filter.filter(.8, 2.03)).toBeGreaterThan(.4);
  expect(filter.filter(.1, 2.5)).toBe(.1);
  filter.reset();
  expect(filter.filter(.9, .1)).toBe(.9);
});

it('interpolates palm rotations along the shortest quaternion arc without double-cover flips', () => {
  const filter = createOneEuroQuaternionFilter();
  const before = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI - .02);
  filter.filter(before.toArray(), 1);
  const opposite = before.toArray().map(value => -value) as [number, number, number, number];
  const same = new Quaternion(...filter.filter(opposite, 1.03)!);
  expect(same.angleTo(before)).toBeLessThan(1e-7);
  const target = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI + .1);
  const next = new Quaternion(...filter.filter(target.toArray(), 1.06)!);
  expect(next.length()).toBeCloseTo(1, 12);
  expect(before.angleTo(next)).toBeGreaterThan(0);
  expect(before.angleTo(next)).toBeLessThan(before.angleTo(target));
  expect(filter.filter([NaN, 0, 0, 1], 1.07)).toEqual(next.toArray());
});

it('suppresses resting angular jitter while following deliberate palm turns faster than fixed smoothing', () => {
  const adaptive = createOneEuroQuaternionFilter({ minCutoff: 1, beta: .8 });
  const fixed = createOneEuroQuaternionFilter({ minCutoff: 1, beta: 0 });
  const axis = new Vector3(0, 1, 0), identity = new Quaternion();
  let rawNoise = 0, filteredNoise = 0;
  for (let frame = 0; frame < 180; frame++) {
    const angle = .02 * Math.sin(frame * 2.4), raw = new Quaternion().setFromAxisAngle(axis, angle);
    const filtered = new Quaternion(...adaptive.filter(raw.toArray(), frame / 30)!);
    fixed.filter(raw.toArray(), frame / 30);
    if (frame >= 30) { rawNoise += angle ** 2; filteredNoise += identity.angleTo(filtered) ** 2; }
  }
  expect(Math.sqrt(filteredNoise / rawNoise)).toBeLessThan(.3);
  let adaptiveError = 0, fixedError = 0;
  for (let frame = 180; frame <= 195; frame++) {
    const raw = new Quaternion().setFromAxisAngle(axis, (frame - 179) * .08);
    adaptiveError = raw.angleTo(new Quaternion(...adaptive.filter(raw.toArray(), frame / 30)!));
    fixedError = raw.angleTo(new Quaternion(...fixed.filter(raw.toArray(), frame / 30)!));
  }
  expect(adaptiveError).toBeLessThan(fixedError * .7);
});

const pose = (curl: number, thumb: [number, number, number] = [1, 0, 0]): HandArticulation => ({
  curls: Object.fromEntries(FINGERS.map(finger => [finger, [curl, curl, curl]])) as HandArticulation['curls'],
  palmQuaternion: [0, 0, 0, 1], thumbDirection: thumb, trackedFingers: [...FINGERS],
});

it('retains thumb opposition in the palm frame, finger metadata and unit orientation', () => {
  const filter = createOneEuroPoseFilter();
  filter.filter(pose(0), 1);
  const result = filter.filter(pose(.8, [0, 1, 0]), 1.033)!;
  expect(result.curls.index[1]).toBeGreaterThan(0); expect(result.curls.index[1]).toBeLessThan(.8);
  expect(result.trackedFingers).toEqual(FINGERS);
  expect(new Vector3(...result.thumbDirection!).length()).toBeCloseTo(1, 12);
  expect(result.thumbDirection![0]).toBeGreaterThan(0); expect(result.thumbDirection![1]).toBeGreaterThan(0);
  expect(result.palmQuaternion).toEqual([0, 0, 0, 1]);
  const invalid = pose(.9); invalid.curls.thumb[0] = NaN;
  expect(filter.filter(invalid, 1.066)).toBeUndefined();
  expect(filter.filter(pose(0), 1.1)!.curls.index).toEqual([0, 0, 0]);
});
