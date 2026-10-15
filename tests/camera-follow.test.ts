import { afterEach, expect, it } from 'vitest';
import { PerspectiveCamera, Scene } from 'three';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeObject, makeProject, parseProject, putKey, sample, toQuaternion, type Vec3 } from '../src/core/project';
import { makeCameraLock } from '../src/core/cameraLock';
import { cameraLockTarget, cameraPoseAt } from '../src/core/cameraPose';
import { studio } from '../src/core/store';
import { createShotCamera } from '../src/scene/shotCamera';
import { sampleGuideScene } from '../src/scene/guideScene';
import { sampleCameraTake } from '../src/core/cameraTakes';
import { applyDirectorActions } from '../src/core/director';

function movingProject() {
  let project = { ...makeProject(), camera: { ...makeCamera(), position: [0, 2, 5] as Vec3, rotation: [8, 15, 3] as Vec3 } };
  return putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [4, 1, -2], 'linear');
}
afterEach(() => { studio.end(); studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false }); });

it('follows translation at a fixed offset while preserving authored and phone orientation', () => {
  const project = movingProject(); project.camera!.cameraLock = makeCameraLock(HUMANOID_ID);
  const start = cameraPoseAt(project, 0)!;
  for (const time of [0, .5, 1, 2]) {
    const pose = cameraPoseAt(project, time)!, target = cameraLockTarget(project, time, project.camera!.cameraLock!)!;
    expect(pose.position).toEqual(start.position.map((value, axis) => value + sample(project, 'model', 'position', time)[axis]));
    expect(pose.rotation).toEqual(start.rotation);
    expect(Math.hypot(...pose.position.map((value, axis) => value - target[axis]))).toBeCloseTo(Math.hypot(0, .75, 5));
    const override = cameraPoseAt(project, time, CAMERA_ID, { position: [100, 100, 100], rotation: [20, 80, 12] })!;
    expect(override.position).toEqual(pose.position); expect(override.rotation).toEqual([20, 80, 12]);
  }
});

it('anchors at the current playhead, saves offsets, and releases without jumping', () => {
  studio.openProject(movingProject()); studio.seek(1);
  const before = cameraPoseAt(studio.get().project, 1)!;
  studio.setCameraLock(CAMERA_ID, makeCameraLock(HUMANOID_ID));
  const locked = studio.get().project;
  expect(cameraPoseAt(locked, 1)).toEqual(before);
  expect(parseProject(JSON.stringify(locked))).toEqual(locked);
  const history = studio.get().undoCount; studio.setCameraLock(CAMERA_ID, makeCameraLock(HUMANOID_ID));
  expect(studio.get().undoCount).toBe(history);
  studio.seek(2); const followed = cameraPoseAt(locked, 2)!;
  expect(followed.position).toEqual([2, 2.5, 4]);
  studio.cameraPose({ position: [99, 99, 99], rotation: [12, 80, 5] });
  expect(cameraPoseAt(studio.get().project, 2)!.position).toEqual(followed.position);
  expect(cameraPoseAt(studio.get().project, 2)!.rotation).toEqual([12, 80, 5]);
  studio.setCameraLock(CAMERA_ID, undefined);
  expect(cameraPoseAt(studio.get().project, 2)!.position).toEqual(followed.position);
  expect(cameraPoseAt(studio.get().project, 2)!.rotation).toEqual([12, 80, 5]);
  studio.undo(); expect(studio.get().project.camera!.cameraLock).toBeDefined();
});

it('uses the sampled initial framing for older locks with camera position keys', () => {
  const project = putKey(movingProject(), 'model', 'position', 0, [7, 3, 8], 'linear', undefined, CAMERA_ID);
  project.camera!.cameraLock = makeCameraLock(HUMANOID_ID);
  expect(cameraPoseAt(project, 0)!.position).toEqual([7, 3, 8]);
  expect(cameraPoseAt(project, 2)!.position).toEqual([11, 4, 6]);
});

it('follows the live rendered character without accumulating movement on repeated frames', () => {
  studio.openProject(movingProject()); studio.setCameraLock(CAMERA_ID, makeCameraLock(HUMANOID_ID));
  const project = studio.get().project, view = createShotCamera(new Scene());
  try {
    view.sync(project, 0);
    for (let frame = 0; frame < 4; frame++) {
      view.applyLock(project, 0, [3, 2.25, -1]);
      expect(view.camera.position.toArray()).toEqual([3, 3, 4]);
      expect(view.camera.quaternion.angleTo(toQuaternion(project.camera!.rotation))).toBeLessThan(1e-7);
    }
    const camera = new PerspectiveCamera(); sampleGuideScene(project, 2, { models: new Map(), props: new Map() }, camera);
    expect(camera.position.toArray()).toEqual(cameraPoseAt(project, 2)!.position);
  } finally { view.dispose(); }
});

it('bakes follow positions into takes and keeps framing when the target is deleted', () => {
  studio.openProject(movingProject()); studio.setCameraLock(CAMERA_ID, makeCameraLock(HUMANOID_ID));
  const id = studio.saveCurrentCameraTake(), project = studio.get().project, expected = cameraPoseAt(project, 2)!;
  expect(sampleCameraTake(project.cameraTakes!.find(take => take.id === id)!, 2).position).toEqual(expected.position);
  const deleted = applyDirectorActions(project, [{ kind: 'delete_object', objectId: HUMANOID_ID }], {}, false, {}, 2);
  expect(cameraPoseAt(deleted, 2)!.position).toEqual(expected.position);
  studio.seek(2); studio.removeObject(HUMANOID_ID);
  expect(cameraPoseAt(studio.get().project, 2)!.position).toEqual(expected.position);
});

it('retargets a follow lock without jumping or carrying the previous character offset', () => {
  const project = movingProject(), other = { ...makeObject('humanoid'), id: 'other', position: [10, 0, 0] as Vec3 };
  project.objects.push(other); studio.openProject(project); studio.setCameraLock(CAMERA_ID, makeCameraLock(HUMANOID_ID)); studio.seek(2);
  const before = cameraPoseAt(studio.get().project, 2)!;
  studio.setCameraLock(CAMERA_ID, { ...studio.get().project.camera!.cameraLock!, targetId: other.id });
  expect(cameraPoseAt(studio.get().project, 2)).toEqual(before);
});
