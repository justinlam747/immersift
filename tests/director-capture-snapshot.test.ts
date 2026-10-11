import { afterEach, expect, it, vi } from 'vitest';
import { makeProject, putKey } from '../src/core/project';
import { captureDirectorView, registerDirectorCapture, renderDirectorSnapshot } from '../src/scene/directorCapture';

const render = vi.hoisted(() => vi.fn(async () => 'data:image/jpeg;base64,YQ=='));
vi.mock('../src/scene/projectPreview', () => ({ renderProjectPreview: render }));
afterEach(() => vi.clearAllMocks());

it('renders the frozen playhead and camera through an independent preview renderer', async () => {
  const project = putKey(makeProject(), 'arm.L', 'rotation', 1, [0, 0, 75]);
  const camera = { view: { position: [2, 3, 4] as [number, number, number], rotation: [0, 15, 0] as [number, number, number], fov: 62 } };
  const unregister = registerDirectorCapture(() => { throw new Error('Environment is still loading'); }, undefined, () => camera);
  const frozenView = captureDirectorView()!;
  unregister(); // Rendering must work even after the live viewport is replaced.
  expect(await renderDirectorSnapshot({ project, time: 1 }, frozenView)).toEqual({ image: 'data:image/jpeg;base64,YQ==', view: frozenView.view });
  const [key, preview, signal, fov] = render.mock.calls[0] as unknown as [string, any, AbortSignal, number];
  expect(key).toMatch(/^director-/); expect(fov).toBe(62); expect(signal.aborted).toBe(false);
  expect(preview.camera.position).toEqual([2, 3, 4]);
  expect(preview.poses.humanoid['arm.L']).toEqual([0, 0, 75]);
});
