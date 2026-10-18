import { afterEach, describe, expect, it, vi } from 'vitest';
import * as projectModule from '../src/core/project';
import { HUMANOID_ID, clipSceneTime, makeObject, makeProject, motionSceneTime, type AnimationClip, type Project, type Track } from '../src/core/project';
import { prepareTimelineKeyframes } from '../src/core/timelineKeyframes';
import { animationFromTracks, insertClip, splitClip, transformClip } from '../src/core/clips';

const positionLane = { target: 'model', channel: 'position' as const };
function track(objectId: string, target = 'model', channel: Track['channel'] = 'position'): Track {
  return { objectId, target, channel, keys: [0, 1, 4].map((time, index) => ({ id: `${objectId}-${target}-${channel}-${index}`, time, value: [0, index * 360, 0], ease: 'linear' })) };
}
function options(overrides: Partial<Parameters<typeof prepareTimelineKeyframes>[1]> = {}) {
  return { active: true, objectId: HUMANOID_ID, lanes: [positionLane], selected: 'model', channel: 'position' as const, ...overrides };
}

afterEach(() => vi.restoreAllMocks());

describe('timeline keyframe preparation', () => {
  it('does not inspect or convert source keyframes when the key editor is inactive', () => {
    const project = makeProject();
    Object.defineProperty(project, 'tracks', { get: () => { throw new Error('Unused keys were read'); } });
    const result = prepareTimelineKeyframes(project, options({ active: false }));
    expect(result.tracks).toEqual([]);
    expect(result.keyTimes).toEqual([]);
    expect(result.findSelectedKey('anything')).toBeUndefined();
  });

  it('converts only visible object lanes and reuses them for navigation and changing key selection', () => {
    const box = makeObject('box');
    const visible = track(HUMANOID_ID), head = track(HUMANOID_ID, 'head', 'rotation');
    const hiddenBone = track(HUMANOID_ID, 'leftHand', 'rotation'), otherObject = track(box.id);
    const project = { ...makeProject(), duration: 4, tracks: [visible, head, hiddenBone, otherObject], objects: [...makeProject().objects, box],
      velocities: [{ objectId: HUMANOID_ID, keys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 4, speed: 2 }] }] };
    const hiddenKeyTime = motionSceneTime(project, 1, HUMANOID_ID);
    const convert = vi.spyOn(projectModule, 'motionSceneTime');
    const result = prepareTimelineKeyframes(project, options({ lanes: [positionLane, { target: 'head', channel: 'rotation' }] }));
    expect(result.tracks.map(value => value.target)).toEqual(['model', 'head']);
    expect(convert).toHaveBeenCalledTimes(6);
    expect(result.keyTimes).toEqual(result.tracks[0].keys.map(key => key.time));
    for (const key of visible.keys) expect(result.findSelectedKey(key.id)?.value).toBe(key.value);
    expect(convert).toHaveBeenCalledTimes(6);
    expect(result.findSelectedKey(hiddenBone.keys[1].id)?.time).toBeCloseTo(hiddenKeyTime);
    expect(convert).toHaveBeenCalledTimes(7);
    expect(result.findSelectedKey(otherObject.keys[1].id)?.time).toBe(1);
    expect(convert).toHaveBeenCalledTimes(8);
    expect(visible.keys[1].time).toBe(1);
    expect(result.findSelectedKey('missing')).toBeUndefined();
  });

  it('keeps key navigation available for a selected channel outside the rendered lanes', () => {
    const project = { ...makeProject(), tracks: [track(HUMANOID_ID), track(HUMANOID_ID, 'model', 'rotation')] };
    const result = prepareTimelineKeyframes(project, options({ channel: 'rotation' }));
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].channel).toBe('position');
    expect(result.keyTimes).toEqual([0, 1, 4]);
    expect(result.findSelectedKey(project.tracks[1].keys[2].id)?.value).toEqual([0, 720, 0]);
  });

  it('preserves split and retimed clip key timing, trimming, full turns, and rotation paths', () => {
    const rotation = track(HUMANOID_ID, 'head', 'rotation');
    rotation.keys[1].rotationPath = [[0, 0, 0], [0, 360, 0]];
    const source: Project = { ...makeProject(), duration: 4, tracks: [track(HUMANOID_ID), rotation], velocities: [{ objectId: HUMANOID_ID,
      keys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 4, speed: 2 }] }] };
    let project = insertClip({ ...makeProject(), duration: 10 }, animationFromTracks(source, HUMANOID_ID, 'Take', 'edited'), HUMANOID_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 6);
    project = splitClip(project, project.clips![0].id, 3);
    const clip = project.clips![1];
    const expected = clip.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, time: clipSceneTime(clip, key.time) - clip.start }))
      .filter(key => key.time >= -1e-8 && key.time <= clip.duration + 1e-8) }));
    const before = structuredClone(clip);
    const convert = vi.spyOn(projectModule, 'clipSceneTime');
    const result = prepareTimelineKeyframes(project, options({ clip, lanes: clip.tracks.map(({ target, channel }) => ({ target, channel })) }));
    expect(result.tracks).toEqual(expected);
    expect(convert).toHaveBeenCalledTimes(clip.tracks.reduce((total, track) => total + track.keys.length, 0));
    for (const track of expected) for (const key of track.keys) expect(result.findSelectedKey(key.id)).toEqual(key);
    const excluded = clip.tracks.flatMap(track => track.keys).find(key => !expected.some(track => track.keys.some(value => value.id === key.id)));
    expect(excluded).toBeDefined();
    expect(result.findSelectedKey(excluded!.id)).toBeUndefined();
    expect(clip).toEqual(before);
    expect(result.tracks.find(track => track.target === 'head')?.keys.at(-1)?.value[1]).toBe(720);
  });

  it('does no clip conversion while inactive, including selection lookup', () => {
    const clip = { tracks: [track(HUMANOID_ID)] } as AnimationClip;
    const convert = vi.spyOn(projectModule, 'clipSceneTime');
    const result = prepareTimelineKeyframes(makeProject(), options({ clip, active: false }));
    expect(result.findSelectedKey(clip.tracks[0].keys[0].id)).toBeUndefined();
    expect(convert).not.toHaveBeenCalled();
  });
});
