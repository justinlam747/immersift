import { beforeEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { environmentSchema } from '../src/core/environment';

vi.mock('@sparkjsdev/spark', async () => {
  const THREE = await import('three');
  return {
    SplatFileType: { SPZ: 'spz' },
    SplatMesh: class extends THREE.Group { initialized = Promise.resolve(this); dispose() {} },
    SparkRenderer: class extends THREE.Group {
      autoUpdate = true; sortDirty = false; sorting = false; sortTimeoutId = undefined;
      update = vi.fn();
      dispose() {}
    },
  };
});
vi.mock('../src/scene/modelAsset', () => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
import { SparkRenderer } from '@sparkjsdev/spark';
import { loadModel } from '../src/scene/modelAsset';
import { createEnvironmentController } from '../src/scene/environment';

const settings = environmentSchema.parse({ assetId: 'splat', colliderAssetId: 'collider', name: 'Set', position: [1, 2, 0], rotation: [0, 0, 0], scale: 2,
  metricScale: 1.5, groundOffset: .4, provenance: { name: 'Set', prompt: 'Set', quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
let collider: THREE.Group, mesh: THREE.Mesh, material: THREE.MeshStandardMaterial;
beforeEach(() => {
  material = new THREE.MeshStandardMaterial({ color: 0xff4400, map: new THREE.Texture(), side: THREE.DoubleSide });
  mesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), material); mesh.rotation.x = -Math.PI / 2;
  collider = new THREE.Group(); collider.add(mesh);
  vi.mocked(loadModel).mockReset().mockResolvedValue(collider);
});

it.each(['solid', 'wireframe'] as const)('draws the environment collider in %s and restores rendered captures and placement', async mode => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer, camera = new THREE.PerspectiveCamera();
  await controller.ready(settings); await controller.prepare(renderer, camera);
  expect(controller.usesSplats()).toBe(true);
  expect(controller.usesSplats(mode)).toBe(false);
  const splats = collider.parent!.children.find(child => child !== collider)!;
  const spark = scene.children.find(child => child instanceof SparkRenderer)!;
  const ray = new THREE.Raycaster(new THREE.Vector3(1, 10, 0), new THREE.Vector3(0, -1, 0));
  const placement = controller.placement(ray)!;
  expect(placement.y).toBeCloseTo(2.8);
  const transform = collider.matrixWorld.clone();
  vi.mocked(renderer.render).mockImplementationOnce(() => {
    expect(collider.visible).toBe(true); expect(splats.visible).toBe(false); expect(spark.visible).toBe(false);
    expect(mesh.material).not.toBe(material);
    expect((mesh.material as THREE.MeshStandardMaterial).wireframe).toBe(mode === 'wireframe');
    expect((mesh.material as THREE.MeshStandardMaterial).map).toBeFalsy();
    expect(controller.placement(ray)!.distanceTo(placement)).toBeLessThan(1e-9);
    expect(collider.matrixWorld.equals(transform)).toBe(true);
  });
  controller.render(renderer, camera, undefined, mode);
  expect(mesh.material).toBe(material); expect(collider.visible).toBe(false); expect(splats.visible).toBe(true); expect(spark.visible).toBe(true);
  vi.mocked(renderer.render).mockImplementationOnce(() => {
    expect(collider.visible).toBe(false); expect(splats.visible).toBe(true); expect(spark.visible).toBe(true);
    expect(mesh.material).toBe(material);
  });
  controller.render(renderer, camera);
  expect(scene.children.filter(child => child instanceof SparkRenderer)).toHaveLength(1);
  expect(vi.mocked(renderer.render)).toHaveBeenCalledTimes(2);
  await controller.dispose();
});

it('restores collider materials and every camera renderer when a diagnostic draw fails', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer;
  const first = new THREE.PerspectiveCamera(), second = new THREE.PerspectiveCamera();
  await controller.ready(settings); await controller.prepare(renderer, first); await controller.prepare(renderer, second);
  const splats = collider.parent!.children.find(child => child !== collider)!;
  const sparks = scene.children.filter(child => child instanceof SparkRenderer), before = sparks.map(spark => spark.visible);
  vi.mocked(renderer.render).mockImplementationOnce(() => {
    expect(sparks.every(spark => !spark.visible)).toBe(true);
    throw new Error('Draw failed');
  });
  expect(() => controller.render(renderer, first, undefined, 'wireframe')).toThrow('Draw failed');
  expect(mesh.material).toBe(material); expect(collider.visible).toBe(false); expect(splats.visible).toBe(true);
  expect(sparks.map(spark => spark.visible)).toEqual(before);
  await controller.dispose();
});

it('keeps splats as the backdrop when no environment geometry exists', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer, camera = new THREE.PerspectiveCamera();
  await controller.ready({ ...settings, colliderAssetId: undefined });
  expect(controller.usesSplats('solid')).toBe(true);
  expect(controller.usesSplats('wireframe')).toBe(true);
  vi.mocked(renderer.render).mockImplementation(() => {
    expect(scene.children[0].children[0].visible).toBe(true);
    expect(scene.children.filter(child => child instanceof SparkRenderer).some(child => child.visible)).toBe(true);
  });
  controller.render(renderer, camera, undefined, 'wireframe');
  controller.render(renderer, camera, undefined, 'solid');
  expect(loadModel).not.toHaveBeenCalled(); expect(vi.mocked(renderer.render)).toHaveBeenCalledTimes(2);
  expect(scene.children.filter(child => child instanceof SparkRenderer)).toHaveLength(1);
  await controller.dispose();
});

it('can draw collider geometry without allocating a splat renderer first', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer, camera = new THREE.PerspectiveCamera();
  await controller.ready(settings); controller.render(renderer, camera, undefined, 'solid');
  expect(scene.children.some(child => child instanceof SparkRenderer)).toBe(false);
  expect(mesh.material).toBe(material); expect(collider.visible).toBe(false);
  controller.render(renderer, camera);
  expect(scene.children.filter(child => child instanceof SparkRenderer)).toHaveLength(1);
  await controller.dispose();
});
