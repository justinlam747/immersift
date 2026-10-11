import { describe, expect, it } from 'vitest';
import { Quaternion } from 'three';
import { createLiveCameraSmoothing } from '../src/scene/liveCameraSmoothing';
import type { MotionSample } from '../src/core/phoneMotion';

const origin: MotionSample = { time: 0, position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
const moved: MotionSample = { time: 1 / 30, position: [1, 0, 0], quaternion: [0, 1, 0, 0] };

describe('live camera smoothing', () => {
  it('continues camera movement between 30 Hz tracking packets without changing the captured pose', () => {
    const smoother = createLiveCameraSmoothing();
    expect(smoother.update(origin, 0)).toEqual(origin);
    const first = smoother.update(moved, 1 / 60), second = smoother.update(moved, 1 / 60);
    expect(first.position[0]).toBeGreaterThan(0);
    expect(second.position[0]).toBeGreaterThan(first.position[0]);
    expect(second.position[0]).toBeLessThan(1);
    const target = new Quaternion(...moved.quaternion);
    expect(new Quaternion(...second.quaternion).angleTo(target)).toBeLessThan(new Quaternion(...first.quaternion).angleTo(target));
    expect(moved.position).toEqual([1, 0, 0]); expect(moved.quaternion).toEqual([0, 1, 0, 0]);
  });
  it('has the same response over equal elapsed time at different display refresh rates', () => {
    function sample(hz: number) {
      const smoother = createLiveCameraSmoothing(); smoother.update(origin, 0);
      let result = origin;
      for (let frame = 0; frame < hz / 10; frame++) result = smoother.update(moved, 1 / hz);
      return result;
    }
    const a = sample(60), b = sample(120);
    expect(a.position[0]).toBeCloseTo(b.position[0], 10);
    expect(new Quaternion(...a.quaternion).angleTo(new Quaternion(...b.quaternion))).toBeCloseTo(0, 6);
    expect(a.position[0]).toBeGreaterThan(.94);
  });
  it('snaps on initialization and pause, and does not advance on zero elapsed time', () => {
    const smoother = createLiveCameraSmoothing();
    expect(smoother.update(moved, 1 / 60)).toEqual(moved);
    expect(smoother.update(origin, 0).position).toEqual(moved.position);
    expect(smoother.update(origin, 1 / 60, true)).toEqual(origin);
  });
});
