import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { z } from 'zod';
import type { ShotCamera, Vec3 } from './project';

const vector = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
export const cameraLockSchema = z.object({
  mode: z.enum(['target', 'orbit']), targetId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), offset: vector,
  positionOffset: vector.optional(),
  yaw: z.boolean(), pitch: z.boolean(), orbitAxis: vector.refine(axis => axis.some(value => Math.abs(value) > 1e-8), 'Choose a nonzero orbit axis.'), showGuide: z.boolean(),
}).strict();
export type CameraLock = z.infer<typeof cameraLockSchema>;

export function makeCameraLock(targetId: string): CameraLock {
  return { mode: 'target', targetId, offset: [0, 1.25, 0], yaw: true, pitch: true, orbitAxis: [0, 1, 0], showGuide: true };
}

/** Character lock follows a fixed offset with free aim; orbit constrains aim. */
export function resolveCameraLock(pose: ShotCamera, target: Vec3, lock: CameraLock): ShotCamera {
  if (lock.mode === 'target') return { ...pose,
    position: lock.positionOffset ? target.map((value, axis) => value + lock.positionOffset![axis]) as Vec3 : [...pose.position],
    rotation: [...pose.rotation] };
  const direction = new Vector3(...target).sub(new Vector3(...pose.position));
  if ((!lock.yaw && !lock.pitch) || direction.lengthSq() < 1e-16) return { ...pose, position: [...pose.position], rotation: [...pose.rotation] };
  const authored = new Quaternion().setFromEuler(new Euler(...pose.rotation.map(MathUtils.degToRad) as Vec3, 'XYZ'));
  const angles = new Euler().setFromQuaternion(authored, 'YXZ');
  const horizontal = Math.hypot(direction.x, direction.z);
  if (lock.yaw && horizontal > 1e-8) angles.y = Math.atan2(-direction.x, -direction.z);
  if (lock.pitch) angles.x = Math.atan2(direction.y, horizontal);
  const rotation = new Euler().setFromQuaternion(new Quaternion().setFromEuler(angles), 'XYZ');
  return { ...pose, position: [...pose.position], rotation: [rotation.x, rotation.y, rotation.z].map(MathUtils.radToDeg) as Vec3 };
}

/** Rotate the camera's world position around an arbitrary world-space axis. */
export function orbitCameraPosition(position: Vec3, target: Vec3, axis: Vec3, angleRadians: number): Vec3 {
  const direction = new Vector3(...axis);
  if (direction.lengthSq() < 1e-16 || !Number.isFinite(angleRadians)) return [...position];
  return new Vector3(...position).sub(new Vector3(...target)).applyAxisAngle(direction.normalize(), angleRadians).add(new Vector3(...target)).toArray();
}
