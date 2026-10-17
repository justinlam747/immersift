import { describe, expect, it } from 'vitest';
import { bodyPoseTake, previewBodyPose } from '../src/core/bodyRecording';
import { clipPreview, insertClip } from '../src/core/clips';
import { FINGER_JOINTS } from '../src/core/fingerRig';
import { BONES, HUMANOID_ID, makeProject, parseProject, sample, sampleHumanoidPose } from '../src/core/project';

describe('full-body animation serialization', () => {
  it('captures complete canonical rotations, holds the final frame, and owns its keyframe values', () => {
    const first = sampleHumanoidPose(makeProject(), 0), last = { ...first, 'arm.L': [-70, 0, 25] as [number, number, number] };
    const asset = bodyPoseTake([{ time: 0, joints: first }, { time: .2, joints: last }], HUMANOID_ID, .3);
    expect(asset).toMatchObject({ kind: 'humanoid', source: 'edited', duration: .3 });
    expect(asset.tracks.map(track => track.target)).toEqual([...BONES, ...FINGER_JOINTS].map(bone => bone.id));
    for (const track of asset.tracks) {
      expect(track.channel).toBe('rotation'); expect(track.objectId).toBe(HUMANOID_ID);
      expect(track.keys[0].time).toBe(0); expect(track.keys.at(-1)!.time).toBe(.3);
      for (const key of track.keys) expect(key.time * 30).toBeCloseTo(Math.round(key.time * 30));
      expect(track.keys.at(-1)!.value).toEqual(track.keys.at(-2)!.value);
      expect(new Set(track.keys.map(key => key.id)).size).toBe(track.keys.length);
    }
    const saved = insertClip(makeProject(), asset, HUMANOID_ID, 1);
    expect(parseProject(JSON.stringify(saved))).toEqual(JSON.parse(JSON.stringify(saved)));
    sample(saved, 'arm.L', 'rotation', 1.3).forEach((value, axis) => expect(value).toBeCloseTo(last['arm.L'][axis]));
    asset.tracks.find(track => track.target === 'arm.L')!.keys[0].value[0] = 999;
    expect(first['arm.L'][0]).not.toBe(999);
  });

  it('rejects empty, too-short, unordered and non-finite takes before serialization', () => {
    const joints = sampleHumanoidPose(makeProject(), 0);
    expect(() => bodyPoseTake([], HUMANOID_ID, 1)).toThrow();
    expect(() => bodyPoseTake([{ time: 0, joints }], HUMANOID_ID, 1)).toThrow();
    for (const duration of [0, .09, NaN, Infinity]) expect(() => bodyPoseTake([{ time: 0, joints }, { time: .1, joints }], HUMANOID_ID, duration)).toThrow();
    expect(() => bodyPoseTake([{ time: .2, joints }, { time: .1, joints }], HUMANOID_ID, .3)).toThrow();
    expect(() => bodyPoseTake([{ time: 0, joints }, { time: .1, joints: { ...joints, 'hips': [NaN, 0, 0] } }], HUMANOID_ID, .3)).toThrow();
  });

  it('uses authored joint values in a transient preview without rewriting the source project', () => {
    const project = makeProject(); project.objects[0].pose = { 'finger.thumb.1.R': [35, 0, 0], 'head': [0, 15, 0] };
    const before = JSON.stringify(project), preview = previewBodyPose(project, HUMANOID_ID, 0, { 'arm.L': [-90, 0, 12] });
    expect(JSON.stringify(project)).toBe(before);
    expect(sample(preview, 'arm.L', 'rotation', 0)).toEqual([-90, 0, 12]);
    expect(sample(preview, 'head', 'rotation', 0)).toEqual([0, 15, 0]);
    expect(sample(preview, 'finger.thumb.1.R', 'rotation', 0)).toEqual([35, 0, 0]);
  });

  it('resamples fractional capture timestamps into valid timeline frames while preserving the last pose', () => {
    const first = sampleHumanoidPose(makeProject(), 0), last = { ...first, 'arm.L': [-80, 0, 20] as [number, number, number] };
    const asset = bodyPoseTake([{ time: 0, joints: first }, { time: .083, joints: first }, { time: .201, joints: last }, { time: .327, joints: last }], HUMANOID_ID, .327);
    for (const track of asset.tracks) {
      expect(track.keys[0].time).toBe(0);
      for (const key of track.keys) {
        expect(key.time * 30).toBeCloseTo(Math.round(key.time * 30));
        expect(key.time).toBeLessThanOrEqual(asset.duration);
      }
    }
    const saved = insertClip(makeProject(), asset, HUMANOID_ID, 1), clip = saved.clips![0];
    expect(clip.duration).toBeCloseTo(10 / 30);
    expect(parseProject(JSON.stringify(saved))).toEqual(JSON.parse(JSON.stringify(saved)));
    sample(clipPreview(saved, clip.id), 'arm.L', 'rotation', 1 + clip.duration)
      .forEach((value, axis) => expect(value).toBeCloseTo(last['arm.L'][axis]));
  });
});
