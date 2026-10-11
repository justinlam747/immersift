import { interpolatePovSample, type PovSample } from '../core/phonePov';

/** Smooth the entire performance together at display rate, leaving recorded packets untouched. */
export function createLivePovSmoothing() {
  let previous: PovSample | undefined;
  return {
    update<T extends PovSample>(target: T, dt: number, snap = false): T {
      const alpha = !previous || snap ? 1 : -Math.expm1(-Math.max(0, dt) / .035);
      const blended = previous && alpha < 1 ? interpolatePovSample({ ...previous, time: 0 }, { ...target, time: 1 }, alpha) : target;
      previous = { ...blended, time: target.time };
      return { ...target, ...previous };
    },
  };
}
