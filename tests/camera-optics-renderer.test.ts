import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Scene } from 'three';
import { defaultCameraLens } from '../src/core/cameraOptics';
import { makeCamera, makeProject } from '../src/core/project';
import { applyCameraLens, lensBlurScale, splatLensSettings } from '../src/scene/cameraOptics';
import { createShotCamera } from '../src/scene/shotCamera';
import { sampleGuideScene } from '../src/scene/guideScene';

describe('film camera optics', () => {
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
