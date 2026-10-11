import { Quaternion, Vector3 } from 'three';
import { BONES, fromQuaternion, toQuaternion, unwrapRotation, type Vec3 } from './project';
import type { MotionSample } from './phoneMotion';

const limbIds = ['thigh.L', 'shin.L', 'foot.L', 'arm.L', 'forearm.L', 'thigh.R', 'shin.R', 'foot.R', 'arm.R', 'forearm.R'];
const cloneJoints = (joints: Record<string, Vec3>) => Object.fromEntries(Object.entries(joints).map(([id, rotation]) => [id, [...rotation] as Vec3]));
const blendRate = (dt: number, seconds: number) => 1 - Math.exp(-dt / seconds);

/** An additive, distance-driven gait that leaves the calibrated gaze and body frame intact. */
export function createPovWalk(baseline: Record<string, Vec3>, scale: Vec3 = [1, 1, 1]) {
  const rest = cloneJoints({ ...Object.fromEntries(BONES.map(bone => [bone.id, bone.rest])), ...baseline });
  const height = Math.max(.1, Math.abs(scale[1]));
  const stride = 1.25 * height;
  const velocity = new Vector3(), direction = new Vector3(0, 0, 1);
  let previous: MotionSample | undefined, phase = 0, weight = 0, joints = cloneJoints(rest);

  function rebase(sample: MotionSample) {
    previous = { ...sample, position: [...sample.position], quaternion: [...sample.quaternion] };
    velocity.set(0, 0, 0);
  }

  function update(sample: MotionSample): Record<string, Vec3> {
    if (!Number.isFinite(sample.time) || ![...sample.position, ...sample.quaternion].every(Number.isFinite)) return cloneJoints(joints);
    if (!previous) { rebase(sample); return cloneJoints(joints); }
    const dt = sample.time - previous.time;
    if (dt <= 0) return cloneJoints(joints);
    // Tracking and pause recovery must explicitly rebase; a missed gap is still safe.
    if (dt > .35) { rebase(sample); return cloneJoints(joints); }
    const travel = new Vector3(sample.position[0] - previous.position[0], 0, sample.position[2] - previous.position[2]);
    const distance = travel.length();
    const localVelocity = travel.divideScalar(dt).applyQuaternion(new Quaternion(...sample.quaternion).normalize().invert());
    localVelocity.y = 0;
    velocity.lerp(localVelocity, blendRate(dt, .1));
    previous = { ...sample, position: [...sample.position], quaternion: [...sample.quaternion] };
    const speed = velocity.length(), moving = speed > .06 * height;
    if (moving) {
      direction.copy(velocity).normalize();
      phase = (phase + distance / stride * Math.PI * 2) % (Math.PI * 2);
    }
    weight += ((moving ? Math.min(1, speed / (1.2 * height)) : 0) - weight) * blendRate(dt, .12);
    if (weight < 1e-3) {
      weight = 0;
      joints = cloneJoints(rest);
      return cloneJoints(joints);
    }

    const offsets: Record<string, Vec3> = {};
    for (const [side, shift] of [['L', 0], ['R', Math.PI]] as const) {
      const swing = Math.sin(phase + shift), lift = Math.max(0, swing);
      offsets[`thigh.${side}`] = [-32 * swing * direction.z * weight, 0, 22 * swing * direction.x * weight];
      offsets[`shin.${side}`] = [38 * lift * weight, 0, 0];
      offsets[`foot.${side}`] = [(14 * swing * direction.z - 18 * lift) * weight, 0, -8 * swing * direction.x * weight];
      offsets[`arm.${side}`] = [18 * swing * direction.z * weight, 0, -10 * swing * direction.x * weight];
      offsets[`forearm.${side}`] = [-12 * Math.max(0, -swing) * weight, 0, 0];
    }
    const interpolation = blendRate(dt, .035);
    for (const id of limbIds) {
      const target = toQuaternion(rest[id]).multiply(toQuaternion(offsets[id]));
      const interpolated = toQuaternion(joints[id]).slerp(target, interpolation);
      joints[id] = unwrapRotation(fromQuaternion(interpolated), joints[id]);
    }
    return cloneJoints(joints);
  }

  return { update, rebase };
}
