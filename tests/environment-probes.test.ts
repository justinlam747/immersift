import { beforeEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { environmentSchema } from '../src/core/environment';

vi.mock('../src/scene/spark', () => ({ loadSpark: vi.fn() }));
vi.mock('../src/scene/modelAsset', () => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
import { loadSpark } from '../src/scene/spark';
import { loadModel } from '../src/scene/modelAsset';
import { createEnvironmentController } from '../src/scene/environment';

const settings = environmentSchema.parse({ assetId: 'set', name: 'Workshop', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
  provenance: { name: 'Workshop', prompt: 'Workshop', quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
let splatHit: THREE.Vector3 | undefined;
class Splat extends THREE.Group {
  initialized = Promise.resolve(); dispose() {}
  raycast(_ray: THREE.Raycaster, intersections: THREE.Intersection[]) {
    if (splatHit) intersections.push({ point: splatHit, distance: _ray.ray.origin.distanceTo(splatHit), object: this });
  }
}
const library = { SplatMesh: Splat, SplatFileType: { SPZ: 'spz' } } as unknown as Awaited<ReturnType<typeof loadSpark>>;
function box(size = 2) { const root = new THREE.Group(); root.add(new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial())); return root; }
beforeEach(() => {
  vi.mocked(loadSpark).mockReset().mockResolvedValue(library);
  vi.mocked(loadModel).mockReset().mockImplementation(async () => box()); splatHit = undefined;
});

it('measures the collider before a nearer textured mesh and returns a world-space normal', async () => {
  vi.mocked(loadModel).mockImplementation(async id => box(id === 'collider' ? 2 : 4));
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  await controller.ready({ ...settings, renderMode: 'mesh', meshAssetId: 'visual', colliderAssetId: 'collider', position: [0, 3, 0], rotation: [0, 0, 90], scale: 2 });
  const hit = controller.probe(new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0), .001, 1000));
  expect(hit).toMatchObject({ source: 'collider', approximate: false });
  expect(hit!.position[1]).toBeCloseTo(5); expect(hit!.distance).toBeCloseTo(5);
  expect(hit!.normal![0]).toBeCloseTo(0); expect(hit!.normal![1]).toBeCloseTo(1); expect(hit!.normal![2]).toBeCloseTo(0);
  await controller.dispose();
});

it('updates transforms before measuring and falls back to a visual mesh after a collider miss', async () => {
  vi.mocked(loadModel).mockImplementation(async id => { const mesh = box(); if (id === 'collider') mesh.children[0].position.x = 20; return mesh; });
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  await controller.ready({ ...settings, renderMode: 'mesh', meshAssetId: 'visual', colliderAssetId: 'collider' });
  controller.update({ ...settings, renderMode: 'mesh', meshAssetId: 'visual', colliderAssetId: 'collider', position: [0, 4, 0] });
  const hit = controller.probe(new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0), .001, 1000));
  expect(hit).toMatchObject({ source: 'mesh', approximate: false }); expect(hit!.position[1]).toBeCloseTo(5);
  await controller.dispose();
});

it('marks splat hits approximate and omits mesh normals', async () => {
  splatHit = new THREE.Vector3(0, 2, 0);
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group()); await controller.ready(settings);
  expect(controller.probe(new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0), .001, 1000))).toEqual({ position: [0, 2, 0], distance: 8, source: 'splat', approximate: true });
  await controller.dispose();
});

it('reports a world miss without inventing the fallback placement floor', async () => {
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group()); await controller.ready(settings);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0), .001, 1000);
  expect(controller.probe(ray)).toBeNull(); expect(controller.placement(ray)?.y).toBe(0);
  controller.update(); expect(controller.probe(ray)).toEqual({ position: [0, 0, 0], distance: 10, normal: [0, 1, 0], source: 'ground', approximate: true });
  await controller.dispose(); expect(controller.probe(ray)).toBeNull();
});

it('rejects out-of-range hits and keeps loading or failed environments from reporting ground', async () => {
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  let release!: () => void; vi.mocked(loadSpark).mockReturnValue(new Promise(resolve => { release = () => resolve(library); }));
  const ready = controller.ready(settings), ray = new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0), .001, 4);
  expect(controller.probe(ray)).toBeNull(); release(); await ready;
  splatHit = new THREE.Vector3(0, 2, 0); expect(controller.probe(ray)).toBeNull();
  vi.mocked(loadSpark).mockRejectedValue(new Error('Broken world')); await expect(controller.ready({ ...settings, assetId: 'broken' })).rejects.toThrow('Broken world');
  expect(controller.probe(ray)).toBeNull(); await controller.dispose();
});
