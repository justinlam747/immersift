import { describe, expect, it } from 'vitest';
import { animationFromClip, insertClip, splitClip, transformClip, validateAnimation } from '../src/core/clips';
import { makeProject, parseProject, validateProject, type Project } from '../src/core/project';
import { defaultSquishyBall, makeSquishAnimation, makeSquishyBall, restSquish, sampleSquish, stepSquish, worldToSquishPoint } from '../src/core/squishyBall';

function recordedBall() {
  const ball = makeSquishyBall();
  const project: Project = { ...makeProject(), objects: [ball], duration: 8 };
  const asset = makeSquishAnimation(ball, 2, [
    { time: 0, point: [0, 0, 1], amount: 0 },
    { time: 1, point: [0, 0, 1], amount: .6 },
    { time: 2, point: [1, 0, 0], amount: 0 },
  ]);
  return { ball, asset, project: insertClip(project, asset, ball.id, 1) };
}

describe('squishy ball motion capture', () => {
  it('presses at the palm, recovers on release, and remains bounded through long gaps and deep contacts', () => {
    let state = restSquish();
    for (let frame = 0; frame < 30; frame++) state = stepSquish(state, [0, 0, .6], 1 / 30);
    expect(state.amount).toBeGreaterThan(.5);
    expect(state.point).toEqual([0, 0, 1]);
    state = stepSquish(state, [0, 0, 0], 10);
    expect(state.amount).toBeLessThanOrEqual(defaultSquishyBall.maxSquash);
    for (let frame = 0; frame < 90; frame++) state = stepSquish(state, undefined, 1 / 30);
    expect(state.amount).toBe(0);
    expect(state.velocity).toBe(0);
  });

  it('ignores remote or invalid contacts and keeps a finite surface direction after tracking loss', () => {
    expect(stepSquish(restSquish(), [0, 0, 2], 1)).toEqual(restSquish());
    expect(stepSquish(restSquish(), [NaN, 0, 1], 1)).toEqual(restSquish());
    const invalid = stepSquish({ point: [NaN, 0, 0], amount: NaN, velocity: Infinity }, undefined, 1 / 30);
    expect(invalid).toEqual(restSquish());
    expect(stepSquish(restSquish(), [0, 0, 0], 1 / 30).point).toEqual([0, 0, 1]);
    expect(stepSquish(restSquish(), [0, 0, .5], NaN).amount).toBe(0);
  });

  it('uses the same normalized contact with translated, rotated and scaled animated props', () => {
    const ball = makeSquishyBall([1, 2, 3]);
    ball.dimensions = [.6, .8, 1];
    ball.rotation = [0, 90, 0];
    ball.scale = [2, 1, 3];
    ball.globalPosition = [4, 0, 0];
    const project = { ...makeProject(), objects: [ball] };
    const point = worldToSquishPoint(project, 0, ball.id, [6.5, 2.4, 3])!;
    expect(point[0]).toBeCloseTo(0);
    expect(point[1]).toBeCloseTo(0);
    expect(point[2]).toBeCloseTo(1);
    expect(worldToSquishPoint(project, 0, 'missing', [0, 0, 0])).toBeUndefined();
  });

  it('preserves a captured contact through scene files, stretching, splitting and reusing a split block', () => {
    const { ball, project } = recordedBall();
    expect(parseProject(JSON.stringify(project))).toEqual(project);
    expect(sampleSquish(project, .5, ball.id)).toBeUndefined();
    expect(sampleSquish(project, 1.5, ball.id)?.amount).toBeCloseTo(.3);
    const stretched = transformClip(project, project.clips![0].id, 1, 4);
    expect(sampleSquish(stretched, 3, ball.id)?.amount).toBeCloseTo(.6);
    const split = splitClip(stretched, stretched.clips![0].id, 2);
    for (let frame = 0; frame <= 150; frame++) {
      expect(sampleSquish(split, frame / 30, ball.id)).toEqual(sampleSquish(stretched, frame / 30, ball.id));
    }
    const saved = animationFromClip(split, split.clips![1]);
    const replay = insertClip({ ...makeProject(), objects: [ball] }, saved, ball.id, 0);
    expect(sampleSquish(replay, 1, ball.id)).toEqual(sampleSquish(split, 3, ball.id));
    replay.clips![0].deformation!.samples[0].amount = .5;
    expect(split.clips![1].deformation!.samples[0].amount).toBe(0);
  });

  it('keeps optional transform anchors and neutral endpoints in a deformation-only animation', () => {
    const { ball, asset } = recordedBall();
    const anchored = makeSquishAnimation(ball, 2, asset.deformation!.samples, { position: [1, 2, 3], rotation: [0, 45, 0], scale: [1, 1, 1] });
    expect(validateAnimation(asset).tracks).toEqual([]);
    expect(validateAnimation(anchored).tracks.map(track => track.keys[0].value)).toEqual([[1, 2, 3], [0, 45, 0], [1, 1, 1]]);
  });

  it('resamples irregular phone timestamps onto the scene frame grid', () => {
    const ball = makeSquishyBall();
    const asset = makeSquishAnimation(ball, 1, [
      { time: 0, point: [0, 0, 1], amount: 0 },
      { time: .47, point: [0, 0, 1], amount: .6 },
      { time: 1, point: [0, 0, -1], amount: 0 },
    ]);
    expect(asset.deformation!.samples).toHaveLength(31);
    expect(validateAnimation(asset).deformation!.samples[15].amount).toBeCloseTo(.6 * .5 / .53);
    expect(asset.deformation!.samples.every(sample => Number.isFinite(Math.hypot(...sample.point)))).toBe(true);
    expect(asset.deformation!.samples[30]).toEqual({ time: 1, point: [0, 0, -1], amount: 0 });
  });

  it('uses clip velocity timing for deformation as well as transforms', () => {
    const { project, ball } = recordedBall();
    const clip = project.clips![0];
    clip.velocityKeys = [{ id: 'slow', time: 0, speed: 0 }, { id: 'fast', time: 2, speed: 2 }];
    expect(sampleSquish(project, 2, ball.id)?.amount).toBeCloseTo(.3);
    expect(sampleSquish(project, 3, ball.id)?.amount).toBe(0);
  });

  it('rejects invalid material values, malformed points, duplicate times and unbounded recordings', () => {
    const { ball, project, asset } = recordedBall();
    expect(() => validateProject({ ...project, objects: [{ ...ball, squishy: { ...defaultSquishyBall, damping: NaN } }] })).toThrow('settings');
    expect(() => validateProject({ ...project, objects: [{ ...ball, geometry: undefined }] })).toThrow('sphere');
    for (const sample of [
      { time: 0, point: [0, 0, 1], amount: Infinity },
      { time: 0, point: [0, 0, 0], amount: .5 },
      { time: 0, point: [0, 0, 2], amount: .5 },
      { time: 1 / 60, point: [0, 0, 1], amount: .5 },
      { time: 3, point: [0, 0, 1], amount: .5 },
    ]) expect(() => validateAnimation({ ...asset, deformation: { samples: [sample] } })).toThrow();
    expect(() => validateAnimation({ ...asset, kind: 'humanoid' })).toThrow('prop');
    expect(() => validateAnimation({ ...asset, deformation: { samples: [asset.deformation!.samples[0], asset.deformation!.samples[0]] } })).toThrow();
    expect(() => validateAnimation({ ...asset, deformation: { samples: Array.from({ length: 1802 }, (_, index) => ({ time: index / 30, point: [0, 0, 1], amount: 0 })) } })).toThrow();
  });
});
