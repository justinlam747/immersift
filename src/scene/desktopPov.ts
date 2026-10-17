import { Euler, Quaternion, Vector3 } from 'three';
import { gazeAngles } from '../core/phoneLook';
import type { PovSample } from '../core/phonePov';
import { createPovWalk, defaultLocomotionSettings, type LocomotionSettings } from '../core/phoneWalk';
import { BONES, fromQuaternion, toQuaternion, type Vec3 } from '../core/project';

export interface DesktopPovAnchor {
  objectId: string;
  position: Vec3;
  rotation: Vec3;
  joints: Record<string, Vec3>;
  scale: Vec3;
  eyeOffset?: Vec3;
  time?: number;
  locomotion?: LocomotionSettings;
}
export interface DesktopPovInput {
  forward?: number;
  right?: number;
  /** Look rates in radians/second; positive yaw turns left, positive pitch looks up. */
  turn?: number;
  look?: number;
  sprint?: boolean;
  enabled?: boolean;
}
export type DesktopPovSample = PovSample & { objectId: string; scale: Vec3; joints: Record<string, Vec3> };

const up = new Vector3(0, 1, 0);
const cameraBasis = new Quaternion().setFromAxisAngle(up, Math.PI);
const maxPitch = 50 * Math.PI / 180, maxHeadYaw = 60 * Math.PI / 180;
const shortest = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const finite = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? value : 0;
const axis = (value: number | undefined) => Math.max(-1, Math.min(1, finite(value)));
function parentRotation(joints: Record<string, Vec3>) {
  const parent = new Quaternion();
  for (const id of ['hips', 'spine', 'chest', 'neck']) parent.multiply(toQuaternion(joints[id]));
  return parent;
}

/** A transient exploration pose. The caller owns focus, phone authority and project changes. */
export function createDesktopPov() {
  let anchor: DesktopPovAnchor | undefined, walk: ReturnType<typeof createPovWalk> | undefined;
  let performance: DesktopPovSample | undefined;
  let position = new Vector3(), initialBody = new Quaternion(), eye = new Vector3();
  let time = 0, viewHeading = 0, pitch = 0, bodyHeading = 0, initialHeading = 0;
  let pendingYaw = 0, pendingPitch = 0;

  function sample(joints: Record<string, Vec3>, travelDirection: 1 | -1 = 1): DesktopPovSample {
    const body = new Quaternion().setFromAxisAngle(up, bodyHeading - initialHeading).multiply(initialBody);
    const view = new Quaternion().setFromEuler(new Euler(pitch, viewHeading, 0, 'YXZ'));
    const head = body.clone().multiply(parentRotation(joints)).invert().multiply(view).multiply(cameraBasis.clone().invert()).normalize();
    const hipsOffset = walk!.hipsOffset();
    // Locomotion may swing arms, but offline exploration preserves the authored wrists and fingers.
    for (const id of ['hand.L', 'hand.R']) joints[id] = [...anchor!.joints[id]];
    joints.head = fromQuaternion(head);
    return { objectId: anchor!.objectId, scale: [...anchor!.scale], time, position: position.toArray() as Vec3,
      quaternion: body.toArray(), headQuaternion: head.toArray(), headRotation: [...joints.head],
      bodyHeadingOffset: bodyHeading - viewHeading, viewHeading, phoneAngles: { heading: viewHeading, pitch, roll: 0 },
      travelDirection, joints, hipsOffset,
      view: { time, position: eye.clone().add(new Vector3(...hipsOffset)).multiply(new Vector3(...anchor!.scale))
        .applyQuaternion(body).add(position).toArray() as Vec3, quaternion: view.toArray() } };
  }
  return {
    activate(value: DesktopPovAnchor): DesktopPovSample {
      if (!value.objectId || ![...value.position, ...value.rotation, ...value.scale, ...(value.eyeOffset ?? []), ...Object.values(value.joints).flat()].every(Number.isFinite)
        || value.scale.some(component => component <= 0) || value.time !== undefined && !Number.isFinite(value.time)) throw new Error('Invalid desktop POV starting pose.');
      anchor = structuredClone(value);
      anchor.joints = { ...Object.fromEntries(BONES.map(bone => [bone.id, [...bone.rest] as Vec3])), ...anchor.joints };
      position = new Vector3(...anchor.position); initialBody = toQuaternion(anchor.rotation);
      eye = new Vector3(...(anchor.eyeOffset ?? [0, 1.72, .08]));
      const angles = gazeAngles(initialBody.clone().multiply(parentRotation(anchor.joints)).multiply(toQuaternion(anchor.joints.head)).multiply(cameraBasis));
      viewHeading = angles.heading; pitch = Math.max(-maxPitch, Math.min(maxPitch, angles.pitch));
      initialHeading = gazeAngles(initialBody.clone().multiply(cameraBasis)).heading - Math.PI;
      bodyHeading = initialHeading; pendingYaw = pendingPitch = 0; time = anchor.time ?? 0;
      walk = createPovWalk(anchor.joints, anchor.scale, anchor.locomotion ?? defaultLocomotionSettings);
      performance = sample(structuredClone(anchor.joints));
      return performance;
    },
    step(deltaSeconds: number, input: DesktopPovInput = {}): DesktopPovSample | undefined {
      if (!anchor || !walk || !performance) return undefined;
      if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return performance;
      if (input.enabled === false) { pendingYaw = pendingPitch = 0; return performance; }
      // A resumed tab must not turn a background interval into a long stride.
      const dt = Math.min(.1, deltaSeconds);
      time += dt;
      viewHeading += pendingYaw + finite(input.turn) * dt;
      pitch = Math.max(-maxPitch, Math.min(maxPitch, pitch + pendingPitch + finite(input.look) * dt));
      pendingYaw = pendingPitch = 0;
      const forward = axis(input.forward), right = axis(input.right), length = Math.max(1, Math.hypot(forward, right));
      const speed = (input.sprint ? 3.8 : 1.2) * anchor.scale[1];
      position.x += (-Math.sin(viewHeading) * forward + Math.cos(viewHeading) * right) * speed * dt / length;
      position.z += (-Math.cos(viewHeading) * forward - Math.sin(viewHeading) * right) * speed * dt / length;
      const moving = Math.hypot(forward, right) > 0;
      const difference = shortest(viewHeading - Math.PI - bodyHeading);
      bodyHeading += difference * -Math.expm1(-dt / (moving ? .18 : .28));
      // The torso takes the remainder of large turns instead of twisting the neck.
      const remaining = shortest(viewHeading - Math.PI - bodyHeading);
      bodyHeading += remaining - Math.max(-maxHeadYaw, Math.min(maxHeadYaw, remaining));
      const direction = forward < 0 ? -1 : 1;
      const joints = walk.advance(dt, speed * Math.min(1, Math.hypot(forward, right)), direction);
      performance = sample(joints, direction);
      return performance;
    },
    aim(yawRadians: number, pitchRadians: number) { pendingYaw += finite(yawRadians); pendingPitch += finite(pitchRadians); },
    release() { pendingYaw = pendingPitch = 0; },
    pose() { return performance; },
    status() { return { ...(walk?.status() ?? { mode: 'idle' as const, speed: 0, phase: 0 }), objectId: anchor?.objectId }; },
    reset() { anchor = undefined; walk = undefined; performance = undefined; pendingYaw = pendingPitch = 0; },
  };
}
