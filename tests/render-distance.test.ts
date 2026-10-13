import { afterEach, expect, it, vi } from 'vitest';
import { Frustum, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { DEFAULT_RENDER_DISTANCE, restoreRenderDistance, validRenderDistance } from '../src/core/renderDistance';
import { applyRenderDistance } from '../src/scene/renderDistance';

afterEach(() => vi.unstubAllGlobals());

it('restores valid distances and falls back for unavailable or invalid storage', () => {
  for (const raw of [null, '', 'NaN', 'Infinity', '0', '9', '2001']) {
    vi.stubGlobal('localStorage', { getItem: () => raw });
    expect(restoreRenderDistance()).toBe(DEFAULT_RENDER_DISTANCE);
  }
  vi.stubGlobal('localStorage', { getItem: () => '250' });
  expect(restoreRenderDistance()).toBe(250);
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('Unavailable'); } });
  expect(restoreRenderDistance()).toBe(DEFAULT_RENDER_DISTANCE);
  expect(validRenderDistance(10)).toBe(true); expect(validRenderDistance(2000)).toBe(true);
  expect(validRenderDistance(NaN)).toBe(false);
});

it('updates the camera frustum without changing the lens or near plane', () => {
  const camera = new PerspectiveCamera(38, 16 / 9, .05, 60);
  const visible = () => new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)).containsPoint(new Vector3(0, 0, -100));
  expect(visible()).toBe(false);
  applyRenderDistance(camera, 250); expect(visible()).toBe(true);
  expect(camera.near).toBe(.05); expect(camera.fov).toBe(38);
  applyRenderDistance(camera, 30); expect(visible()).toBe(false);
});
