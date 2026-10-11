import { Quaternion, Vector3 } from 'three';
import { BONES, fromQuaternion, toQuaternion, unwrapRotation, type Vec3 } from './project';
import { interpolateMotionSample, type MotionSample } from './phoneMotion';
import { createDefaultPovLegRig, createFootPlanting, type PovLegRig } from './phoneFeet';

const limbIds = ['arm.L', 'forearm.L', 'arm.R', 'forearm.R'];
const cloneJoints = (joints: Record<string, Vec3>) => Object.fromEntries(Object.entries(joints).map(([id, rotation]) => [id, [...rotation] as Vec3]));
const blendRate = (dt: number, seconds: number) => 1 - Math.exp(-dt / seconds);

/** Planted-foot locomotion with distance-driven arms and a calibrated upper body. */
export function createPovWalk(baseline: Record<string, Vec3>, scale: Vec3 = [1, 1, 1], rig: PovLegRig = createDefaultPovLegRig()) {
  const rest = cloneJoints({ ...Object.fromEntries(BONES.map(bone => [bone.id, bone.rest])), ...baseline });
  const height = Math.max(.1, Math.abs(scale[1]));
  const stride = 1.25 * height;
  const velocity = new Vector3(), direction = new Vector3(0, 0, 1);
  let previous: MotionSample | undefined, phase = 0, weight = 0, joints = cloneJoints(rest);
  let rootOffset = 0, rootVelocity = 0;
  const planting = createFootPlanting(rest, scale, rig);

  function rebase(sample: MotionSample) {
    previous = { ...sample, position: [...sample.position], quaternion: [...sample.quaternion] };
    velocity.set(0, 0, 0);
    planting.rebase({ ...sample, position: [sample.position[0], sample.position[1] + rootOffset, sample.position[2]] });
  }

  function update(sample: MotionSample): Record<string, Vec3> {
    if (!Number.isFinite(sample.time) || ![...sample.position, ...sample.quaternion].every(Number.isFinite)) return cloneJoints(joints);
    if (!previous) { rebase(sample); planting.update(sample, 0, new Vector3()); return cloneJoints(joints); }
    const dt = sample.time - previous.time;
    if (dt <= 0) return cloneJoints(joints);
    // Tracking and pause recovery must explicitly rebase; a missed gap is still safe.
    if (dt > .35) { rebase(sample); return cloneJoints(joints); }
    // Integrate tracking packets in bounded steps. A 30 Hz feed and a 60 Hz
    // feed then plan the same landings rather than rounding each footfall.
    const start = previous;
    const steps = Math.ceil(dt * 60 - 1e-7);
    for (let step = 1; step <= steps; step++) advance(interpolateMotionSample(start, sample, start.time + dt * step / steps), dt / steps);
    return cloneJoints(joints);
  }

  function advance(sample: MotionSample, dt: number) {
    const travel = new Vector3(sample.position[0] - previous!.position[0], 0, sample.position[2] - previous!.position[2]);
    const distance = travel.length();
    const instantaneousSpeed = distance / dt;
    velocity.lerp(travel.divideScalar(dt), blendRate(dt, .1));
    previous = { ...sample, position: [...sample.position], quaternion: [...sample.quaternion] };
    const speed = velocity.length(), moving = speed > .06 * height;
    if (moving) {
      direction.copy(velocity).applyQuaternion(new Quaternion(...sample.quaternion).normalize().invert()); direction.y = 0; direction.normalize();
      phase = (phase + distance / stride * Math.PI * 2) % (Math.PI * 2);
    }
    weight += ((moving ? Math.min(1, speed / (1.2 * height)) : 0) - weight) * blendRate(dt, .12);
    // Slightly lower the pelvis while stepping so a straight calibrated leg
    // has room to bend without pulling its planted foot off the floor.
    const compression = moving || planting.status()?.active ? -.075 * height : 0;
    // Critically damped compression starts with zero velocity, avoiding a knee
    // snap when transitioning from a straight-legged calibrated stance.
    const omega = 12, decay = Math.exp(-omega * dt), offset = rootOffset - compression;
    const change = (rootVelocity + omega * offset) * dt;
    rootVelocity = (rootVelocity - omega * change) * decay;
    rootOffset = compression + (offset + change) * decay;
    if (Math.abs(rootOffset) < 1e-5 && Math.abs(rootVelocity) < 1e-4) { rootOffset = 0; rootVelocity = 0; }
    const grounded = { ...sample, position: [sample.position[0], sample.position[1] + rootOffset, sample.position[2]] as Vec3 };
    // The filtered speed gates noisy tracking; landing timing also considers
    // current travel so acceleration cannot strand the trailing stance foot.
    const planningVelocity = velocity.clone().normalize().multiplyScalar(Math.max(speed, instantaneousSpeed));
    const planted = planting.update(grounded, dt, moving ? planningVelocity : velocity);
    const step = planting.status();
    for (const side of ['L', 'R']) for (const part of ['thigh', 'shin', 'foot']) {
      const id = `${part}.${side}`;
      const response = step?.swing === side ? .04 * Math.min(1, (1 - step.progress) / .3) : 0;
      if (!response) { joints[id] = unwrapRotation(planted[id], joints[id]); continue; }
      const target = toQuaternion(planted[id]);
      const rotation = toQuaternion(joints[id]).slerp(target, blendRate(dt, response));
      joints[id] = unwrapRotation(fromQuaternion(rotation), joints[id]);
    }
    if (weight < 1e-3) {
      weight = 0;
      for (const id of limbIds) joints[id] = [...rest[id]];
      return;
    }

    const offsets: Record<string, Vec3> = {};
    for (const [side, shift] of [['L', 0], ['R', Math.PI]] as const) {
      const swing = Math.sin(phase + shift);
      offsets[`arm.${side}`] = [18 * swing * direction.z * weight, 0, -10 * swing * direction.x * weight];
      offsets[`forearm.${side}`] = [-12 * Math.max(0, -swing) * weight, 0, 0];
    }
    const interpolation = blendRate(dt, .035);
    for (const id of limbIds) {
      const target = toQuaternion(rest[id]).multiply(toQuaternion(offsets[id]));
      const interpolated = toQuaternion(joints[id]).slerp(target, interpolation);
      joints[id] = unwrapRotation(fromQuaternion(interpolated), joints[id]);
    }
  }

  return { update, rebase, feet: planting.get, rootOffset: () => rootOffset };
}
