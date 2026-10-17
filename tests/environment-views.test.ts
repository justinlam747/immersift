import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { environmentSchema } from '../src/core/environment';

vi.mock('@sparkjsdev/spark', async () => {
  const THREE = await import('three');
  return {
    SplatFileType: { SPZ: 'spz' },
    SplatMesh: class extends THREE.Group { initialized = Promise.resolve(this); dispose() {} },
    SparkRenderer: class extends THREE.Group {
      autoUpdate = true; sortDirty = false; sorting = false; sortTimeoutId = undefined;
      disposed = false;
      update = vi.fn();
      dispose() { this.disposed = true; }
    },
  };
});
import { SparkRenderer } from '@sparkjsdev/spark';
import { createEnvironmentController } from '../src/scene/environment';

it('keeps splat sorting separate for POV and film cameras and releases every view', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  const renderer = { render: vi.fn() } as unknown as THREE.WebGLRenderer;
  const pov = new THREE.PerspectiveCamera(), film = new THREE.PerspectiveCamera();
  const settings = environmentSchema.parse({ assetId: 'splat', name: 'Set', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
    metricScale: 1, groundOffset: 0, provenance: { name: 'Set', prompt: 'Set', quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
  await controller.ready(settings);
  await controller.prepare(renderer, pov);
  const first = scene.children.find(child => child instanceof SparkRenderer)!;
  controller.render(renderer, film);
  const states = scene.children.filter(child => child instanceof SparkRenderer);
  expect(states).toHaveLength(2);
  expect(first.visible).toBe(false);
  expect(states[1].visible).toBe(true);
  controller.render(renderer, pov);
  expect(first.visible).toBe(true);
  expect(states[1].visible).toBe(false);
  expect(scene.children.filter(child => child instanceof SparkRenderer)).toHaveLength(2);
  controller.retainViews(renderer, new Set([film]));
  expect((first as unknown as { disposed: boolean }).disposed).toBe(true);
  expect((states[1] as unknown as { disposed: boolean }).disposed).toBe(false);
  expect(scene.children.filter(child => child instanceof SparkRenderer)).toHaveLength(1);
  controller.render(renderer, film);
  expect(states[1].visible).toBe(true);
  controller.retainViews(renderer, new Set());
  expect(states.every(state => (state as unknown as { disposed: boolean }).disposed)).toBe(true);
  expect(scene.children.some(child => child instanceof SparkRenderer)).toBe(false);
  await controller.dispose();
  expect(scene.children).toHaveLength(0);
});
