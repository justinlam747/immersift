import { beforeEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { environmentSchema, MAX_ENVIRONMENT_MESH_BYTES } from '../src/core/environment';

vi.mock('../src/scene/spark', () => ({ loadSpark: vi.fn() }));
vi.mock('../src/scene/modelAsset', () => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
import { loadSpark } from '../src/scene/spark';
import { loadModel, disposeModel } from '../src/scene/modelAsset';
import { createEnvironmentController } from '../src/scene/environment';

const settings = environmentSchema.parse({ assetId: 'splat', meshAssetId: 'textured-mesh', renderMode: 'mesh', name: 'Workshop',
  position: [0, 1, 0], rotation: [0, 0, 0], scale: 2, metricScale: 2, groundOffset: 3,
  provenance: { name: 'Workshop', prompt: 'Workshop', quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
const splats: Splat[] = [], sparks: Spark[] = [];
class Splat extends THREE.Group { initialized = Promise.resolve(); dispose = vi.fn(); constructor() { super(); splats.push(this); } }
class Spark extends THREE.Group {
  autoUpdate = true; sortDirty = false; sorting = false; sortTimeoutId = undefined;
  update = vi.fn(); dispose = vi.fn();
  constructor() { super(); sparks.push(this); }
}
const library = { SplatMesh: Splat, SparkRenderer: Spark, SplatFileType: { SPZ: 'spz' } } as unknown as Awaited<ReturnType<typeof loadSpark>>;
function model() { const root = new THREE.Group(); root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial())); return root; }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }

beforeEach(() => {
  vi.mocked(loadSpark).mockReset().mockResolvedValue(library);
  vi.mocked(loadModel).mockReset().mockImplementation(async () => model());
  vi.mocked(disposeModel).mockReset(); splats.length = 0; sparks.length = 0;
});

it('renders textured mesh views without importing Spark and aligns raw coordinates with the environment', async () => {
  const scene = new THREE.Scene(), ground = new THREE.Group(), controller = createEnvironmentController(scene, ground);
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer, camera = new THREE.PerspectiveCamera();
  await controller.ready(settings);
  await controller.prepare(renderer, camera);
  expect(() => controller.assertPrepared(renderer)).not.toThrow();
  controller.render(renderer, camera);
  expect(loadSpark).not.toHaveBeenCalled(); expect(loadModel).toHaveBeenCalledExactlyOnceWith('textured-mesh', false, MAX_ENVIRONMENT_MESH_BYTES);
  const world = scene.children[0], mesh = world.children[0];
  expect(world.position.y).toBe(1); expect(world.scale.x).toBe(2);
  expect(mesh.rotation.x).toBe(Math.PI); expect(mesh.scale.x).toBe(2); expect(mesh.position.y).toBe(3);
  expect(ground.visible).toBe(false); expect(renderer.render).toHaveBeenCalledWith(scene, camera);
  expect(controller.placement(new THREE.Raycaster(new THREE.Vector3(0, 20, 0), new THREE.Vector3(0, -1, 0)))?.y).toBeCloseTo(11);
  await controller.dispose(); expect(disposeModel).toHaveBeenCalledWith(mesh); expect(scene.children).toHaveLength(0);
});

it('uses native glTF axes for imported mesh environments in the MVP', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group(), undefined, { legacySplats: false });
  const imported = environmentSchema.parse({ ...settings, assetId: 'park', meshAssetId: 'park', format: 'glb', metricScale: 1, groundOffset: 0,
    provenance: { name: 'Park', prompt: '', model: 'imported-glb', source: 'imported' } });
  await controller.ready(imported);
  expect(scene.children[0].children[0].rotation.x).toBe(0);
  expect(loadSpark).not.toHaveBeenCalled();
  await controller.dispose();
});

it('promotes a saved World Labs mesh and preserves its old coordinate transform', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group(), undefined, { legacySplats: false });
  await controller.ready({ ...settings, renderMode: 'splat' });
  expect(loadModel).toHaveBeenCalledExactlyOnceWith('textured-mesh', false, MAX_ENVIRONMENT_MESH_BYTES);
  expect(scene.children[0].children[0].rotation.x).toBe(Math.PI);
  expect(loadSpark).not.toHaveBeenCalled();
  await controller.dispose();
});

