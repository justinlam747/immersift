import { expect, it } from 'vitest';
import { guideBitrate, guideDimensions, MAX_GUIDE_UPLOAD_BYTES } from '../src/core/guideQuality';
import { MAX_COMPOSITION_DURATION } from '../src/core/composition';

it('preserves legacy dimensions and supports full HD in both orientations', () => {
  expect(guideDimensions()).toEqual({ width: 1280, height: 720 });
  expect(guideDimensions('1080p')).toEqual({ width: 1920, height: 1080 });
  expect(guideDimensions('1080p', '9:16')).toEqual({ width: 1080, height: 1920 });
  expect(guideBitrate(1280, 720)).toBe(8_000_000);
  expect(guideBitrate(1080, 1920)).toBe(18_000_000);
  expect(MAX_GUIDE_UPLOAD_BYTES).toBeGreaterThan(guideBitrate(1920, 1080) / 8 * MAX_COMPOSITION_DURATION * 1.25);
});
