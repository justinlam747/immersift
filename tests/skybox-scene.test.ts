import { afterEach, describe, expect, it, vi } from 'vitest';
import { Color, Fog, Object3D, Scene, Texture, TextureLoader } from 'three';
import { createSkyboxController } from '../src/scene/skybox';
import { panoramaPng } from './fixtures/skybox';
import type { Skybox } from '../src/core/skybox';

const settings: Skybox = { assetId: 'sky', name: 'Sky.png', rotation: 90, brightness: 2, lighting: true, showFloor: false };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function fixture() {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(panoramaPng()))));
  const scene = new Scene(), ground = new Object3D(); scene.background = new Color('white'); scene.fog = new Fog('white', 1, 10);
  const original = { background: scene.background, fog: scene.fog };
  return { scene, ground, original, controller: createSkyboxController(scene, ground) };
}
describe('skybox rendering lifecycle', () => {
  it('shares background and environment, updates controls without reload, and restores studio state', async () => {
    const texture = new Texture<HTMLImageElement>(), dispose = vi.spyOn(texture, 'dispose');
    const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockResolvedValue(texture);
    const { controller, scene, ground, original } = fixture();
    await controller.ready(settings);
    expect(scene.background).toBe(texture); expect(scene.environment).toBe(texture); expect(scene.fog).toBeNull(); expect(ground.visible).toBe(false);
    expect(scene.backgroundRotation.y).toBeCloseTo(Math.PI / 2); expect(scene.environmentIntensity).toBe(2);
    controller.update({ ...settings, lighting: false, showFloor: true });
    expect(scene.environment).toBeNull(); expect(ground.visible).toBe(true); expect(load).toHaveBeenCalledTimes(1);
    controller.update(undefined);
    expect(scene.background).toBe(original.background); expect(scene.fog).toBe(original.fog); expect(dispose).toHaveBeenCalledTimes(1);
    controller.dispose();
  });
  it('disposes stale loads and blocks captures until the requested asset is ready', async () => {
    const first = new Texture<HTMLImageElement>(), second = new Texture<HTMLImageElement>(), disposed = vi.spyOn(first, 'dispose');
    let finish!: (texture: Texture<HTMLImageElement>) => void;
    vi.spyOn(TextureLoader.prototype, 'loadAsync').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(second);
    const { controller, scene } = fixture();
    const initial = controller.ready(settings); const rejected = expect(initial).rejects.toThrow('changed');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(() => controller.assertReady(settings)).toThrow('loading');
    await controller.ready({ ...settings, assetId: 'replacement' });
    finish(first); await rejected;
    expect(scene.background).toBe(second); expect(disposed).toHaveBeenCalledTimes(1);
    controller.dispose();
  });
  it('reports missing assets and rejects captures rather than exporting the fallback', async () => {
    const { controller } = fixture();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    await expect(controller.ready(settings)).rejects.toThrow('missing');
    expect(controller.isReady()).toBe(false);
    controller.update(undefined); expect(controller.isReady()).toBe(true); controller.dispose();
  });
});
