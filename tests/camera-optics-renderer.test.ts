import { describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Scene, Vector4, type WebGLRenderTarget, type WebGLRenderer } from 'three';
import { defaultCameraLens } from '../src/core/cameraOptics';
import { makeCamera, makeProject } from '../src/core/project';
import { applyCameraLens, createCameraOpticsRenderer, lensBlurScale, splatLensSettings } from '../src/scene/cameraOptics';
import { createShotCamera } from '../src/scene/shotCamera';
import { sampleGuideScene } from '../src/scene/guideScene';

describe('film camera optics', () => {
  it('releases closed camera buffers, reuses visible ones and frees effects when disabled', () => {
    let target: WebGLRenderTarget | null = null;
    const renderer = {
      toneMappingExposure: 1.1, autoClear: true, getRenderTarget: () => target,
      getViewport: (out: Vector4) => out.set(0, 0, 1920, 1080), getScissor: (out: Vector4) => out.set(0, 0, 1920, 1080),
      getScissorTest: () => false, getPixelRatio: () => 1,
      setRenderTarget: (next: WebGLRenderTarget | null) => { target = next; },
      setScissorTest() {}, setViewport() {}, setScissor() {}, render() {},
    } as unknown as WebGLRenderer;
    const optics = createCameraOpticsRenderer(renderer), a = new PerspectiveCamera(), b = new PerspectiveCamera();
    let first!: WebGLRenderTarget, second!: WebGLRenderTarget;
    optics.render(a, defaultCameraLens, () => { first = target!; });
    optics.render(b, defaultCameraLens, () => { second = target!; });
    const disposeA = vi.fn(), disposeB = vi.fn();
    first.addEventListener('dispose', disposeA); second.addEventListener('dispose', disposeB);
    optics.retain(new Set([a])); expect(disposeB).toHaveBeenCalledTimes(1); expect(disposeA).not.toHaveBeenCalled();
    optics.render(a, defaultCameraLens, () => expect(target).toBe(first));
    optics.render(a, undefined, () => expect(target).toBeNull()); expect(disposeA).toHaveBeenCalledTimes(1);
    optics.dispose(); expect(disposeA).toHaveBeenCalledTimes(1); expect(disposeB).toHaveBeenCalledTimes(1);
    expect(renderer.toneMappingExposure).toBe(1.1);
  });
  it('changes the real projection while preserving legacy cameras without lens metadata', () => {
    const camera = new PerspectiveCamera(38, 16 / 9, .05, 60);
    const original = camera.projectionMatrix.clone();
    applyCameraLens(camera, { ...defaultCameraLens, focalLength: 70 });
    expect(camera.getFocalLength()).toBeCloseTo(70);
    expect(camera.projectionMatrix.equals(original)).toBe(false);
    applyCameraLens(camera);
    expect(camera.fov).toBe(38); expect(camera.projectionMatrix.equals(original)).toBe(true);
  });

  it('uses the same physical blur for mesh pixels and Spark splat projection', () => {
    const lens = { ...defaultCameraLens, focalLength: 70, aperture: 1.4, focusDistance: 1 };
    const blur = lensBlurScale(lens);
    const spark = splatLensSettings(lens);
    expect(spark.focalDistance).toBe(1);
    // Spark projects aperture angle using focal length / sensor width. Both
    // paths must produce the same circle of confusion at a given view depth.
    expect(Math.tan(spark.apertureAngle / 2) * lens.focalLength / 35).toBeCloseTo(blur);
    expect(lensBlurScale({ ...lens, aperture: 16 })).toBeLessThan(blur);
    expect(splatLensSettings()).toEqual({ focalDistance: 0, apertureAngle: 0 });
  });

  it('shares camera optics between the editor shot and owned guide sampler', () => {
    const lens = { ...defaultCameraLens, focalLength: 50, focusDistance: 2 };
    const project = { ...makeProject(), objects: [], camera: { ...makeCamera(), lens } };
    const shot = createShotCamera(new Scene()); shot.sync(project, 0);
    const guide = new PerspectiveCamera(38, 16 / 9, .05, 60);
    sampleGuideScene(project, 0, { models: new Map(), props: new Map() }, guide);
    expect(guide.projectionMatrix.elements).toEqual(shot.camera.projectionMatrix.elements);
    expect(guide.getFocalLength()).toBeCloseTo(50);
    expect(project.camera.lens).toEqual(lens);
    shot.dispose();
  });
});
