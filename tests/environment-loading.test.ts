import { beforeEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { environmentSchema } from '../src/core/environment';

vi.mock('../src/scene/spark', () => ({ loadSpark: vi.fn() }));
import { loadSpark } from '../src/scene/spark';
import { createEnvironmentController } from '../src/scene/environment';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settings = environmentSchema.parse({ assetId: 'set', name: 'Workshop', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
  metricScale: 1, groundOffset: 0, provenance: { name: 'Workshop', prompt: 'Workshop', quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
let initialization: Promise<void>, meshes: THREE.Group[], meshOptions: unknown[];
class Mesh extends THREE.Group {
  initialized = initialization;
  dispose = vi.fn();
  constructor(options: unknown) { super(); meshes.push(this); meshOptions.push(options); }
}
const library = { SplatMesh: Mesh, SplatFileType: { SPZ: 'spz', PLY: 'ply', SPLAT: 'splat' } } as unknown as Awaited<ReturnType<typeof loadSpark>>;

beforeEach(() => { vi.mocked(loadSpark).mockReset(); initialization = Promise.resolve(); meshes = []; meshOptions = []; });

it.each(['spz', 'ply', 'splat'] as const)('loads imported %s environments in the Marble coordinate frame', async format => {
  vi.mocked(loadSpark).mockResolvedValue(library);
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  const imported = environmentSchema.parse({ ...settings, format, metricScale: 2, groundOffset: 3,
    provenance: { name: 'Imported room', prompt: '', quality: 'standard', source: 'imported', model: 'worldlabs-import', filename: `room.${format}` } });
  await controller.ready(imported);
  expect(meshOptions[0]).toMatchObject({ fileType: format, maxSplats: 2_000_000 });
  expect(meshes[0].rotation.x).toBe(Math.PI); expect(meshes[0].scale.x).toBe(2); expect(meshes[0].position.y).toBe(3);
  expect(controller.isReady()).toBe(true);
  await controller.dispose(); expect((meshes[0] as Mesh).dispose).toHaveBeenCalledOnce();
});

it('reloads the decoder when the saved format changes while preserving transform-only updates', async () => {
  vi.mocked(loadSpark).mockResolvedValue(library);
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  await controller.ready({ ...settings, format: 'ply' });
  await controller.ready({ ...settings, format: 'ply', scale: 2 });
  expect(meshes).toHaveLength(1); expect(meshOptions[0]).toMatchObject({ fileType: 'ply' });
  await controller.ready({ ...settings, format: 'splat', scale: 2 });
  expect((meshes[0] as Mesh).dispose).toHaveBeenCalledOnce();
  expect(meshOptions[1]).toMatchObject({ fileType: 'splat' });
  await controller.dispose();
});

it('does not download Spark for ordinary scenes or thumbnails', async () => {
  const scene = new THREE.Scene(), controller = createEnvironmentController(scene, new THREE.Group());
  await controller.ready();
  controller.render({ render: vi.fn() } as unknown as THREE.WebGLRenderer, new THREE.PerspectiveCamera());
  expect(loadSpark).not.toHaveBeenCalled();
  expect(controller.isReady()).toBe(true);
  await controller.dispose();
});

it('waits for both the renderer library and splat initialization before capture', async () => {
  const download = deferred<typeof library>(), initialized = deferred<void>();
  vi.mocked(loadSpark).mockReturnValue(download.promise); initialization = initialized.promise;
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const ready = controller.ready(settings);
  expect(controller.isReady()).toBe(false); expect(meshes).toHaveLength(0);
  expect(() => controller.assertReady(settings)).toThrow('Wait for the filming environment');
  download.resolve(library); await Promise.resolve();
  expect(meshes).toHaveLength(1); expect(controller.isReady()).toBe(false);
  expect(meshOptions[0]).toMatchObject({ fileType: 'spz', maxSplats: 2_000_000, lod: false });
  initialized.resolve(); await ready;
  expect(controller.isReady()).toBe(true);
  await controller.dispose();
  expect((meshes[0] as Mesh).dispose).toHaveBeenCalledOnce();
});

it('discards a stale library download before constructing a replaced environment', async () => {
  const download = deferred<typeof library>(); vi.mocked(loadSpark).mockReturnValue(download.promise);
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const ready = controller.ready(settings);
  const changed = expect(ready).rejects.toThrow('Environment changed while loading');
  controller.update(); download.resolve(library); await changed;
  expect(meshes).toHaveLength(0); expect(controller.isReady()).toBe(true);
  await controller.dispose();
});

it('discards a download after controller disposal without creating a splat mesh', async () => {
  const download = deferred<typeof library>(); vi.mocked(loadSpark).mockReturnValue(download.promise);
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const ready = controller.ready(settings);
  const changed = expect(ready).rejects.toThrow('Environment changed while loading');
  await controller.dispose(); download.resolve(library); await changed;
  expect(meshes).toHaveLength(0); expect(controller.isReady()).toBe(false);
});

it('reports a failed import and can load a subsequent environment', async () => {
  vi.mocked(loadSpark).mockRejectedValueOnce(new Error('Renderer download failed')).mockResolvedValue(library);
  const report = vi.fn(), controller = createEnvironmentController(new THREE.Scene(), new THREE.Group(), report);
  await expect(controller.ready(settings)).rejects.toThrow('Renderer download failed');
  expect(report).toHaveBeenLastCalledWith('Renderer download failed'); expect(controller.isReady()).toBe(false);
  await controller.ready({ ...settings, assetId: 'second-set' });
  expect(controller.isReady()).toBe(true); expect(loadSpark).toHaveBeenCalledTimes(2);
  await controller.dispose();
});

it('disposes a stale mesh when its initialization completes after removal', async () => {
  const initialized = deferred<void>(); initialization = initialized.promise; vi.mocked(loadSpark).mockResolvedValue(library);
  const controller = createEnvironmentController(new THREE.Scene(), new THREE.Group());
  const ready = controller.ready(settings);
  const changed = expect(ready).rejects.toThrow('Environment changed while loading');
  await Promise.resolve(); expect(meshes).toHaveLength(1);
  controller.update(); initialized.resolve(); await changed;
  expect((meshes[0] as Mesh).dispose).toHaveBeenCalledOnce(); expect(controller.isReady()).toBe(true);
  await controller.dispose();
});
