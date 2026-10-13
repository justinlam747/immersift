import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { defaultCameraLens } from '../src/core/cameraOptics';
import { defaultCharacterLighting, makeSceneTheme } from '../src/core/sceneTheme';
import { createCameraOpticsRenderer } from '../src/scene/cameraOptics';
import { applyCharacterLighting, hasSceneTheme, sceneThemeUniforms, updateSceneThemeUniforms } from '../src/scene/sceneTheme';

function rendererState() {
  let target: THREE.WebGLRenderTarget | null = null;
  const viewport = new THREE.Vector4(31, 17, 200, 100), scissor = new THREE.Vector4(33, 19, 180, 80);
  let scissorTest = true;
  const renderer = {
    toneMappingExposure: 2.5, autoClear: false,
    getRenderTarget: () => target, getViewport: (value: THREE.Vector4) => value.copy(viewport),
    getScissor: (value: THREE.Vector4) => value.copy(scissor), getScissorTest: () => scissorTest, getPixelRatio: () => 2,
    setRenderTarget: (value: THREE.WebGLRenderTarget | null) => { target = value; if (value) viewport.set(0, 0, value.width, value.height); },
    setViewport: (value: THREE.Vector4) => viewport.copy(value), setScissor: (value: THREE.Vector4) => scissor.copy(value),
    setScissorTest: (value: boolean) => { scissorTest = value; }, render: vi.fn(),
  };
  return { renderer, target: () => target, viewport, scissor, scissorTest: () => scissorTest };
}

describe('shared scene appearance renderer', () => {
  it('adjusts mesh lights without modifying geometry or object transforms and restores the baseline', () => {
    const ambient = new THREE.HemisphereLight(), key = new THREE.DirectionalLight(), rim = new THREE.DirectionalLight();
    const lighting = { ...defaultCharacterLighting(), ambientColor: '#c0d0ef', keyIntensity: .8, keyPosition: [-2, 4, 1] as [number, number, number] };
    applyCharacterLighting({ ambient, key, rim }, lighting);
    expect(ambient.color.getHexString()).toBe('c0d0ef'); expect(key.intensity).toBe(.8); expect(key.position.toArray()).toEqual([-2, 4, 1]);
    applyCharacterLighting({ ambient, key, rim });
    expect(key.position.toArray()).toEqual([3, 6, 4]); expect(key.intensity).toBe(3.4); expect(ambient.intensity).toBe(2.1);
  });

  it('skips the framebuffer for neutral and zero-strength themes and clears all stale grading uniforms', () => {
    expect(hasSceneTheme(makeSceneTheme())).toBe(false); expect(hasSceneTheme(makeSceneTheme('cartoon', 0))).toBe(false);
    expect(hasSceneTheme(makeSceneTheme('cartoon'))).toBe(true);
    const uniforms = sceneThemeUniforms(); updateSceneThemeUniforms(uniforms, makeSceneTheme('cartoon'));
    expect(uniforms.themePosterize.value).toBe(.75); updateSceneThemeUniforms(uniforms);
    expect(uniforms).toEqual(sceneThemeUniforms());
    const { renderer } = rendererState(), optics = createCameraOpticsRenderer(renderer as unknown as THREE.WebGLRenderer), draw = vi.fn();
    optics.render(new THREE.PerspectiveCamera(), undefined, draw, makeSceneTheme('cartoon', 0));
    expect(draw).toHaveBeenCalledOnce(); expect(renderer.render).not.toHaveBeenCalled(); expect(renderer.toneMappingExposure).toBe(2.5); optics.dispose();
  });

  it('composites a theme exactly once without a lens and preserves renderer viewport/scissor/target settings', () => {
    const state = rendererState(), optics = createCameraOpticsRenderer(state.renderer as unknown as THREE.WebGLRenderer);
    let image: THREE.WebGLRenderTarget | null = null, exposure = 0;
    const draw = vi.fn(() => { image = state.target(); exposure = state.renderer.toneMappingExposure; });
    optics.render(new THREE.PerspectiveCamera(), undefined, draw, makeSceneTheme('gritty_realistic', .5));
    expect(draw).toHaveBeenCalledOnce(); expect(state.renderer.render).toHaveBeenCalledOnce();
    expect(image!.width).toBe(400); expect(image!.height).toBe(200); expect(exposure).toBeCloseTo(1.1 * 2 ** (-.15 * .5));
    expect(state.target()).toBeNull(); expect(state.viewport.toArray()).toEqual([31, 17, 200, 100]);
    expect(state.scissor.toArray()).toEqual([33, 19, 180, 80]); expect(state.scissorTest()).toBe(true);
    expect(state.renderer.autoClear).toBe(false); expect(state.renderer.toneMappingExposure).toBe(2.5);
    optics.dispose();
  });

  it('keeps Gaussian environments on the neutral composite path even with zero theme strength', () => {
    const { renderer } = rendererState(), optics = createCameraOpticsRenderer(renderer as unknown as THREE.WebGLRenderer), draw = vi.fn();
    optics.render(new THREE.PerspectiveCamera(), undefined, draw, makeSceneTheme('gritty_realistic', 0), true);
    expect(draw).toHaveBeenCalledOnce(); expect(renderer.render).toHaveBeenCalledOnce(); expect(renderer.toneMappingExposure).toBe(2.5);
    optics.dispose();
  });

  it('uses framebuffer pixels for offscreen destinations and restores state if the draw fails', () => {
    const state = rendererState(), destination = new THREE.WebGLRenderTarget(800, 400);
    state.renderer.setRenderTarget(destination); state.viewport.set(40, 20, 320, 160);
    const optics = createCameraOpticsRenderer(state.renderer as unknown as THREE.WebGLRenderer);
    let size: number[] = [];
    expect(() => optics.render(new THREE.PerspectiveCamera(), defaultCameraLens, () => {
      size = [state.target()!.width, state.target()!.height]; throw new Error('draw failed');
    }, makeSceneTheme('cartoon'))).toThrow('draw failed');
    expect(size).toEqual([320, 160]); expect(state.target()).toBe(destination); expect(state.viewport.toArray()).toEqual([40, 20, 320, 160]);
    expect(state.scissor.toArray()).toEqual([33, 19, 180, 80]); expect(state.scissorTest()).toBe(true);
    expect(state.renderer.autoClear).toBe(false); expect(state.renderer.toneMappingExposure).toBe(2.5);
    optics.dispose(); destination.dispose();
  });
});
