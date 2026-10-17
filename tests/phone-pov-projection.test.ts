import { expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { handCameraPoint, type PhoneHands } from '../src/core/phoneHands';
import { applyPhonePovProjection, phonePovFrameInPane, phonePovOptics } from '../src/scene/phonePovProjection';
import { cameraFrameInPane } from '../src/scene/splitView';
import { SHOT_ASPECT } from '../src/scene/shotCamera';

it.each([
  { intrinsics: [.72, 1.3, .5, .5], aspect: 16 / 9 },
  { intrinsics: [1.12, 1.55, .43, .57], aspect: 4 / 3 },
  { intrinsics: [.9, .8, .66, .32], aspect: .75 },
])('projects hand rays onto their original RGB coordinates, including principal point: %j', ({ intrinsics, aspect }) => {
  const capture = intrinsics as PhoneHands['intrinsics'], camera = new PerspectiveCamera(65, SHOT_ASPECT, .03, 60);
  applyPhonePovProjection(camera, phonePovOptics(capture, { width: aspect * 320, height: 320 }));
  camera.updateMatrixWorld(true);
  expect(camera.aspect).toBeCloseTo(aspect);
  for (const near of [.03, .08]) {
    // Render-distance updates must preserve the physical projection without reapplying optics.
    camera.near = near; camera.far = 160; camera.updateProjectionMatrix();
    for (const u of [.05, .5, .95]) for (const v of [.05, .5, .95]) {
      const point = handCameraPoint([u, v], capture, .6), ndc = point.clone().project(camera);
      expect((ndc.x + 1) / 2).toBeCloseTo(u, 10); expect((1 - ndc.y) / 2).toBeCloseTo(v, 10);
      expect(ndc.clone().unproject(camera).distanceTo(point)).toBeLessThan(1e-10);
    }
  }
});
it('corrects the image-space displacement from a fixed 65 degree camera and restores its fallback when evidence disappears', () => {
  const camera = new PerspectiveCamera(65, SHOT_ASPECT, .03, 60), baseline = camera.projectionMatrix.clone();
  const intrinsics: PhoneHands['intrinsics'] = [.8, 1.4, .44, .55];
  const ray = handCameraPoint([.15, .8], intrinsics, .5), before = ray.clone().project(camera);
  expect(Math.hypot((before.x + 1) / 2 - .15, (1 - before.y) / 2 - .8)).toBeGreaterThan(.1);
  applyPhonePovProjection(camera, phonePovOptics(intrinsics, { width: 640, height: 480 }));
  const corrected = ray.clone().project(camera);
  expect((corrected.x + 1) / 2).toBeCloseTo(.15, 10); expect((1 - corrected.y) / 2).toBeCloseTo(.8, 10);
  applyPhonePovProjection(camera);
  expect(camera.fov).toBe(65); expect(camera.aspect).toBe(SHOT_ASPECT); expect(camera.view).toBeNull();
  expect(camera.projectionMatrix.elements).toEqual(baseline.elements);
});
it('uses square-pixel aspect without RGB dimensions and rejects malformed intrinsic evidence', () => {
  expect(phonePovOptics([.75, 1, .5, .5])?.aspect).toBeCloseTo(4 / 3);
  expect(phonePovOptics([.75, 1, .5, .5], { width: NaN, height: 480 })?.aspect).toBeCloseTo(4 / 3);
  expect(phonePovOptics([0, 1, .5, .5])).toBeUndefined(); expect(phonePovOptics([1, 1, 2, .5])).toBeUndefined();
  const camera = new PerspectiveCamera(80, 1, .03, 60);
  applyPhonePovProjection(camera, { intrinsics: [NaN, 1, .5, .5], aspect: 1 });
  expect(camera.fov).toBe(65); expect(camera.projectionMatrix.elements.every(Number.isFinite)).toBe(true);
});
it('fits the complete RGB aspect into shifted viewport panes and retains the existing default frame', () => {
  const pane = { x: 400, y: 20, width: 640, height: 500 };
  const frame = phonePovFrameInPane(pane, 4 / 3);
  expect(frame.width / frame.height).toBeCloseTo(4 / 3);
  expect(frame.x).toBeGreaterThanOrEqual(pane.x); expect(frame.x + frame.width).toBeLessThanOrEqual(pane.x + pane.width);
  expect(frame.y).toBeGreaterThanOrEqual(pane.y); expect(frame.y + frame.height).toBeLessThanOrEqual(pane.y + pane.height);
  expect(phonePovFrameInPane(pane)).toEqual(cameraFrameInPane(pane));
  expect(phonePovFrameInPane(pane, SHOT_ASPECT, .5, 100, -25)).toEqual(cameraFrameInPane(pane, .5, 100, -25));
  const portrait = phonePovFrameInPane(pane, .75, .7);
  expect(portrait.width / portrait.height).toBeCloseTo(.75);
  expect(new Vector3(portrait.width, portrait.height, 0).toArray().every(Number.isFinite)).toBe(true);
});
