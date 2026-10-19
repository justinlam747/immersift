import * as THREE from 'three';
import { CAMERA_ID, fromQuaternion, getSceneCamera, toQuaternion, type Project, type Vec3 } from '../core/project';
import { cameraFollowOffset, cameraLockTarget, cameraPoseAt } from '../core/cameraPose';
import { resolveCameraLock } from '../core/cameraLock';
import { applyCameraLens } from './cameraOptics';
import { createCameraLockGuide } from './cameraLockGuide';
import { shotPlayback } from '../core/shots';

export const SHOT_ASPECT = 16 / 9;
export const SHOT_FOV = 38;
export const MIN_PREVIEW_SCALE = .35;

// Match the on-screen gate to the exported image, independently of panel sizes.
export function cameraFrame(width: number, height: number, aspect = SHOT_ASPECT) {
  const padding = Math.min(16, width * .03), vertical = Math.min(44, height * .1);
  const w = Math.max(1, Math.min(width - padding * 2, (height - vertical * 2) * aspect));
  const h = w / aspect;
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

export function cameraPreviewFrame(width: number, height: number, scale: number, offsetX = 0, offsetY = 0, aspect = SHOT_ASPECT) {
  const frame = cameraFrame(width, height, aspect);
  const previewScale = Math.max(MIN_PREVIEW_SCALE, Math.min(1, scale));
  const previewWidth = frame.width * previewScale, previewHeight = frame.height * previewScale;
  const centeredX = (width - previewWidth) / 2, centeredY = (height - previewHeight) / 2;
  return {
    x: centeredX + Math.max(-centeredX, Math.min(centeredX, offsetX)),
    y: centeredY + Math.max(-centeredY, Math.min(centeredY, offsetY)),
    width: previewWidth,
    height: previewHeight,
  };
}

export function createShotCamera(scene: THREE.Scene, objectId = CAMERA_ID) {
  const camera = new THREE.PerspectiveCamera(SHOT_FOV, SHOT_ASPECT, .05, 60);
  const body = new THREE.Mesh(new THREE.BoxGeometry(.26, .18, .18), new THREE.MeshBasicMaterial({ color: '#b66b40', wireframe: true }));
  body.userData.objectId = objectId;
  const guide = new THREE.PerspectiveCamera(SHOT_FOV, SHOT_ASPECT, .12, .8);
  const helper = new THREE.CameraHelper(guide);
  const color = new THREE.Color('#b66b40');
  helper.setColors(color, color, color, color, color);
  scene.add(camera, body, helper);
  const lockGuide = createCameraLockGuide(scene, objectId);
  function sync(project: Project, time: number) {
    ({ project, time } = shotPlayback(project, time));
    const pose = cameraPoseAt(project, time, objectId);
    if (!pose) { lockGuide.sync(project, time, camera); return; }
    applyCameraLens(camera, pose.lens);
    camera.position.fromArray(pose.position);
    camera.quaternion.copy(toQuaternion(pose.rotation));
    camera.updateMatrixWorld(true);
    lockGuide.sync(project, time, camera);
  }
  function applyLock(project: Project, time: number, targetOverride?: Vec3) {
    ({ project, time } = shotPlayback(project, time));
    const lock = getSceneCamera(project, objectId)?.cameraLock;
    const target = lock && cameraLockTarget(project, time, lock);
    if (lock && target) {
      const pose = resolveCameraLock({ position: camera.position.toArray(), rotation: fromQuaternion(camera.quaternion) }, targetOverride ?? target,
        lock.mode === 'target' ? { ...lock, positionOffset: cameraFollowOffset(project, objectId, lock) } : lock);
      camera.position.fromArray(pose.position);
      camera.quaternion.copy(toQuaternion(pose.rotation)); camera.updateMatrixWorld(true);
    }
    lockGuide.sync(project, time, camera, targetOverride);
  }
  function show(visible: boolean, guideVisible = visible) {
    body.visible = helper.visible = visible;
    lockGuide.show(guideVisible);
    if (!visible) return;
    body.position.copy(camera.position); body.quaternion.copy(camera.quaternion);
    guide.position.copy(camera.position); guide.quaternion.copy(camera.quaternion); guide.updateMatrixWorld(true);
    guide.fov = camera.fov; guide.updateProjectionMatrix(); helper.update();
  }
  show(false);
  return { camera, body, helper, lockGuide, sync, applyLock, show, dispose() { scene.remove(camera, body, helper); body.geometry.dispose(); body.material.dispose(); helper.dispose(); lockGuide.dispose(); } };
}
