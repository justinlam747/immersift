import type { PerspectiveCamera } from 'three';

export function applyRenderDistance(camera: PerspectiveCamera, distance: number) {
  if (camera.far === distance) return;
  camera.far = distance;
  camera.updateProjectionMatrix();
}
