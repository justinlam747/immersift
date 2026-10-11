import { expect, it } from 'vitest';
import { alignPhonePov } from '../src/core/phonePov';
import { createLivePovSmoothing } from '../src/scene/livePovSmoothing';
import { toQuaternion } from '../src/core/project';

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
  expect(smoothing.update(target, 1 / 60, true)).toEqual(target); expect(target).toEqual(before);
});
