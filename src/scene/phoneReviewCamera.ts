import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { clipPreview } from '../core/clips';
import { HUMANOID_DIMENSIONS, sample, toQuaternion, type Project, type Vec3 } from '../core/project';
import type { PhoneTake } from '../core/phoneProtocol';
import { applyCameraLens } from './cameraOptics';
import { cameraPoseAt } from '../core/cameraPose';
import { sampleCameraTake } from '../core/cameraTakes';

const cameraBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

// Review owns a separate view. Desktop navigation, camera drafts and another
// selected timeline block cannot replace its recorded pose or optical settings.
export function samplePhoneReviewCamera(camera: PerspectiveCamera, project: Project, take: PhoneTake,
  review: { targetId: string; mode: 'camera' | 'pov'; eyeOffset?: Vec3 }, seek: number) {
  const clip = project.clips?.find(clip => clip.id === take.id && clip.objectId === review.targetId);
  if (!clip) return false;
  const source = clipPreview(project, take.id), time = clip.start + Math.max(0, Math.min(clip.duration, seek));
  const savedTake = review.mode === 'camera' ? project.cameraTakes?.find(value => value.id === clip.cameraTakeId) : undefined;
  const frozen = savedTake && sampleCameraTake(savedTake, seek);
  const pose = !frozen && review.mode === 'camera' ? cameraPoseAt(source, time, review.targetId) : undefined;
  camera.position.fromArray(frozen?.position ?? pose?.position ?? sample(source, 'model', 'position', time, review.targetId));
  if (frozen) camera.quaternion.fromArray(frozen.quaternion);
  else camera.quaternion.copy(toQuaternion(pose?.rotation ?? sample(source, 'model', 'rotation', time, review.targetId)));
  if (review.mode === 'pov') {
    const object = source.objects.find(object => object.id === review.targetId);
    if (!object || object.kind !== 'humanoid') return false;
    const scale = new Vector3(...sample(source, 'model', 'scale', time, review.targetId));
    scale.multiply(new Vector3(...object.dimensions.map((value, axis) => value / HUMANOID_DIMENSIONS[axis]) as Vec3));
    camera.position.add(new Vector3(...review.eyeOffset ?? [0, 1.72, .08])
      .add(new Vector3(...sample(source, 'hips', 'position', time, review.targetId))).multiply(scale).applyQuaternion(camera.quaternion));
    for (const joint of ['hips', 'spine', 'chest', 'neck', 'head']) camera.quaternion.multiply(toQuaternion(sample(source, joint, 'rotation', time, review.targetId)));
    camera.quaternion.multiply(cameraBasis);
    applyCameraLens(camera, undefined, 65);
  } else applyCameraLens(camera, take.lens);
  camera.updateMatrixWorld(true);
  return true;
}
