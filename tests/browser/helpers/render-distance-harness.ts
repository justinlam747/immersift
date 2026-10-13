import { PerspectiveCamera } from 'three';

export function observeRenderDistances() {
  const cameras = new Set<PerspectiveCamera>();
  const original = PerspectiveCamera.prototype.updateProjectionMatrix;
  PerspectiveCamera.prototype.updateProjectionMatrix = function () {
    cameras.add(this);
    return original.call(this);
  };
  return { cameras, dispose: () => { PerspectiveCamera.prototype.updateProjectionMatrix = original; } };
}
