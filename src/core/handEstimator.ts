import { Vector3 } from 'three';

export type HandDepthSource = 'sensor' | 'calibrated' | 'assumed';
export interface HandDepthMeasurement { distance: number; deviation: number; source: HandDepthSource }
export interface WristCorrection {
  bearing: boolean; range: 'applied' | 'rejected' | 'unavailable' | 'prior';
  appliedSources: HandDepthSource[]; rejectedSources: HandDepthSource[];
}

/** Capture-time constant-velocity state. Bearing and range have independent uncertainty. */
export function createWristEstimator() {
  const state = new Float64Array(6), covariance = new Float64Array(36);
  let time = -Infinity, source: HandDepthSource = 'assumed', rangeTime = -Infinity;
  const rejectedRanges = new Map<HandDepthSource, { distance: number; time: number }>();
  type State = { values: Float64Array; covariance: Float64Array; time: number; source: HandDepthSource; rangeTime: number;
    rejected: [HandDepthSource, { distance: number; time: number }][] };
  type Input = { camera: Vector3; ray: Vector3; ranges: HandDepthMeasurement[]; time: number; quality: number; before: State; correction?: WristCorrection };
  const history: Input[] = [];
  const position = () => new Vector3(state[0], state[1], state[2]);
  const velocity = () => new Vector3(state[3], state[4], state[5]);
  const save = (): State => ({ values: state.slice(), covariance: covariance.slice(), time, source, rangeTime,
    rejected: [...rejectedRanges].map(([key, value]) => [key, { ...value }]) });
  function restore(before: State) {
    state.set(before.values); covariance.set(before.covariance); time = before.time; source = before.source; rangeTime = before.rangeTime;
    rejectedRanges.clear(); before.rejected.forEach(([key, value]) => rejectedRanges.set(key, { ...value }));
  }

  function advance(next: number) {
    const dt = Math.max(0, Math.min(.35, next - time));
    for (let axis = 0; axis < 3; axis++) state[axis] += state[axis + 3] * dt;
    const before = covariance.slice();
    for (let row = 0; row < 6; row++) for (let column = 0; column < 6; column++) {
      covariance[row * 6 + column] = before[row * 6 + column]
        + (row < 3 ? dt * before[(row + 3) * 6 + column] : 0)
        + (column < 3 ? dt * before[row * 6 + column + 3] : 0)
        + (row < 3 && column < 3 ? dt * dt * before[(row + 3) * 6 + column + 3] : 0);
    }
    // Acceleration noise permits deliberate movement without trusting frame-to-frame landmark jitter.
    const accelerationVariance = 16;
    for (let axis = 0; axis < 3; axis++) {
      covariance[axis * 6 + axis] += accelerationVariance * dt ** 4 / 4;
      covariance[axis * 6 + axis + 3] += accelerationVariance * dt ** 3 / 2;
      covariance[(axis + 3) * 6 + axis] += accelerationVariance * dt ** 3 / 2;
      covariance[(axis + 3) * 6 + axis + 3] += accelerationVariance * dt ** 2;
    }
    time = next;
  }

  function correct(axis: Vector3, value: number, variance: number, limit = Infinity) {
    const h = [axis.x, axis.y, axis.z], projected = new Float64Array(6);
    for (let row = 0; row < 6; row++) for (let column = 0; column < 3; column++) projected[row] += covariance[row * 6 + column] * h[column];
    const uncertainty = Math.max(1e-10, variance + h.reduce((sum, value, index) => sum + value * projected[index], 0));
    const residual = value - axis.dot(position());
    const bounded = Math.max(-limit, Math.min(limit, residual));
    for (let row = 0; row < 6; row++) state[row] += projected[row] / uncertainty * bounded;
    // A rejected component must not make the filter more certain about an unobserved correction.
    const trust = Math.min(1, limit / Math.max(1e-10, Math.abs(residual)));
    for (let row = 0; row < 6; row++) for (let column = 0; column < 6; column++) {
      covariance[row * 6 + column] -= trust * projected[row] * projected[column] / uncertainty;
    }
    return { residual, uncertainty, gain: h.reduce((sum, value, index) => sum + value * projected[index], 0) / uncertainty };
  }

  function observe(camera: Vector3, ray: Vector3, ranges: HandDepthMeasurement[], next: number, quality: number) {
      const outcome: WristCorrection = { bearing: quality > 0, range: source === 'assumed' ? 'prior' : 'unavailable', appliedSources: [], rejectedSources: [] };
      const usable = ranges.filter(value => Number.isFinite(value.distance) && value.distance >= .15 && value.distance <= 3
        && Number.isFinite(value.deviation) && value.deviation > 0).sort((a, b) => a.deviation - b.deviation);
      if (!Number.isFinite(time)) {
        const initial = quality > 0 && usable[0] || { distance: .45, deviation: .2, source: 'assumed' as const };
        const point = camera.clone().addScaledVector(ray, initial.distance);
        state.set(point.toArray());
        for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
          const direction = ray.toArray();
          const bearingVariance = (quality > 0 ? .008 : .12) ** 2;
          covariance[row * 6 + column] = (row === column ? bearingVariance : 0)
            + direction[row] * direction[column] * (initial.deviation ** 2 - bearingVariance);
        }
        for (let axis = 3; axis < 6; axis++) covariance[axis * 6 + axis] = .15 ** 2;
        time = next; source = initial.source; rangeTime = initial.source === 'assumed' ? -Infinity : next;
        if (initial.source !== 'assumed') { outcome.range = 'applied'; outcome.appliedSources.push(initial.source); }
        return outcome;
      }
      if (next <= time) return outcome;
      // A bearing-only update transports existing range; advancing tangential velocity first
      // would turn its integration error into new radial distance on every capture.
      const retainedRange = Math.max(.15, position().distanceTo(camera));
      const gap = next - time;
      if (gap > .35) {
        state.fill(0, 3);
        // Reacquisition corrects the existing world state; it must not inherit stale velocity.
        for (let axis = 0; axis < 6; axis++) covariance[axis * 6 + axis] += axis < 3 ? .025 : .2;
      }
      advance(next);
      const tangent = new Vector3().crossVectors(ray, Math.abs(ray.y) < .9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)).normalize();
      const second = new Vector3().crossVectors(ray, tangent).normalize();
      const range = usable.some(measurement => measurement.source !== 'assumed') ? Math.max(.15, position().distanceTo(camera)) : retainedRange;
      const priorRadialVelocity = velocity().dot(ray);
      const components = ray.toArray();
      const radialVariance = () => components.reduce((sum, value, row) => sum + value * components.reduce((total, other, column) => total + covariance[row * 6 + column] * other, 0), 0);
      const priorRadialVariance = radialVariance();
      const motion = Math.min(1, position().sub(camera).normalize().cross(ray).length() / .08);
      const bearingDeviation = Math.max(.002, range * (.007 + (1 - quality) * .025)) * (1.7 - motion * .9);
      // Robust bearing corrections retain real movement while bounding isolated landmark teleports.
      const limit = .025 + Math.min(gap, .15) * 2;
      if (quality > 0) {
        correct(tangent, tangent.dot(camera), bearingDeviation ** 2, limit);
        correct(second, second.dot(camera), bearingDeviation ** 2, limit);
      }
      if (quality > 0 && !usable.some(measurement => measurement.source !== 'assumed')) {
        // A changed bearing cannot establish changed depth. Transport the prior range without
        // treating it as sensor evidence; otherwise repeated rays collapse an uncertain hand onto the camera.
        const correction = range - position().sub(camera).dot(ray);
        const point = position().addScaledVector(ray, correction);
        state.set(point.toArray());
        state.set(velocity().addScaledVector(ray, priorRadialVelocity - velocity().dot(ray)).toArray(), 3);
        const lostVariance = Math.max(0, priorRadialVariance - radialVariance());
        for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) covariance[row * 6 + column] += lostVariance * components[row] * components[column];
      }
      for (const measurement of usable) {
        if (measurement.source === 'assumed') continue; // A default reach is an initialization prior, never a repeated measurement.
        const predicted = position().sub(camera).dot(ray);
        const innovation = measurement.distance - predicted;
        const threshold = Math.max(.08, 4 * Math.sqrt(Math.max(0, radialVariance()) + measurement.deviation ** 2));
        if (Math.abs(innovation) > threshold) {
          // Require a consistent next sensor observation before accepting a sudden change in depth.
          const rejected = rejectedRanges.get(measurement.source);
          const confirmed = rejected && next - rejected.time < .18 && Math.abs(rejected.distance - measurement.distance) < .06;
          rejectedRanges.set(measurement.source, { distance: measurement.distance, time: next });
          if (!confirmed) { outcome.rejectedSources.push(measurement.source); continue; }
        } else rejectedRanges.delete(measurement.source);
        const correction = correct(ray, ray.dot(camera) + measurement.distance, measurement.deviation ** 2, .03 + Math.min(gap, .15) * 2);
        outcome.appliedSources.push(measurement.source);
        if (correction.gain > .1 || source === measurement.source) { source = measurement.source; rangeTime = next; }
      }
      const speed = velocity();
      if (speed.length() > 2.5) state.set(speed.clampLength(0, 2.5).toArray(), 3);
      if (outcome.appliedSources.length) outcome.range = 'applied';
      else if (outcome.rejectedSources.length) outcome.range = 'rejected';
      return outcome;
  }
  return {
    position, velocity,
    observe(camera: Vector3, ray: Vector3, ranges: HandDepthMeasurement[], next: number, quality: number) {
      if (next <= time) return;
      const input: Input = { camera: camera.clone(), ray: ray.clone(), ranges: ranges.map(range => ({ ...range })), time: next, quality, before: save() };
      history.push(input); input.correction = observe(camera, ray, ranges, next, quality);
      while (history.length > 12 || history.length > 1 && next - history[0].time > .3) history.shift();
    },
    /** Replace correlated evidence for one capture, then replay newer inputs once. Never add a second RGB/depth update. */
    replace(next: number, changes: { ranges?: HandDepthMeasurement[]; quality?: number }) {
      const index = history.findIndex(input => Math.abs(input.time - next) < 1e-6);
      if (index < 0 || time - next > .3) return false;
      const input = history[index];
      if (changes.ranges) input.ranges = changes.ranges.map(range => ({ ...range }));
      if (changes.quality !== undefined) input.quality = Math.max(0, Math.min(1, changes.quality));
      restore(input.before);
      for (let replay = index; replay < history.length; replay++) {
        const current = history[replay]; current.before = save();
        current.correction = observe(current.camera, current.ray, current.ranges, current.time, current.quality);
      }
      return true;
    },
    correction(next: number): WristCorrection | undefined {
      const value = history.find(input => Math.abs(input.time - next) < 1e-6)?.correction;
      return value && { ...value, appliedSources: [...value.appliedSources], rejectedSources: [...value.rejectedSources] };
    },
    predict(age: number, moving: boolean) {
      const point = position();
      if (moving) point.addScaledVector(velocity(), (1 - Math.exp(-8 * Math.max(0, Math.min(.25, age)))) / 8);
      return point;
    },
    uncertainty(age = 0) {
      return Math.sqrt(Math.max(0, covariance[0] + covariance[7] + covariance[14]) + Math.min(1, age) ** 2 * .04);
    },
    depth() { return { source, age: Number.isFinite(rangeTime) ? Math.max(0, time - rangeTime) : Infinity }; },
  };
}
