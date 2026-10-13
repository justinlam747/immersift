import { Vector3 } from 'three';

export type HandDepthSource = 'sensor' | 'calibrated' | 'assumed';
export interface HandDepthMeasurement { distance: number; deviation: number; source: HandDepthSource }

/** Capture-time constant-velocity state. Bearing and range have independent uncertainty. */
export function createWristEstimator() {
  const state = new Float64Array(6), covariance = new Float64Array(36);
  let time = -Infinity, source: HandDepthSource = 'assumed', rangeTime = -Infinity;
  const rejectedRanges = new Map<HandDepthSource, { distance: number; time: number }>();
  const position = () => new Vector3(state[0], state[1], state[2]);
  const velocity = () => new Vector3(state[3], state[4], state[5]);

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

  return {
    position, velocity,
    observe(camera: Vector3, ray: Vector3, ranges: HandDepthMeasurement[], next: number, quality: number) {
      const usable = ranges.filter(value => Number.isFinite(value.distance) && value.distance >= .15 && value.distance <= 3
        && Number.isFinite(value.deviation) && value.deviation > 0).sort((a, b) => a.deviation - b.deviation);
      if (!Number.isFinite(time)) {
        const initial = usable[0] ?? { distance: .45, deviation: .2, source: 'assumed' as const };
        const point = camera.clone().addScaledVector(ray, initial.distance);
        state.set(point.toArray());
        for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
          const direction = ray.toArray();
          covariance[row * 6 + column] = (row === column ? .008 ** 2 : 0)
            + direction[row] * direction[column] * (initial.deviation ** 2 - .008 ** 2);
        }
        for (let axis = 3; axis < 6; axis++) covariance[axis * 6 + axis] = .15 ** 2;
        time = next; source = initial.source; rangeTime = initial.source === 'assumed' ? -Infinity : next;
        return;
      }
      if (next <= time) return;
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
      correct(tangent, tangent.dot(camera), bearingDeviation ** 2, limit);
      correct(second, second.dot(camera), bearingDeviation ** 2, limit);
      if (!usable.some(measurement => measurement.source !== 'assumed')) {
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
          if (!confirmed) continue;
        } else rejectedRanges.delete(measurement.source);
        const correction = correct(ray, ray.dot(camera) + measurement.distance, measurement.deviation ** 2, .03 + Math.min(gap, .15) * 2);
        if (correction.gain > .1 || source === measurement.source) { source = measurement.source; rangeTime = next; }
      }
      const speed = velocity();
      if (speed.length() > 2.5) state.set(speed.clampLength(0, 2.5).toArray(), 3);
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