it('keeps a splat-only legacy scene open but prevents exporting a missing environment', async () => {
  const ground = new THREE.Group(), report = vi.fn(), controller = createEnvironmentController(new THREE.Scene(), ground, report, { legacySplats: false });
  const legacy = { ...settings, meshAssetId: undefined, renderMode: 'splat' as const };
  controller.update(legacy);
  expect(ground.visible).toBe(true);
  expect(report).toHaveBeenCalledWith(expect.stringContaining('Import a GLB mesh'));
  expect(loadSpark).not.toHaveBeenCalled();
  await expect(controller.ready(legacy)).rejects.toThrow('Import a GLB mesh');
  controller.update(); expect(controller.isReady()).toBe(true);
  await controller.dispose();
});

it('uses the coarse collider for placement while the textured mesh remains visible', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  await controller.ready({ ...settings, colliderAssetId: 'coarse-mesh' });
  const [visual, collider] = scene.children[0].children;
  expect(visual.visible).toBe(true); expect(collider.visible).toBe(false);
  const point = new THREE.Vector3(4, 5, 6), ray = new THREE.Raycaster();
  const intersect = vi.spyOn(ray, 'intersectObject').mockReturnValue([{ point } as THREE.Intersection]);
  expect(controller.placement(ray)).toBe(point); expect(intersect).toHaveBeenCalledExactlyOnceWith(collider, true);
  expect(loadModel).toHaveBeenLastCalledWith('coarse-mesh');
  await controller.dispose();
});

it('releases per-camera splat state on switching to mesh view, then can restore splats', async () => {
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer, camera = new THREE.PerspectiveCamera();
  await controller.ready({ ...settings, renderMode: 'splat' }); await controller.prepare(renderer, camera);
  expect(sparks).toHaveLength(1);
  await controller.ready(settings);
  expect(splats[0].dispose).toHaveBeenCalledOnce(); expect(sparks[0].dispose).toHaveBeenCalledOnce();
  expect(() => controller.assertPrepared(renderer)).not.toThrow(); controller.render(renderer, camera);
  await controller.ready({ ...settings, renderMode: 'splat' });
  expect(disposeModel).toHaveBeenCalledOnce(); expect(loadSpark).toHaveBeenCalledTimes(2);
  await controller.prepare(renderer, camera); expect(sparks).toHaveLength(2);
  await controller.dispose();
});

it('disposes a mesh download completed after the environment was removed', async () => {
  const download = deferred<THREE.Group>(); vi.mocked(loadModel).mockReturnValue(download.promise);
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const ready = controller.ready(settings), stale = expect(ready).rejects.toThrow('Environment changed while loading');
  await Promise.resolve(); await Promise.resolve(); expect(loadModel).toHaveBeenCalledOnce();
  controller.update(); const downloaded = model(); download.resolve(downloaded); await stale;
  expect(disposeModel).toHaveBeenCalledExactlyOnceWith(downloaded); expect(controller.isReady()).toBe(true);
  await controller.dispose();
});

it('does not reload the splat when an unused mesh asset becomes available', async () => {
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const splatView = { ...settings, renderMode: 'splat' as const, meshAssetId: undefined };
  await controller.ready(splatView);
  await controller.ready({ ...splatView, meshAssetId: 'generated-mesh' });
  expect(loadSpark).toHaveBeenCalledOnce(); expect(loadModel).not.toHaveBeenCalled(); expect(splats[0].dispose).not.toHaveBeenCalled();
  await controller.dispose();
});

it('uses the selected high-quality mesh for solid and wireframe views and restores its materials', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  await controller.ready({ ...settings, colliderAssetId: 'coarse-mesh' });
  const visual = scene.children[0].children[0], mesh = visual.children[0] as THREE.Mesh, material = mesh.material;
  const camera = new THREE.PerspectiveCamera();
  const render = vi.fn(() => { expect(visual.visible).toBe(true); expect(mesh.material).not.toBe(material); });
  controller.render({ render } as unknown as THREE.WebGLRenderer, camera, undefined, 'solid');
  controller.render({ render } as unknown as THREE.WebGLRenderer, camera, undefined, 'wireframe');
  expect(render).toHaveBeenCalledTimes(2); expect(mesh.material).toBe(material);
  expect(loadSpark).not.toHaveBeenCalled(); await controller.dispose();
});
