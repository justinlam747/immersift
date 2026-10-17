import { Quaternion, Vector3 } from 'three';
import { FINGERS } from './fingerRig';
import type { HandArticulation } from './handPose';

export const handFilterModes = ['kalman', 'one-euro'] as const;
export type HandFilterMode = typeof handFilterModes[number];

interface OneEuroOptions {
  minCutoff?: number;
  beta?: number;
  derivativeCutoff?: number;
  /** Restart rather than infer speed across a gap. Capture timestamps are in seconds. */
  maxGap?: number;
}
function settings(options: OneEuroOptions) {
  const result = { minCutoff: 1, beta: 1, derivativeCutoff: 1, maxGap: .3, ...options };
  if (Object.entries(result).some(([key, value]) => !Number.isFinite(value) || (key === 'beta' ? value < 0 : value <= 0))) {
    throw new RangeError('One Euro cutoffs and maximum gap must be positive; beta must be nonnegative');
  }
  return result;
}
const alpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
const blend = (before: number, value: number, amount: number) => before * (1 - amount) + value * amount;

/** Adaptive low-pass filter, following https://gery.casiez.net/1euro/. Values keep their input units. */
export function createOneEuroFilter(options: OneEuroOptions = {}) {
  const config = settings(options);
  let input: number | undefined, output: number | undefined, time: number | undefined, derivative = 0;
  function reset(value?: number, timestamp?: number) {
    const valid = value !== undefined && timestamp !== undefined && Number.isFinite(value) && Number.isFinite(timestamp);
    input = output = valid ? value : undefined; time = valid ? timestamp : undefined; derivative = 0;
  }
  return {
    reset,
    filter(value: number, timestamp: number): number | undefined {
      if (!Number.isFinite(value) || !Number.isFinite(timestamp) || time !== undefined && timestamp <= time) return output;
      if (time === undefined || timestamp - time > config.maxGap) { reset(value, timestamp); return output; }
      const dt = timestamp - time, speed = (value - input!) / dt;
      if (!Number.isFinite(speed)) return output;
      derivative = blend(derivative, speed, alpha(config.derivativeCutoff, dt));
      output = blend(output!, value, alpha(config.minCutoff + config.beta * Math.abs(derivative), dt));
      input = value; time = timestamp;
      return output;
    },
  };
}

/** Signed angular velocity prevents tiny alternating rotation noise from looking like sustained movement. */
function angularGain(config: ReturnType<typeof settings>) {
  const derivative = new Vector3();
  return {
    reset() { derivative.set(0, 0, 0); },
    sample(delta: Quaternion, dt: number) {
      if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
      const sine = Math.hypot(delta.x, delta.y, delta.z);
      const velocity = new Vector3(delta.x, delta.y, delta.z)
        .multiplyScalar(sine > 1e-9 ? 2 * Math.atan2(sine, delta.w) / (sine * dt) : 2 / dt);
      derivative.lerp(velocity, alpha(config.derivativeCutoff, dt));
      return alpha(config.minCutoff + config.beta * derivative.length(), dt);
    },
  };
}

type Rotation = NonNullable<HandArticulation['palmQuaternion']>;
function readRotation(value: Rotation) {
  const length = Math.hypot(...value);
  return value.every(Number.isFinite) && Number.isFinite(length) && length > 1e-9
    ? new Quaternion(...value.map(component => component / length) as Rotation) : undefined;
}
export function createOneEuroQuaternionFilter(options: OneEuroOptions = {}) {
  const config = settings(options), gain = angularGain(config);
  let input: Quaternion | undefined, output: Quaternion | undefined, time: number | undefined;
  const read = () => output?.toArray() as Rotation | undefined;
  function reset(value?: Rotation, timestamp?: number) {
    input = value && Number.isFinite(timestamp) ? readRotation(value) : undefined;
    output = input?.clone(); time = input ? timestamp : undefined; gain.reset();
  }
  return {
    reset,
    filter(value: Rotation, timestamp: number): Rotation | undefined {
      const next = readRotation(value);
      if (!next || !Number.isFinite(timestamp) || time !== undefined && timestamp <= time) return read();
      if (time === undefined || timestamp - time > config.maxGap) { reset(value, timestamp); return read(); }
      const delta = next.clone().multiply(input!.clone().invert());
      output!.slerp(next, gain.sample(delta, timestamp - time)).normalize();
      input = next; time = timestamp;
      return read();
    },
  };
}

function createDirectionFilter(options: OneEuroOptions) {
  const config = settings(options), gain = angularGain(config);
  let input: Vector3 | undefined, output: Vector3 | undefined, time: number | undefined;
  function reset(value?: HandArticulation['thumbDirection'], timestamp?: number) {
    input = value ? new Vector3(...value).normalize() : undefined; output = input?.clone(); time = input ? timestamp : undefined; gain.reset();
  }
  return {
    reset,
    filter(value: NonNullable<HandArticulation['thumbDirection']>, timestamp: number) {
      if (time !== undefined && timestamp <= time) return output!.toArray();
      if (time === undefined || timestamp - time > config.maxGap) { reset(value, timestamp); return output!.toArray(); }
      const next = new Vector3(...value).normalize(), amount = gain.sample(new Quaternion().setFromUnitVectors(input!, next), timestamp - time);
      const correction = new Quaternion().setFromUnitVectors(output!, next);
      output!.applyQuaternion(new Quaternion().slerp(correction, amount)).normalize(); input = next; time = timestamp;
      return output!.toArray();
    },
  };
}

/** Filters joint angles independently, but rotates the palm and palm-local thumb as unit orientations. */
export function createOneEuroPoseFilter() {
  const options = { minCutoff: 1.2, beta: .8, maxGap: .3 };
  const curls = FINGERS.map(() => [createOneEuroFilter(options), createOneEuroFilter(options), createOneEuroFilter(options)]);
  const palm = createOneEuroQuaternionFilter(options), thumb = createDirectionFilter(options);
  function valid(value: HandArticulation) {
    return FINGERS.every(finger => value.curls[finger]?.length === 3 && value.curls[finger].every(Number.isFinite))
      && (!value.palmQuaternion || !!readRotation(value.palmQuaternion))
      && (!value.thumbDirection || value.thumbDirection.every(Number.isFinite)
        && Number.isFinite(Math.hypot(...value.thumbDirection)) && Math.hypot(...value.thumbDirection) > 1e-9);
  }
  function reset(value?: HandArticulation, time?: number) {
    const seed = value && valid(value) ? value : undefined;
    FINGERS.forEach((finger, index) => curls[index].forEach((filter, joint) => filter.reset(seed?.curls[finger][joint], time)));
    palm.reset(seed?.palmQuaternion, time); thumb.reset(seed?.thumbDirection, time);
  }
  return {
    reset,
    filter(value: HandArticulation, time: number): HandArticulation | undefined {
      if (!valid(value) || !Number.isFinite(time)) { reset(); return undefined; }
      const filtered = {} as HandArticulation['curls'];
      FINGERS.forEach((finger, index) => { filtered[finger] = curls[index].map((filter, joint) => filter.filter(value.curls[finger][joint], time)!) as [number, number, number]; });
      if (!value.palmQuaternion) palm.reset();
      if (!value.thumbDirection) thumb.reset();
      return { curls: filtered, ...(value.palmQuaternion ? { palmQuaternion: palm.filter(value.palmQuaternion, time) } : {}),
        ...(value.thumbDirection ? { thumbDirection: thumb.filter(value.thumbDirection, time) } : {}),
        ...(value.trackedFingers ? { trackedFingers: [...value.trackedFingers] } : {}) };
    },
  };
}
