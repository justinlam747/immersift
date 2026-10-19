import { Vector3 } from 'three';
import { resolveCameraLock, type CameraLock } from './cameraLock';
import { CAMERA_ID, HUMANOID_DIMENSIONS, cameraLensAt, getSceneCamera, sample, toQuaternion, type Project, type ShotCamera, type Vec3 } from './project';
import type { FrameSampler } from './sceneSampler';
import { shotPlayback } from './shots';

/** Resolve a character-local aim point from the same raw timeline as the rig. */
export function cameraLockTarget(project: Project, time: number, lock: CameraLock, sampler?: FrameSampler): Vec3 | undefined {
  const object = project.objects.find(object => object.id === lock.targetId && object.kind === 'humanoid' && !object.hidden);
  if (!object) return;
  const at: FrameSampler = sampler ?? ((target, channel, objectId) => sample(project, target, channel, time, objectId));
  const scale = at('model', 'scale', object.id);
  const offset = new Vector3(...lock.offset).multiply(new Vector3(...scale.map((value, axis) => value * object.dimensions[axis] / HUMANOID_DIMENSIONS[axis]) as Vec3));
  return offset.applyQuaternion(toQuaternion(at('model', 'rotation', object.id))).add(new Vector3(...at('model', 'position', object.id))).toArray();
}

/** Older locks retain their initial camera-to-character offset. */
export function cameraFollowOffset(project: Project, id: string, lock: CameraLock): Vec3 {
  if (lock.positionOffset) return lock.positionOffset;
  const position = sample(project, 'model', 'position', 0, id), target = cameraLockTarget(project, 0, lock);
  return position.map((value, axis) => value - (target?.[axis] ?? 0)) as Vec3;
}

/** The effective camera pose for preview, capture and export; authored tracks stay raw. */
export function cameraPoseAt(project: Project, time: number, id = CAMERA_ID, override?: ShotCamera, sampler?: FrameSampler): ShotCamera | undefined {
  if (project.shots?.length) {
    const playback = shotPlayback(project, time);
    return cameraPoseAt(playback.project, playback.time, id, override, sampler);
  }
  const camera = getSceneCamera(project, id);
  if (!camera) return;
  const at: FrameSampler = sampler ?? ((target, channel, objectId) => sample(project, target, channel, time, objectId));
  const lens = override?.lens ?? cameraLensAt(project, time, id);
  const pose: ShotCamera = { position: override?.position ?? at('model', 'position', id), rotation: override?.rotation ?? at('model', 'rotation', id),
    ...(lens ? { lens } : {}) };
  const target = camera.cameraLock && cameraLockTarget(project, time, camera.cameraLock, at);
  const lock = camera.cameraLock;
  return target && lock ? resolveCameraLock(pose, target, lock.mode === 'target' ? { ...lock, positionOffset: cameraFollowOffset(project, id, lock) } : lock) : pose;
}
