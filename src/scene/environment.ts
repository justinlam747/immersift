import * as THREE from 'three';
import type { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { loadSpark } from './spark';
import { loadModel, disposeModel } from './modelAsset';
import { assetUrl } from '../core/api';
import { MAX_ENVIRONMENT_MESH_BYTES, MAX_ENVIRONMENT_SPLATS, type Environment } from '../core/environment';
import type { CameraLens } from '../core/cameraOptics';
import { splatLensSettings } from './cameraOptics';
import { createViewportShading, type RenderMode } from './renderMode';
import type { SurfaceProbe } from '../core/surfaceProbes';

// Spark sorting is view-specific. Each camera needs its own state even when two
// viewports share a WebGL renderer.
export function createEnvironmentController(scene: THREE.Scene, ground: THREE.Object3D, report: (text: string) => void = () => {}, compatibility: { legacySplats?: boolean } = { legacySplats: true }) {
  const root = new THREE.Group(); scene.add(root);
  const renderers = new Map<THREE.WebGLRenderer, Map<THREE.Camera, SparkRenderer>>();
  const shading = createViewportShading();
  const releasing = new Set<Promise<void>>();
  let settings: Environment | undefined, key = '', epoch = 0, disposed = false, loaded = false, error = '';
  let splats: SplatMesh | undefined, visualMesh: THREE.Object3D | undefined, collider: THREE.Object3D | undefined;
  const colliderMeshes: THREE.Mesh[] = [], visualMeshes: THREE.Mesh[] = [];
  let sparkLibrary: Awaited<ReturnType<typeof loadSpark>> | undefined;
  let pending: Promise<void> = Promise.resolve();
  function clear() {
    splats?.dispose(); splats = undefined;
    if (visualMesh) disposeModel(visualMesh); visualMesh = undefined;
    if (collider) disposeModel(collider); collider = undefined;
    colliderMeshes.length = 0; visualMeshes.length = 0;
    for (const states of renderers.values()) for (const spark of states.values()) spark.visible = false;
    root.clear(); loaded = false;
  }
  function transform() {
    if (!settings) return;
    const [x, y, z] = settings.position, [rx, ry, rz] = settings.rotation;
    const ax = THREE.MathUtils.degToRad(rx), ay = THREE.MathUtils.degToRad(ry), az = THREE.MathUtils.degToRad(rz);
    if (root.position.x !== x || root.position.y !== y || root.position.z !== z || root.rotation.x !== ax || root.rotation.y !== ay || root.rotation.z !== az || root.scale.x !== settings.scale) {
      root.position.set(x, y, z); root.rotation.set(ax, ay, az); root.scale.setScalar(settings.scale); root.updateMatrixWorld(true);
    }
    for (const object of [splats, visualMesh, collider]) if (object) {
      object.rotation.x = settings.format === 'glb' ? 0 : Math.PI; object.scale.setScalar(settings.metricScale); object.position.y = settings.groundOffset;
    }
    ground.visible = false; scene.fog = null;
  }
  function update(next?: Environment) {
    if (disposed) return;
    if (next && !compatibility.legacySplats && next.meshAssetId) next = { ...next, renderMode: 'mesh' };
    if (next && !compatibility.legacySplats && !next.meshAssetId) {
      if (key !== `disabled:${next.assetId}`) {
        key = `disabled:${next.assetId}`; epoch++; clear();
        settings = undefined; ground.visible = true;
        error = 'This saved environment uses Gaussian splats. Import a GLB mesh to render a reference.';
        report(error); pending = Promise.resolve();
      }
      return;
    }
    settings = next;
    const meshMode = next?.renderMode === 'mesh';
    const nextKey = next ? `${meshMode ? `mesh:${next.meshAssetId ?? ''}` : `splat:${next.assetId}:${next.format ?? 'spz'}`}:${next.colliderAssetId ?? ''}` : '';
    if (key === nextKey) { transform(); return; }
    key = nextKey; const token = ++epoch; clear(); error = ''; report('');
    if (!next) { pending = Promise.resolve(); return; }
    transform(); report('Loading filming environment…');
    pending = (async () => {
      if (meshMode) {
        await Promise.all([...renderers.keys()].map(release));
        if (disposed || token !== epoch) return;
        if (!next.meshAssetId) throw new Error('Generate an environment mesh before selecting mesh view.');
        const model = await loadModel(next.meshAssetId, false, MAX_ENVIRONMENT_MESH_BYTES);
        if (disposed || token !== epoch) { disposeModel(model); return; }
        visualMesh = model; root.add(model);
        model.traverse(object => { if (object instanceof THREE.Mesh) { object.receiveShadow = true; visualMeshes.push(object); } });
      } else {
        const library = await loadSpark();
        if (disposed || token !== epoch) return;
        sparkLibrary = library;
        const { SplatMesh, SplatFileType } = library;
        const fileType = next.format === 'ply' ? SplatFileType.PLY : next.format === 'splat' ? SplatFileType.SPLAT : SplatFileType.SPZ;
        const mesh = new SplatMesh({ url: assetUrl(next.assetId), fileType, maxSplats: MAX_ENVIRONMENT_SPLATS, lod: false });
        try { await mesh.initialized; } catch (reason) { mesh.dispose(); throw reason; }
        if (disposed || token !== epoch) { mesh.dispose(); return; }
        splats = mesh; root.add(mesh);
      }
      if (next.colliderAssetId) {
        const model = await loadModel(next.colliderAssetId);
        if (disposed || token !== epoch) { disposeModel(model); return; }
        collider = model; collider.visible = false; root.add(collider);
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
  function probe(ray: THREE.Raycaster): SurfaceProbe['hit'] {
    if (disposed || error || settings && !loaded || !ray.ray.origin.toArray().every(Number.isFinite) || !ray.ray.direction.toArray().every(Number.isFinite) || !Number.isFinite(ray.near) || ray.near < 0 || ray.far <= ray.near || ray.ray.direction.lengthSq() < .999 || ray.ray.direction.lengthSq() > 1.001) return null;
    root.updateWorldMatrix(true, true);
    for (const [object, source] of [[collider, 'collider'], [visualMesh, 'mesh'], [splats, 'splat']] as const) {
      if (!object) continue;
      const hits = ray.intersectObject(object, true);
      for (const hit of hits) {
        const distance = hit.point.distanceTo(ray.ray.origin);
        if (!Number.isFinite(distance) || distance < ray.near || distance > ray.far || !hit.point.toArray().every(Number.isFinite)) continue;
        const normal = source !== 'splat' && hit.face?.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
        return { position: hit.point.toArray(), distance, source, approximate: source === 'splat',
          ...(normal && normal.lengthSq() > .999 && normal.toArray().every(Number.isFinite) ? { normal: normal.toArray() } : {}) };
      }
    }
    // A synthetic floor is only meaningful in an ordinary scene. A missed world
    // ray is missing evidence, not proof of a flat surface under the world.
    if (settings) return null;
    const point = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!point) return null;
    const distance = point.distanceTo(ray.ray.origin);
    return distance >= ray.near && distance <= ray.far ? { position: point.toArray(), distance, normal: [0, 1, 0], source: 'ground', approximate: true } : null;
  }
  return {
    update, assertReady, probe,
    usesSplats: (mode: RenderMode = 'rendered') => !!splats && loaded && (mode === 'rendered' || !colliderMeshes.length),
    isReady: () => !disposed && !error && (!settings || loaded),
    async ready(next?: Environment) { update(next); const token = epoch; await pending; if (token !== epoch) throw new Error('Environment changed while loading.'); assertReady(next); },
    assertPrepared(renderer: THREE.WebGLRenderer) {
      if (settings && settings.renderMode !== 'mesh' && !renderers.get(renderer)?.size) throw new Error('Prepare the environment before capturing this view.');
    },
    async prepare(renderer: THREE.WebGLRenderer, camera: THREE.Camera, lens?: CameraLens) {
      if (!settings) return;
      assertReady(settings); scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
      if (splats) await rendererFor(renderer, camera, lens).update({ scene, camera });
    },
    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, lens?: CameraLens, mode: RenderMode = 'rendered') {
      const geometry = visualMesh ?? collider, meshes = visualMesh ? visualMeshes : colliderMeshes;
      if (settings && loaded && geometry && meshes.length && mode !== 'rendered') {
        const visibility = new Map<THREE.Object3D, boolean>([[geometry, geometry.visible]]);
        if (splats) visibility.set(splats, splats.visible);
        for (const states of renderers.values()) for (const value of states.values()) visibility.set(value, value.visible);
        try {
          for (const object of visibility.keys()) object.visible = object === geometry;
          shading.render(mode, scene, meshes, () => renderer.render(scene, camera));
        } finally {
          for (const [object, visible] of visibility) object.visible = visible;
        }
        return;
      }
      if (splats && loaded) rendererFor(renderer, camera, lens);
      else for (const states of renderers.values()) for (const value of states.values()) value.visible = false;
      renderer.render(scene, camera);
    },
    release, releaseView,
    retainViews(renderer: THREE.WebGLRenderer, cameras: ReadonlySet<THREE.Camera>) {
      const views = renderers.get(renderer);
      if (views) for (const camera of views.keys()) if (!cameras.has(camera)) void releaseView(renderer, camera);
    },
    placement(ray: THREE.Raycaster) {
      root.updateMatrixWorld(true);
      const surface = collider ?? visualMesh;
      if (surface) { const hit = ray.intersectObject(surface, true)[0]; if (hit) return hit.point; }
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      if (settings) plane.applyMatrix4(root.matrixWorld);
      return ray.ray.intersectPlane(plane, new THREE.Vector3());
    },
    async dispose() { disposed = true; epoch++; scene.remove(root); await Promise.all([...renderers.keys()].map(release)); await Promise.all(releasing); clear(); shading.dispose(); },
  };
}
