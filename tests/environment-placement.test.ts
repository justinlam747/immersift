import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { environmentSchema } from '../src/core/environment';

vi.mock('@sparkjsdev/spark', async () => {
  const THREE = await import('three');
  return { SplatFileType: { SPZ: 'spz' }, SparkRenderer: class {}, SplatMesh: class extends THREE.Group { initialized = Promise.resolve(this); dispose() {} } };
});
import { createEnvironmentController } from '../src/scene/environment';

it('places on the transformed floor when no collider is present and normalizes SPZ coordinates', async () => {
  const scene = new THREE.Scene(), ground = new THREE.Group(), controller = createEnvironmentController(scene, ground);
  const environment = environmentSchema.parse({ assetId: 'splat', name: 'Workshop', position: [0, 2, 0], rotation: [0, 0, 45], scale: 2,
    metricScale: 1.5, groundOffset: .4, provenance: { name: 'Workshop', prompt: 'Workshop', quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
  await controller.ready(environment);
  const point = controller.placement(new THREE.Raycaster(new THREE.Vector3(1, 10, 0), new THREE.Vector3(0, -1, 0)));
  expect(point?.y).toBeCloseTo(3); expect(ground.visible).toBe(false);
  const splat = scene.children[0].children[0]; expect(splat.rotation.x).toBe(Math.PI); expect(splat.scale.x).toBe(1.5); expect(splat.position.y).toBe(.4);
  await controller.dispose(); expect(scene.children).toHaveLength(0);
});
