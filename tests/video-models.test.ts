import { describe, expect, it } from 'vitest';
import { VIDEO_MODELS, estimateVideoCost, formatVideoCost, videoDurationValid, videoModel } from '../src/core/videoModels';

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
  it('offers only Seedance models and handles removed saved selections', () => {
    expect(VIDEO_MODELS.map(model => model.id)).toEqual(['seedance-mini', 'seedance-fast', 'seedance']);
    expect(videoModel('ltx-draft').id).toBe('seedance-fast');
    for (const duration of [0, 1, 2.5, 11, NaN, Infinity]) expect(estimateVideoCost('seedance-fast', '480p', duration)).toBeNull();
    expect(estimateVideoCost('seedance-fast', '480p', 3)).toBeNull();
    expect(estimateVideoCost('seedance-fast', '480p', 5, NaN)).toBeNull();
    expect(videoDurationValid('seedance-fast', 10)).toBe(true);
    expect(videoModel().id).toBe('seedance'); // Saved projects retain their original default.
  });
});
