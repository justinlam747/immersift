import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { makeProject, putKey } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { captureSurfaceProbes } from '../src/scene/surfaceProbes';
import { captureDirectorSurfaceProbes, registerDirectorSurfaceProbes } from '../src/scene/directorCapture';

it('captures the current camera grid and animated selected root without moving scene geometry', () => {
  const project = putKey(makeProject(), 'model', 'position', 1, [4, 3, 2]); project.objects[0].globalPosition = [1, 0, -1];
  const before = structuredClone(project), camera = new THREE.PerspectiveCamera(60, 1, .1, 1000);
  camera.position.set(2, 4, 10); camera.lookAt(2, 4, 0);
  const probe = vi.fn(() => null), snapshot = captureSurfaceProbes(project, 1, camera, { isReady: () => true, probe }, project.objects[0].id)!;
  expect(snapshot).toMatchObject({ projectId: project.id, signature: sceneSignature(project), time: 1 });
  expect(snapshot.probes).toHaveLength(10); expect(probe).toHaveBeenCalledTimes(10);
  const center = snapshot.probes.find(value => value.id === 'view_middle_center')!;
  expect(center.origin).toEqual([2, 4, 10]); expect(center.direction[0]).toBeCloseTo(0); expect(center.direction[1]).toBeCloseTo(0); expect(center.direction[2]).toBeCloseTo(-1);
  expect(snapshot.probes[0].direction[0]).toBeLessThan(0); expect(snapshot.probes[0].direction[1]).toBeGreaterThan(0);
  expect(snapshot.probes[9]).toMatchObject({ id: 'selected_down', origin: [5, 3.1, 1], direction: [0, -1, 0], hit: null });
  expect(project).toEqual(before); expect(camera.position.toArray()).toEqual([2, 4, 10]);
});

it('does not capture unready worlds, hidden selections, or invalid camera snapshots', () => {
  const project = makeProject(), camera = new THREE.PerspectiveCamera(), probe = vi.fn(() => null);
  expect(captureSurfaceProbes(project, 0, camera, { isReady: () => false, probe })).toBeUndefined(); expect(probe).not.toHaveBeenCalled();
  project.objects[0].hidden = true;
  expect(captureSurfaceProbes(project, 0, camera, { isReady: () => true, probe }, project.objects[0].id)?.probes).toHaveLength(9);
  expect(captureSurfaceProbes(project, 0, new THREE.Camera(), { isReady: () => true, probe })).toBeUndefined();
  camera.position.x = 10001; expect(captureSurfaceProbes(project, 0, camera, { isReady: () => true, probe })).toBeUndefined();
});

it('keeps a newer viewport registered when an older viewport unmounts', () => {
  const scene = { project: makeProject(), time: 0 }, first = vi.fn(() => undefined), second = vi.fn(() => undefined);
  const unregisterFirst = registerDirectorSurfaceProbes(first), unregisterSecond = registerDirectorSurfaceProbes(second);
  unregisterFirst(); captureDirectorSurfaceProbes(scene, 'selected');
  expect(first).not.toHaveBeenCalled(); expect(second).toHaveBeenCalledExactlyOnceWith(scene, 'selected', undefined);
  unregisterSecond(); expect(captureDirectorSurfaceProbes(scene)).toBeUndefined();
});
