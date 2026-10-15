import { describe, expect, it, vi } from 'vitest';
import { Camera, Scene, Vector3 } from 'three';
import { makeCameraLock } from '../src/core/cameraLock';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeProject, putKey, type Project } from '../src/core/project';
import { CAMERA_LOCK_GUIDE_LAYER, createCameraLockGuide } from '../src/scene/cameraLockGuide';
import { createShotCamera } from '../src/scene/shotCamera';

function lockedProject(): Project {
  return { ...makeProject(), camera: { ...makeCamera(), position: [4, 2, 7], rotation: [0, 0, 0], cameraLock: makeCameraLock(HUMANOID_ID) } };
}

describe('editor camera lock guides', () => {
  it('links the current camera to a world-space marker without double-applying the target transform', () => {
    const project = lockedProject();
    project.objects[0].position = [1, 0, 2]; project.objects[0].globalPosition = [3, 0, -1];
    const scene = new Scene(), camera = new Camera(), guide = createCameraLockGuide(scene, CAMERA_ID);
    camera.position.set(9, 3, 5);
    try {
      guide.sync(project, 0, camera); guide.show(true);
      expect(guide.group.position.toArray()).toEqual([0, 0, 0]);
      expect(guide.target.position.toArray()).toEqual([4, 1.25, 1]);
      expect(guide.target.getWorldPosition(new Vector3()).toArray()).toEqual([4, 1.25, 1]);
      expect(guide.target.userData.cameraLockTargetId).toBe(CAMERA_ID);
      expect(Array.from(guide.line.geometry.getAttribute('position').array)).toEqual([9, 3, 5, 4, 1.25, 1]);
      expect(guide.target.visible).toBe(true); expect(guide.line.visible).toBe(true);
      expect(guide.orbit.visible).toBe(false);
    } finally { guide.dispose(); }
  });

  it('shows a sphere at camera distance and highlights a custom world orbit axis', () => {
    const project = lockedProject();
    project.camera!.cameraLock = { ...project.camera!.cameraLock!, mode: 'orbit', orbitAxis: [1, 2, 3] };
    const guide = createCameraLockGuide(new Scene(), CAMERA_ID), camera = new Camera();
    camera.position.set(0, 1.25, 5);
    try {
      guide.sync(project, 0, camera); guide.show(true);
      expect(guide.orbit.visible).toBe(true);
      expect(guide.orbit.scale.toArray()).toEqual([5, 5, 5]);
      expect(guide.sphere.getWorldScale(new Vector3()).toArray()).toEqual([5, 5, 5]);
      expect(guide.orbit.position.toArray()).toEqual([0, 1.25, 0]);
      const normal = new Vector3(0, 0, 1).applyQuaternion(guide.orbitRing.quaternion);
      expect(normal.distanceTo(new Vector3(1, 2, 3).normalize())).toBeLessThan(1e-10);
      expect(guide.axis.quaternion.equals(guide.orbitRing.quaternion)).toBe(true);
      expect(guide.rings).toHaveLength(3);
      for (const ring of guide.rings) expect(ring.visible).toBe(true);
    } finally { guide.dispose(); }
  });

  it('requires a visible view, guide preference and existing humanoid target', () => {
    const project = lockedProject(), camera = new Camera(), guide = createCameraLockGuide(new Scene(), CAMERA_ID);
    try {
      guide.sync(project, 0, camera); expect(guide.target.visible).toBe(false);
      guide.show(true); expect(guide.target.visible).toBe(true);
      guide.show(false); expect(guide.group.visible).toBe(false); expect(guide.line.visible).toBe(false);
      guide.show(true);
      project.camera!.cameraLock!.showGuide = false; guide.sync(project, 0, camera); expect(guide.target.visible).toBe(false);
      project.camera!.cameraLock!.showGuide = true;
      project.objects[0].hidden = true; guide.sync(project, 0, camera); expect(guide.target.visible).toBe(false);
      project.objects[0].hidden = false;
      guide.sync(project, 0, camera); expect(guide.target.visible).toBe(true);
      project.objects = []; guide.sync(project, 0, camera); expect(guide.group.visible).toBe(false);
      project.camera = undefined; guide.sync(project, 0, camera); expect(guide.target.visible).toBe(false);
    } finally { guide.dispose(); }
  });

  it('draws the selected orbit circle through the camera at its actual axial height', () => {
    const project = lockedProject(), camera = new Camera(), guide = createCameraLockGuide(new Scene(), CAMERA_ID);
    project.camera!.cameraLock = { ...project.camera!.cameraLock!, mode: 'orbit' };
    camera.position.set(3, 4, 5);
    try {
      for (const axis of [[0, 1, 0], [1, 2, 3]] as [number, number, number][]) {
        project.camera!.cameraLock!.orbitAxis = axis;
        guide.sync(project, 0, camera); guide.show(true);
        const center = guide.orbitRing.getWorldPosition(new Vector3()), normal = new Vector3(...axis).normalize();
        const radial = camera.position.clone().sub(center);
        expect(Math.abs(radial.dot(normal))).toBeLessThan(1e-10);
        expect(guide.orbitRing.getWorldScale(new Vector3()).x).toBeCloseTo(radial.length(), 10);
      }
      camera.position.set(0, 5, 0); project.camera!.cameraLock!.orbitAxis = [0, 1, 0]; guide.sync(project, 0, camera);
      expect(guide.orbitRing.scale.x).toBe(0);
      expect(guide.orbitRing.getWorldPosition(new Vector3()).toArray()).toEqual(camera.position.toArray());
    } finally { guide.dispose(); }
  });

  it('isolates every guide to the editor layer and releases shared geometry and materials once', () => {
    const scene = new Scene(), guide = createCameraLockGuide(scene, CAMERA_ID);
    const geometries = [guide.target.geometry, guide.line.geometry, guide.sphere.geometry, guide.rings[0].geometry, guide.axis.geometry];
    const materials = [guide.target.material, guide.line.material, guide.sphere.material, guide.rings[0].material, guide.axis.material];
    const disposals = [...geometries, ...materials].map(resource => vi.spyOn(resource, 'dispose'));
    guide.group.traverse(object => { expect(object.layers.mask).toBe(1 << CAMERA_LOCK_GUIDE_LAYER); });
    expect(new Camera().layers.test(guide.target.layers)).toBe(false);
    guide.dispose();
    expect(scene.children).toHaveLength(0);
    disposals.forEach(dispose => { expect(dispose).toHaveBeenCalledTimes(1); });
  });
});

