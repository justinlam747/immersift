import * as THREE from 'three';
import { getSceneCamera, type Project, type Vec3 } from '../core/project';
import { cameraLockTarget } from '../core/cameraPose';

export const CAMERA_LOCK_GUIDE_LAYER = 1;

function circleGeometry() {
  return new THREE.BufferGeometry().setFromPoints(Array.from({ length: 97 }, (_, index) => {
    const angle = index / 96 * Math.PI * 2;
    return new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
  }));
}

/** Editor-only guide geometry. The draggable marker retains world coordinates. */
export function createCameraLockGuide(scene: THREE.Scene, objectId: string) {
  const group = new THREE.Group(); group.name = 'Camera lock guides';
  const target = new THREE.Mesh(new THREE.SphereGeometry(.07, 16, 10), new THREE.MeshBasicMaterial({ color: '#e5933e', depthTest: false }));
  target.userData.cameraLockTargetId = objectId; target.renderOrder = 110;
  const line = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3)),
    new THREE.LineBasicMaterial({ color: '#b66b40', transparent: true, opacity: .8, depthTest: false }));
  line.renderOrder = 100; line.frustumCulled = false;
  const orbit = new THREE.Group();
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicMaterial({ color: '#b66b40', wireframe: true, transparent: true, opacity: .07, depthWrite: false }));
  const ringGeometry = circleGeometry();
  const ringMaterial = new THREE.LineBasicMaterial({ color: '#b66b40', transparent: true, opacity: .2, depthWrite: false });
  const rings = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].map(normal => {
    const ring = new THREE.Line(ringGeometry, ringMaterial);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    return ring;
  });
  const axisMaterial = new THREE.LineBasicMaterial({ color: '#e5933e', transparent: true, opacity: .9, depthTest: false });
  const orbitRing = new THREE.Line(ringGeometry, axisMaterial); orbitRing.renderOrder = 100;
  const axis = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, -1.15), new THREE.Vector3(0, 0, 1.15)]), axisMaterial);
  axis.renderOrder = 100;
  orbit.add(sphere, ...rings, orbitRing, axis); group.add(target, line, orbit);
  group.traverse(object => object.layers.set(CAMERA_LOCK_GUIDE_LAYER)); scene.add(group);
  let editorVisible = false, enabled = false, orbitEnabled = false;
  function visibility() {
    group.visible = target.visible = line.visible = editorVisible && enabled;
    orbit.visible = sphere.visible = orbitRing.visible = axis.visible = editorVisible && enabled && orbitEnabled;
    rings.forEach(ring => { ring.visible = orbit.visible; });
  }
  function sync(project: Project, time: number, camera: THREE.Camera, targetOverride?: Vec3) {
    const lock = getSceneCamera(project, objectId)?.cameraLock;
    const targetPoint = lock && cameraLockTarget(project, time, lock);
    enabled = !!lock && lock.showGuide && !!targetPoint; orbitEnabled = lock?.mode === 'orbit';
    if (lock && targetPoint) {
      const point = new THREE.Vector3(...(targetOverride ?? targetPoint));
      target.position.copy(point); orbit.position.copy(point);
      const position = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      position.setXYZ(0, camera.position.x, camera.position.y, camera.position.z);
      position.setXYZ(1, point.x, point.y, point.z); position.needsUpdate = true;
      line.geometry.computeBoundingSphere();
      orbit.scale.setScalar(Math.max(.01, camera.position.distanceTo(point)));
      const normal = new THREE.Vector3(...lock.orbitAxis).normalize();
      orbitRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      const radial = camera.position.clone().sub(point), radius = Math.max(.01, radial.length()), axial = radial.dot(normal);
      orbitRing.position.copy(normal).multiplyScalar(axial / radius);
      orbitRing.scale.setScalar(Math.sqrt(Math.max(0, radial.lengthSq() - axial * axial)) / radius);
      axis.quaternion.copy(orbitRing.quaternion);
      group.updateMatrixWorld(true);
    }
    visibility();
  }
  function show(visible: boolean) { editorVisible = visible; visibility(); }
  show(false);
  return { group, target, line, orbit, sphere, rings, orbitRing, axis, sync, show, dispose() {
    scene.remove(group);
    target.geometry.dispose(); target.material.dispose(); line.geometry.dispose(); line.material.dispose();
    sphere.geometry.dispose(); sphere.material.dispose(); ringGeometry.dispose(); ringMaterial.dispose(); axis.geometry.dispose(); axisMaterial.dispose();
  } };
}
