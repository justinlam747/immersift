import { describe, expect, it } from 'vitest';
import { insertClip } from '../src/core/clips';
import { createMotionPreviewSampler } from '../src/core/motionPreview';
import { preparedMotion } from '../src/core/preparedMotion';
import { BONES, makeProject, sample, type AnimationAsset } from '../src/core/project';

describe('isolated workflow motion preview', () => {
  it('samples the prepared performance rather than the scene actor’s existing animation', () => {
    const animation = preparedMotion('walk', 2), before = structuredClone(animation);
    const preview = createMotionPreviewSampler(animation, { head: [12, 5, 1] });
    const project = insertClip(makeProject(), animation, 'humanoid', 0);
    for (const time of [0, .2, .5, .9, 1.2, 2]) for (const bone of BONES)
      expect(preview.sample(time)(bone.id, 'rotation')).toEqual(sample(project, bone.id, 'rotation', time));
    expect(preview.sample(.2)('thigh.L', 'rotation')).not.toEqual(preview.sample(.5)('thigh.L', 'rotation'));
    expect(animation).toEqual(before);
  });

  it('preserves retimed ranges, velocity windows, root travel, scale, and missing-bone fallback', () => {
    const animation: AnimationAsset = { id: 'ranged', name: 'Ranged motion', kind: 'humanoid', source: 'edited', duration: 4,
      range: { start: 1, end: 3, duration: 1 }, velocityKeys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 4, speed: 2 }],
      velocityWindow: { start: 0, end: 4, from: 0, to: 4 }, tracks: [
        { objectId: 'provider-actor', target: 'model', channel: 'position', keys: [{ id: 'p0', time: 0, value: [10, 0, -8], ease: 'linear' }, { id: 'p1', time: 4, value: [14, 2, -4], ease: 'linear' }] },
        { objectId: 'provider-actor', target: 'arm.R', channel: 'rotation', keys: [{ id: 'r0', time: 0, value: [0, 0, 0], ease: 'smooth' }, { id: 'r1', time: 4, value: [80, 20, -50], ease: 'linear' }] },
        { objectId: 'provider-actor', target: 'model', channel: 'scale', keys: [{ id: 's0', time: 0, value: [1, 1, 1], ease: 'linear' }, { id: 's1', time: 4, value: [1.5, 2, 1], ease: 'linear' }] },
      ] };
    const pose = { head: [12, 5, 1] as [number, number, number] }, before = structuredClone({ animation, pose });
    const project = makeProject(); project.objects[0].pose = pose;
    const scene = insertClip(project, animation, 'humanoid', 0), origin = sample(scene, 'model', 'position', 0);
    const preview = createMotionPreviewSampler(animation, pose);
    expect(preview.duration).toBe(1);
    expect(preview.sample(0)('model', 'position')).toEqual([0, 0, 0]);
    for (const time of [0, .1, .25, .7, 1]) {
      for (const [target, channel] of [['head', 'rotation'], ['arm.R', 'rotation'], ['model', 'scale']] as const)
        expect(preview.sample(time)(target, channel)).toEqual(sample(scene, target, channel, time));
      expect(preview.sample(time)('model', 'position')).toEqual(sample(scene, 'model', 'position', time).map((value, axis) => value - origin[axis]));
    }
    expect(preview.sample(-5)('arm.R', 'rotation')).toEqual(preview.sample(0)('arm.R', 'rotation'));
    expect(preview.sample(5)('arm.R', 'rotation')).toEqual(preview.sample(1)('arm.R', 'rotation'));
    expect({ animation, pose }).toEqual(before);
  });
});
