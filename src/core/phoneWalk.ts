import { BONES, fromQuaternion, toQuaternion, unwrapRotation, type Vec3 } from './project';
import type { MotionSample } from './phoneMotion';

const limbIds = ['thigh.L', 'shin.L', 'foot.L', 'arm.L', 'forearm.L', 'thigh.R', 'shin.R', 'foot.R', 'arm.R', 'forearm.R'];
const cloneJoints = (joints: Record<string, Vec3>) => Object.fromEntries(Object.entries(joints).map(([id, rotation]) => [id, [...rotation] as Vec3]));
const blendRate = (dt: number, seconds: number) => 1 - Math.exp(-dt / seconds);

/** A regular walk driven by travel, with gaze steering handled by the root. */
export function createPovWalk(baseline: Record<string, Vec3>, scale: Vec3 = [1, 1, 1]) {
  const rest = cloneJoints({ ...Object.fromEntries(BONES.map(bone => [bone.id, bone.rest])), ...baseline });
  const height = Math.max(.1, Math.abs(scale[1]));
  const stride = 1.25 * height;
  let previous: { time: number; x: number; z: number } | undefined, phase = 0, speed = 0, weight = 0;
  const joints = cloneJoints(rest);

  function rebase(sample: MotionSample) {
    previous = { time: sample.time, x: sample.position[0], z: sample.position[2] };
    speed = 0;
  }

  function update(sample: MotionSample, travelDirection: 1 | -1 = 1): Record<string, Vec3> {
    if (!Number.isFinite(sample.time) || ![...sample.position, ...sample.quaternion].every(Number.isFinite)) return cloneJoints(joints);
    if (!previous) { rebase(sample); return cloneJoints(joints); }
    const dt = sample.time - previous.time;
    if (dt <= 0) return cloneJoints(joints);
    // Tracking and pause recovery must explicitly rebase; a missed gap is still safe.
    if (dt > .35) { rebase(sample); return cloneJoints(joints); }
    // Bound animation steps so 30 Hz and 60 Hz tracking blend the same gait.
    const steps = Math.max(1, Math.ceil(dt * 60 - 1e-7));
    const distance = Math.hypot(sample.position[0] - previous.x, sample.position[2] - previous.z) / steps;
    previous = { time: sample.time, x: sample.position[0], z: sample.position[2] };
    for (let step = 0; step < steps; step++) advance(distance, dt / steps, travelDirection);
    return cloneJoints(joints);
  }

  function advance(distance: number, dt: number, travelDirection: 1 | -1) {
    speed += (distance / dt - speed) * blendRate(dt, .1);
    const moving = speed > .08 * height;
    // Use physical travel direction from the mapper. The torso can still be
    // catching up to the gaze after a turn, so its heading cannot determine it.
    if (moving) phase = (phase + distance * travelDirection / stride * Math.PI * 2) % (Math.PI * 2);
    weight += ((moving ? Math.min(1, speed / (1.2 * height)) : 0) - weight) * blendRate(dt, .12);
    if (weight < 1e-3) {
      weight = 0;
      for (const id of limbIds) joints[id] = [...rest[id]];
      return;
    }

    const offsets: Record<string, Vec3> = {};
    for (const [side, shift] of [['L', 0], ['R', Math.PI]] as const) {
      const swing = Math.sin(phase + shift), lift = Math.max(0, swing);
      offsets[`thigh.${side}`] = [-32 * swing * weight, 0, 0];
      offsets[`shin.${side}`] = [38 * lift * weight, 0, 0];
      offsets[`foot.${side}`] = [(14 * swing - 18 * lift) * weight, 0, 0];
      offsets[`arm.${side}`] = [18 * swing * weight, 0, 0];
      offsets[`forearm.${side}`] = [-12 * Math.max(0, -swing) * weight, 0, 0];
    }
    const interpolation = blendRate(dt, .035);
    for (const id of limbIds) {
      const target = toQuaternion(rest[id]).multiply(toQuaternion(offsets[id]));
      const interpolated = toQuaternion(joints[id]).slerp(target, interpolation);
      joints[id] = unwrapRotation(fromQuaternion(interpolated), joints[id]);
    }
  }

  return { update, rebase };
}
