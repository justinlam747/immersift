import { Quaternion } from 'three';
import { z } from 'zod';
import { BONES, fromQuaternion, toQuaternion, unwrapRotation, type Vec3 } from './project';
import type { MotionSample } from './phoneMotion';
import library from './locomotionClips.json';

export const locomotionModes = ['idle', 'walk', 'jog', 'run'] as const;
export type LocomotionMode = typeof locomotionModes[number];
export type LocomotionOverride = 'auto' | LocomotionMode;
const multiplier = z.number().finite().min(.25).max(2);
export const locomotionSettingsSchema = z.object({
  idleThreshold: z.number().finite().min(.03).max(.5),
  jogThreshold: z.number().finite().min(.3).max(4),
  runThreshold: z.number().finite().min(.6).max(8),
  stride: z.number().finite().min(.4).max(1.4),
  playback: z.object({ idle: multiplier, walk: multiplier, jog: multiplier, run: multiplier }),
}).refine(value => value.idleThreshold + .1 < value.jogThreshold && value.jogThreshold + .2 < value.runThreshold);
export type LocomotionSettings = z.infer<typeof locomotionSettingsSchema>;
export const defaultLocomotionSettings: LocomotionSettings = {
  idleThreshold: .08, jogThreshold: 1.8, runThreshold: 3.3, stride: .85,
  playback: { idle: 1, walk: 1, jog: 1, run: 1 },
};
const referenceSpeed = { idle: 0, walk: 1.1, jog: 2.4, run: 4.2 };
const cloneJoints = (joints: Record<string, Vec3>) => Object.fromEntries(Object.entries(joints).map(([id, rotation]) => [id, [...rotation] as Vec3]));
const rate = (dt: number, seconds: number) => -Math.expm1(-dt / seconds);

/** Authored full-body clips; the caller owns root movement and head steering. */
export function createPovWalk(baseline: Record<string, Vec3>, scale: Vec3 = [1, 1, 1], options = defaultLocomotionSettings) {
  const rest = cloneJoints({ ...Object.fromEntries(BONES.map(bone => [bone.id, bone.rest])), ...baseline });
  const joints = cloneJoints(rest), height = Math.max(.1, Math.abs(scale[1]));
  let settings = structuredClone(options), previous: { time: number; x: number; z: number } | undefined;
  let phase = 0, idlePhase = 0, speed = 0, mode: LocomotionMode = 'idle';
  const hipsOffset: Vec3 = [0, 0, 0];
  const neutral = BONES.map(bone => toQuaternion(bone.rest).invert());
  const restQuaternions = BONES.map(bone => toQuaternion(rest[bone.id]));
  const frameA = new Quaternion(), frameB = new Quaternion(), target = new Quaternion();

  function rebase(sample: MotionSample) { previous = { time: sample.time, x: sample.position[0], z: sample.position[2] }; speed = 0; }
  function selectMode(): LocomotionMode {
    const hysteresis = .08;
    if (speed < settings.idleThreshold * (mode === 'idle' ? 1.2 : .8)) return 'idle';
    if (speed >= settings.runThreshold + (mode === 'run' ? -hysteresis : hysteresis)) return 'run';
    if (speed >= settings.jogThreshold + (mode === 'jog' || mode === 'run' ? -hysteresis : hysteresis)) return 'jog';
    return 'walk';
  }
  function advance(deltaSeconds: number, movementSpeed: number, direction: 1 | -1 = 1, override: LocomotionOverride = 'auto') {
    if (!Number.isFinite(deltaSeconds) || !Number.isFinite(movementSpeed) || deltaSeconds <= 0) return cloneJoints(joints);
    const dt = Math.min(.35, deltaSeconds), steps = Math.max(1, Math.ceil(dt * 60 - 1e-7));
    const interval = dt / steps, speedTarget = Math.max(0, movementSpeed) / height;
    const speedBlend = rate(interval, .12), poseBlend = rate(interval, .09);
    for (let step = 0; step < steps; step++) {
      speed += (speedTarget - speed) * speedBlend;
      mode = override === 'auto' ? selectMode() : override;
      idlePhase = (idlePhase + interval * settings.playback.idle / library.clips.idle.duration) % 1;
      const clip = library.clips[mode];
      const pace = mode === 'idle' ? 1 : Math.max(.65, Math.min(1.6, speed / (referenceSpeed[mode] * settings.stride)));
      if (mode !== 'idle') phase = (phase + interval * direction * pace * settings.playback[mode] / clip.duration + 1) % 1;
      const at = (mode === 'idle' ? idlePhase : phase) * (clip.frames.length - 1), index = Math.floor(at), alpha = at - index;
      // Shorten slow steps while retaining a regular cadence.
      const amplitude = mode === 'idle' ? 1 : settings.stride * Math.min(1, Math.max(.15, speed / (.75 * referenceSpeed[mode])));
      for (let axis = 0; axis < 3; axis++) {
        const a = clip.offsets[index][axis], b = clip.offsets[Math.min(index + 1, clip.offsets.length - 1)][axis];
        hipsOffset[axis] += ((a + (b - a) * alpha) * amplitude - hipsOffset[axis]) * poseBlend;
      }
      for (let bone = 0; bone < BONES.length; bone++) {
        const id = BONES[bone].id;
        if (id === 'head') continue;
        frameA.fromArray(clip.frames[index][bone]); frameB.fromArray(clip.frames[Math.min(index + 1, clip.frames.length - 1)][bone]);
        const delta = frameA.slerp(frameB, alpha).multiply(neutral[bone]);
        target.identity().slerp(delta, amplitude).multiply(restQuaternions[bone]);
        joints[id] = unwrapRotation(fromQuaternion(toQuaternion(joints[id]).slerp(target, poseBlend)), joints[id]);
      }
    }
    return cloneJoints(joints);
  }
  function update(sample: MotionSample, travelDirection: 1 | -1 = 1) {
    if (!Number.isFinite(sample.time) || ![...sample.position, ...sample.quaternion].every(Number.isFinite)) return cloneJoints(joints);
    if (!previous) { rebase(sample); return cloneJoints(joints); }
    const dt = sample.time - previous.time;
    if (dt <= 0) return cloneJoints(joints);
    if (dt > .35) { rebase(sample); return cloneJoints(joints); }
    const distance = Math.hypot(sample.position[0] - previous.x, sample.position[2] - previous.z);
    previous = { time: sample.time, x: sample.position[0], z: sample.position[2] };
    return advance(dt, distance / dt, travelDirection);
  }
  return { update, advance, rebase, hipsOffset: () => [...hipsOffset] as Vec3, status: () => ({ mode, speed, phase }), configure(value: LocomotionSettings) {
    const result = locomotionSettingsSchema.safeParse(value);
    if (!result.success) return false;
    settings = result.data; return true;
  } };
}
