import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { assetUrl } from '../core/api';
import { inspectSkybox, type Skybox } from '../core/skybox';

export async function loadSkybox(blob: Blob) {
  const metadata = inspectSkybox(new Uint8Array(await blob.arrayBuffer()));
  const url = URL.createObjectURL(blob);
  try {
    const texture = metadata.format === 'hdr' ? await new HDRLoader().loadAsync(url)
      : metadata.format === 'exr' ? await new EXRLoader().loadAsync(url) : await new THREE.TextureLoader().loadAsync(url);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.colorSpace = metadata.format === 'png' || metadata.format === 'jpeg' ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    return texture;
  } finally { URL.revokeObjectURL(url); }
}

// Three.js filters equirectangular scene environments per renderer. Keeping the
// source texture here also works for captures made by a separate WebGL renderer.
export function createSkyboxController(scene: THREE.Scene, ground: THREE.Object3D, report: (message: string) => void = () => {}) {
  const original = { background: scene.background, fog: scene.fog, environment: scene.environment, ground: ground.visible };
  let settings: Skybox | undefined, requested: string | undefined, texture: THREE.Texture | undefined;
  let generation = 0, disposed = false, failure = '', pending: Promise<void> = Promise.resolve();
  let request: AbortController | undefined;
  function apply() {
    if (!settings || !texture) return;
    scene.background = texture; scene.environment = settings.lighting ? texture : null; scene.fog = null;
    scene.backgroundRotation.set(0, THREE.MathUtils.degToRad(settings.rotation), 0);
    scene.environmentRotation.copy(scene.backgroundRotation);
    scene.backgroundIntensity = settings.brightness; scene.environmentIntensity = settings.brightness;
    ground.visible = settings.showFloor;
  }
  function restore() {
    scene.background = original.background; scene.environment = original.environment; scene.fog = original.fog; ground.visible = original.ground;
    scene.backgroundRotation.set(0, 0, 0); scene.environmentRotation.set(0, 0, 0);
    scene.backgroundIntensity = scene.environmentIntensity = 1;
  }
  function update(next?: Skybox) {
    if (disposed) return;
    settings = next;
    if (requested === next?.assetId) { if (next) apply(); else restore(); return; }
    requested = next?.assetId; const token = ++generation; failure = ''; report('');
    request?.abort(); request = undefined;
    restore(); texture?.dispose(); texture = undefined;
    if (!next) { pending = Promise.resolve(); return; }
    report('Loading skybox…');
    request = new AbortController(); const signal = request.signal;
    pending = (async () => {
      const response = await fetch(assetUrl(next.assetId), { signal });
      if (!response.ok) throw new Error('Skybox asset is missing. Replace or remove it.');
      const blob = await response.blob();
      if (disposed || token !== generation) return;
      const loaded = await loadSkybox(blob);
      if (disposed || token !== generation) { loaded.dispose(); return; }
      texture = loaded; apply(); report('');
    })().catch(error => {
      if (!disposed && token === generation) { failure = error instanceof Error ? error.message : 'Skybox could not load.'; report(failure); }
    });
  }
  function assertReady(next?: Skybox) {
    update(next);
    if (disposed || failure || next && !texture) throw new Error(failure || 'Wait for the skybox to finish loading.');
  }
  return {
    update, assertReady,
    isReady: () => !disposed && !failure && (!settings || !!texture),
    async ready(next?: Skybox) { update(next); const token = generation; await pending; if (token !== generation) throw new Error('The skybox changed during capture preparation. Try again.'); assertReady(next); },
    dispose() { disposed = true; generation++; request?.abort(); restore(); texture?.dispose(); },
  };
}
