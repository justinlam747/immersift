import * as THREE from 'three';
import type { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { loadSpark } from './spark';
import { loadModel, disposeModel } from './modelAsset';
import { assetUrl } from '../core/api';
import { MAX_ENVIRONMENT_SPLATS, type Environment } from '../core/environment';
import type { CameraLens } from '../core/cameraOptics';
import { splatLensSettings } from './cameraOptics';
import { createViewportShading, type RenderMode } from './renderMode';

// Spark sorting is view-specific. Each camera needs its own state even when two
// viewports share a WebGL renderer.
export function createEnvironmentController(scene: THREE.Scene, ground: THREE.Object3D, report: (text: string) => void = () => {}) {
  const root = new THREE.Group(); scene.add(root);
  const renderers = new Map<THREE.WebGLRenderer, Map<THREE.Camera, SparkRenderer>>();
  const shading = createViewportShading();
  const releasing = new Set<Promise<void>>();
  let settings: Environment | undefined, key = '', epoch = 0, disposed = false, loaded = false, error = '';
  let splats: SplatMesh | undefined, collider: THREE.Object3D | undefined;
  const colliderMeshes: THREE.Mesh[] = [];
  let sparkLibrary: Awaited<ReturnType<typeof loadSpark>> | undefined;
  let pending: Promise<void> = Promise.resolve();
  function clear() {
    splats?.dispose(); splats = undefined;
    if (collider) disposeModel(collider); collider = undefined;
    colliderMeshes.length = 0;
    root.clear(); loaded = false;
  }
  function transform() {
    if (!settings) return;
    const [x, y, z] = settings.position, [rx, ry, rz] = settings.rotation;
    const ax = THREE.MathUtils.degToRad(rx), ay = THREE.MathUtils.degToRad(ry), az = THREE.MathUtils.degToRad(rz);
    if (root.position.x !== x || root.position.y !== y || root.position.z !== z || root.rotation.x !== ax || root.rotation.y !== ay || root.rotation.z !== az || root.scale.x !== settings.scale) {
      root.position.set(x, y, z); root.rotation.set(ax, ay, az); root.scale.setScalar(settings.scale); root.updateMatrixWorld(true);
    }
    ground.visible = false; scene.fog = null;
  }
  function update(next?: Environment) {
    if (disposed) return;
    settings = next;
    const nextKey = next ? `${next.assetId}:${next.colliderAssetId ?? ''}` : '';
    if (key === nextKey) { transform(); return; }
    key = nextKey; const token = ++epoch; clear(); error = ''; report('');
    if (!next) { pending = Promise.resolve(); return; }
    transform(); report('Loading filming environment…');
    pending = (async () => {
      const library = await loadSpark();
      if (disposed || token !== epoch) return;
      sparkLibrary = library;
      const { SplatMesh, SplatFileType } = library;
      const mesh = new SplatMesh({ url: assetUrl(next.assetId), fileType: SplatFileType.SPZ, maxSplats: MAX_ENVIRONMENT_SPLATS, lod: false });
      try { await mesh.initialized; } catch (reason) { mesh.dispose(); throw reason; }
      if (disposed || token !== epoch) { mesh.dispose(); return; }
      splats = mesh; mesh.rotation.x = Math.PI; mesh.scale.setScalar(next.metricScale); mesh.position.y = next.groundOffset; root.add(mesh);
      if (next.colliderAssetId) {
        const model = await loadModel(next.colliderAssetId);
        if (disposed || token !== epoch) { disposeModel(model); return; }
        collider = model; collider.rotation.x = Math.PI; collider.scale.setScalar(next.metricScale); collider.position.y = next.groundOffset; collider.visible = false; root.add(collider);
        collider.traverse(child => { if (child instanceof THREE.Mesh) colliderMeshes.push(child); });
      }
      loaded = true; transform(); report('');
    })().catch(reason => { if (token === epoch && !disposed) { error = reason instanceof Error ? reason.message : 'Environment could not load.'; report(error); } });
  }
  function assertReady(next?: Environment) {
    update(next);
    if (disposed || error || next && !loaded) throw new Error(error || 'Wait for the filming environment to load.');
  }
  function rendererFor(renderer: THREE.WebGLRenderer, camera: THREE.Camera, lens?: CameraLens) {
    if (!sparkLibrary) throw new Error('Wait for the filming environment to load.');
    let views = renderers.get(renderer);
    if (!views) { views = new Map(); renderers.set(renderer, views); }
    let spark = views.get(camera);
    if (!spark) { spark = new sparkLibrary.SparkRenderer({ renderer, maxPixelRadius: 256, enableLod: false }); views.set(camera, spark); scene.add(spark); }
    for (const states of renderers.values()) for (const value of states.values()) value.visible = value === spark;
    Object.assign(spark, splatLensSettings(lens));
    return spark;
  }
  function disposeView(spark: SparkRenderer) {
    scene.remove(spark); spark.autoUpdate = false; spark.sortDirty = false;
    clearTimeout(spark.sortTimeoutId); spark.sortTimeoutId = undefined;
    const work = (async () => {
      // Spark's GPU readback and worker sort outlive render(). Do not free their targets early.
      while (spark.sorting) await new Promise(resolve => setTimeout(resolve, 10));
      spark.dispose();
    })();
    releasing.add(work);
    void work.finally(() => releasing.delete(work));
    return work;
  }
  async function releaseView(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    const views = renderers.get(renderer), spark = views?.get(camera);
    if (!spark) return;
    views!.delete(camera);
    if (!views!.size) renderers.delete(renderer);
    await disposeView(spark);
  }
  async function release(renderer: THREE.WebGLRenderer) {
    const views = renderers.get(renderer); if (!views) return;
    renderers.delete(renderer);
    await Promise.all([...views.values()].map(disposeView));
  }
  return {
    update, assertReady,
    usesSplats: (mode: RenderMode = 'rendered') => !!splats && loaded && (mode === 'rendered' || !colliderMeshes.length),
    isReady: () => !disposed && !error && (!settings || loaded),
    async ready(next?: Environment) { update(next); const token = epoch; await pending; if (token !== epoch) throw new Error('Environment changed while loading.'); assertReady(next); },
    assertPrepared(renderer: THREE.WebGLRenderer) {
      if (settings && !renderers.get(renderer)?.size) throw new Error('Prepare the environment before capturing this view.');
    },
    async prepare(renderer: THREE.WebGLRenderer, camera: THREE.Camera, lens?: CameraLens) {
      if (!settings) return;
      assertReady(settings); scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
      await rendererFor(renderer, camera, lens).update({ scene, camera });
    },
    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, lens?: CameraLens, mode: RenderMode = 'rendered') {
      if (settings && loaded && collider && colliderMeshes.length && mode !== 'rendered') {
        const visibility = new Map<THREE.Object3D, boolean>([[collider, collider.visible]]);
        if (splats) visibility.set(splats, splats.visible);
        for (const states of renderers.values()) for (const value of states.values()) visibility.set(value, value.visible);
        try {
          for (const object of visibility.keys()) object.visible = object === collider;
          shading.render(mode, scene, colliderMeshes, () => renderer.render(scene, camera));
        } finally {
          for (const [object, visible] of visibility) object.visible = visible;
        }
        return;
      }
      if (settings && loaded) rendererFor(renderer, camera, lens);
      else for (const states of renderers.values()) for (const value of states.values()) value.visible = false;
      renderer.render(scene, camera);
    },
    release, releaseView,
    placement(ray: THREE.Raycaster) {
      if (collider) { root.updateMatrixWorld(true); const hit = ray.intersectObject(collider, true)[0]; if (hit) return hit.point; }
      root.updateMatrixWorld(true);
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      if (settings) plane.applyMatrix4(root.matrixWorld);
      return ray.ray.intersectPlane(plane, new THREE.Vector3());
    },
    async dispose() { disposed = true; epoch++; scene.remove(root); await Promise.all([...renderers.keys()].map(release)); await Promise.all(releasing); clear(); shading.dispose(); },
  };
}
