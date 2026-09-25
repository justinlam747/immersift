import { describe, expect, it } from 'vitest';
import { estimateVideoCost, formatVideoCost, videoDurationValid, videoModel } from '../src/core/videoModels';

describe('video estimates and supported clip lengths', () => {
  it('includes the guide in Seedance token billing at the output resolution', () => {
    const estimate = estimateVideoCost('seedance-fast', '720p', 5, 4.9)!;
    expect(estimate.outputUsd).toBeCloseTo(.72576);
    expect(estimate.guideUsd).toBeCloseTo(.7112448);
    expect(formatVideoCost(estimate)).toBe('$1.44 USD');
    expect(estimateVideoCost('seedance', '720p', 5)!.totalUsd).toBeCloseTo(1.8144);
    expect(estimateVideoCost('seedance-fast', '480p', 5)!.totalUsd).toBeLessThan(estimate.totalUsd);
  });
  it('uses Mini’s published input and output rates and scales with clip length', () => {
    expect(estimateVideoCost('seedance-mini', '480p', 5)).toMatchObject({ outputUsd: .3605, guideUsd: .2165 });
    expect(formatVideoCost(estimateVideoCost('seedance-mini', '720p', 5))).toBe('$1.24 USD');
    expect(estimateVideoCost('seedance-mini', '480p', 10)!.totalUsd).toBeCloseTo(1.154);
  });
  it('quotes the flat draft price at both resolutions and rejects unsupported durations', () => {
    expect(formatVideoCost(estimateVideoCost('ltx-draft', '480p', 2))).toBe('$0.04 USD');
    expect(formatVideoCost(estimateVideoCost('ltx-draft', '720p', 5))).toBe('$0.04 USD');
    for (const duration of [0, 1, 2.5, 6, 10, NaN, Infinity]) expect(estimateVideoCost('ltx-draft', '480p', duration)).toBeNull();
    expect(estimateVideoCost('seedance-fast', '480p', 3)).toBeNull();
    expect(estimateVideoCost('seedance-fast', '480p', 5, NaN)).toBeNull();
    expect(videoDurationValid('seedance-fast', 10)).toBe(true);
    expect(videoModel().id).toBe('seedance'); // Saved projects retain their original default.
  });
});