describe('locked shot camera rendering', () => {
  it('samples target animation and uses the same effective pose in the camera and its guide', () => {
    const project = putKey(putKey(lockedProject(), 'model', 'position', 0, [0, 0, 0], 'linear', undefined, HUMANOID_ID),
      'model', 'position', 2, [2, 0, 0], 'linear', undefined, HUMANOID_ID);
    const scene = new Scene(), view = createShotCamera(scene);
    try {
      view.sync(project, 1); view.show(true);
      const target = new Vector3(1, 1.25, 0);
      expect(view.camera.position.toArray()).toEqual([5, 2, 7]);
      expect(view.camera.getWorldDirection(new Vector3()).distanceTo(new Vector3(0, 0, -1))).toBeLessThan(1e-10);
      expect(view.lockGuide.target.position.toArray()).toEqual(target.toArray());
      expect(view.body.quaternion.equals(view.camera.quaternion)).toBe(true);
      expect(view.camera.layers.mask).toBe(1);
    } finally { view.dispose(); }
    expect(scene.children).toHaveLength(0);
  });

  it('applies the lock after live camera movement and accepts a dragged world-space aim point', () => {
    const project = lockedProject(), view = createShotCamera(new Scene());
    project.camera!.cameraLock!.mode = 'orbit';
    try {
      view.sync(project, 0); view.show(true);
      view.camera.position.set(-2, 4, 3); view.camera.quaternion.identity();
      const target = new Vector3(2, 3, -1);
      view.applyLock(project, 0, target.toArray());
      expect(view.camera.position.toArray()).toEqual([-2, 4, 3]);
      expect(view.camera.getWorldDirection(new Vector3()).distanceTo(target.clone().sub(view.camera.position).normalize())).toBeLessThan(1e-10);
      expect(view.lockGuide.target.position.toArray()).toEqual([2, 3, -1]);
      expect(view.lockGuide.target.getWorldPosition(new Vector3()).toArray()).toEqual([2, 3, -1]);
      expect(Array.from(view.lockGuide.line.geometry.getAttribute('position').array)).toEqual([-2, 4, 3, 2, 3, -1]);
      view.show(false); expect(view.lockGuide.target.visible).toBe(false);
      expect(view.body.visible).toBe(false); expect(view.helper.visible).toBe(false);
    } finally { view.dispose(); }
  });

  it('keeps editor guides visible while hiding a live camera body and updates them after phone movement', () => {
    const project = lockedProject(), view = createShotCamera(new Scene());
    project.camera!.cameraLock!.mode = 'orbit';
    const authored = structuredClone(project.camera);
    try {
      view.sync(project, 0); view.show(false, true);
      expect(view.body.visible).toBe(false); expect(view.helper.visible).toBe(false);
      expect(view.lockGuide.group.visible).toBe(true); expect(view.lockGuide.target.visible).toBe(true);
      view.camera.position.set(-3, 5, 2); view.camera.quaternion.identity();
      const liveTarget = new Vector3(1, 2, -2);
      view.applyLock(project, 0, liveTarget.toArray());
      expect(view.camera.getWorldDirection(new Vector3()).distanceTo(liveTarget.clone().sub(view.camera.position).normalize())).toBeLessThan(1e-10);
      expect(view.lockGuide.target.getWorldPosition(new Vector3()).toArray()).toEqual([1, 2, -2]);
      expect(Array.from(view.lockGuide.line.geometry.getAttribute('position').array)).toEqual([-3, 5, 2, 1, 2, -2]);
      expect(view.lockGuide.sphere.getWorldScale(new Vector3()).x).toBeCloseTo(view.camera.position.distanceTo(liveTarget));
      expect(view.lockGuide.orbit.visible).toBe(true); expect(view.body.visible).toBe(false);
      expect(view.camera.layers.test(view.lockGuide.target.layers)).toBe(false);
      expect(project.camera).toEqual(authored);
      view.show(false); expect(view.lockGuide.group.visible).toBe(false);
    } finally { view.dispose(); }
  });
});
