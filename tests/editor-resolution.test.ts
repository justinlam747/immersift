import { expect, it } from 'vitest';
import { editorPixelRatio, MAX_EDITOR_PIXELS, MAX_HIGH_QUALITY_PIXELS } from '../src/scene/editorResolution';

it('bounds editing pixels on high-density and large displays without upscaling low-density screens', () => {
  for (const [width, height, ratio] of [[1920, 1080, 2], [3840, 2160, 2], [1440, 1000, 2], [640, 360, 3]]) {
    const actual = editorPixelRatio(width, height, ratio);
    expect(width * height * actual ** 2).toBeLessThanOrEqual(MAX_EDITOR_PIXELS + 1e-6);
    expect(actual).toBeLessThanOrEqual(1.5);
  }
  expect(editorPixelRatio(1920, 1080, 2)).toBe(1);
  expect(editorPixelRatio(3840, 2160, 2)).toBe(.5);
  expect(editorPixelRatio(640, 360, 1)).toBe(1);
  expect(editorPixelRatio(640, 360, 2, true)).toBe(1);
});

it('uses more available detail in high quality while bounding the entire canvas', () => {
  for (const [width, height, ratio] of [[1920, 1080, 2], [3840, 2160, 2], [1440, 1000, 2], [640, 360, 3]]) {
    const actual = editorPixelRatio(width, height, ratio, true, 'high');
    expect(actual).toBeGreaterThan(editorPixelRatio(width, height, ratio, true));
    expect(width * height * actual ** 2).toBeLessThanOrEqual(MAX_HIGH_QUALITY_PIXELS + 1e-6);
    expect(actual).toBeLessThanOrEqual(2);
  }
  expect(editorPixelRatio(640, 360, 1, true, 'high')).toBe(1);
});
