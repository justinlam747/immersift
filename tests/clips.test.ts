import { describe, expect, it } from 'vitest';
import { animationFromClip, clipPreview, insertClip, saveUnblockedKeyframes, splitClip, transformClip, validateAnimation } from '../src/core/clips';
import { HUMANOID_ID, clipSourceTime, makeProject, parseProject, putKey, sample, validateProject } from '../src/core/project';
import { loadSpiderDemo, spiderAnimations } from '../src/core/spiderDemo';
import { sceneSignature } from '../src/core/proposals';

describe('animation blocks', () => {
  it('plays the three cached actions without a provider and preserves them through scene files', () => {
    const project = loadSpiderDemo(makeProject());
    expect(project.clips?.map(clip => [clip.name, clip.start, clip.duration])).toEqual([['Drop to floor', 0, 2], ['Shoot web', 2, 1.5], ['Swing and land', 3.5, 5.5]]);
    expect(sample(project, 'model', 'position', 0)[1]).toBeGreaterThan(3);
    expect(sample(project, 'model', 'position', 2)[1]).toBe(0);
    expect(sample(project, 'model', 'position', 5)[1]).toBeGreaterThan(1);
    expect(sample(project, 'model', 'position', 9)).toEqual([3, 0, 0]);
    expect(parseProject(JSON.stringify(project))).toEqual(project);
  });
  it('stretching changes the speed without modifying source keys', () => {
    const project = insertClip(makeProject(), spiderAnimations[0], HUMANOID_ID, 1);
    const clip = project.clips![0];
    const stretched = transformClip(project, clip.id, 1, 4);
    expect(stretched.clips![0].tracks).toEqual(clip.tracks);
    expect(sample(stretched, 'model', 'position', 3)).toEqual(sample(project, 'model', 'position', 2));
    expect(sample(stretched, 'model', 'position', 0)).toEqual([0, 0, 0]);
    expect(sample(stretched, 'model', 'position', 5)).toEqual(sample(stretched, 'model', 'position', 6));
  });
  it('split preserves every sampled value, including smooth interpolation and authored turns', () => {
    let source = putKey(makeProject(), 'model', 'rotation', 0, [0, 0, 0]);
    source = putKey(source, 'model', 'rotation', 5, [0, 720, 0], 'smooth', Array.from({ length: 9 }, (_, i) => [0, i * 90, 0]));
    const asset = validateAnimation({ id: 'turn', name: 'Turn', kind: 'humanoid', source: 'edited', duration: 5, tracks: source.tracks });
    let project = insertClip({ ...makeProject(), duration: 10 }, asset, HUMANOID_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 7);
    const split = splitClip(project, project.clips![0].id, 3.3);
    for (let frame = 0; frame <= 300; frame++) {
      sample(split, 'model', 'rotation', frame / 30).forEach((value, axis) => expect(value).toBeCloseTo(sample(project, 'model', 'rotation', frame / 30)[axis], 8));
    }
    expect(split.clips![0].sourceEnd).toBe(split.clips![1].sourceStart);
    expect(split.clips![0].tracks[0].keys[0].id).not.toBe(split.clips![1].tracks[0].keys[0].id);
  });
  it('caches a shortened or split window independently, with matching replay', () => {
    const project = insertClip({ ...makeProject(), duration: 10 }, spiderAnimations[2], HUMANOID_ID, 0);
    const cut = splitClip(project, project.clips![0].id, 2.3), original = cut.clips![1];
    const asset = animationFromClip(cut, original);
    const replay = insertClip({ ...makeProject(), duration: 10 }, asset, HUMANOID_ID, 0);
    for (let frame = 0; frame < 90; frame++) {
      const a = sample(replay, 'model', 'position', frame / 30), b = sample(cut, 'model', 'position', original.start + frame / 30);
      a.forEach((value, axis) => expect(value).toBeCloseTo(b[axis], 8));
    }
    replay.clips![0].tracks[0].keys[0].value[0] = 123;
    expect(original.tracks[0].keys[0].value[0]).not.toBe(123);
    expect(asset.web).toEqual(original.web);
  });
  it('rejects overlaps, invalid sources and incompatible objects, and prevents truncated blocks', () => {
    const project = loadSpiderDemo(makeProject());
    expect(() => transformClip(project, project.clips![0].id, 1, 2)).toThrow();
    expect(() => validateProject({ ...project, duration: 5 })).toThrow();
    expect(() => splitClip(project, project.clips![0].id, 0)).toThrow();
    expect(() => validateProject({ ...project, clips: [{ ...project.clips![0], sourceEnd: Infinity }] })).toThrow();
    expect(() => insertClip(project, spiderAnimations[0], 'missing', 0)).toThrow();
    expect(() => validateAnimation({ ...spiderAnimations[0], tracks: [{ ...spiderAnimations[0].tracks[0], target: 'unknown' }] })).toThrow();
  });
  it('retiming invalidates guide output and source time clamps during a hold', () => {
    const project = insertClip(makeProject(), spiderAnimations[0], HUMANOID_ID, 0);
    const changed = transformClip(project, project.clips![0].id, 1, 2);
    expect(sceneSignature(project)).not.toBe(sceneSignature(changed));
    expect(clipSourceTime(changed.clips![0], 5)).toBe(2);
  });
  it('supports ease-in and ease-out inside independently timed blocks', () => {
    let source = putKey(makeProject(), 'model', 'position', 0, [0, 0, 0], 'ease-in');
    source = putKey(source, 'model', 'position', 2, [4, 0, 0]);
    expect(sample(source, 'model', 'position', 1)[0]).toBe(1);
    source.tracks[0].keys[0].ease = 'ease-out';
    expect(sample(source, 'model', 'position', 1)[0]).toBe(3);
    expect(parseProject(JSON.stringify(source))).toEqual(source);
  });
  it('shows the edited block at its final frame instead of sampling the next block', () => {
    const project = loadSpiderDemo(makeProject()), clip = project.clips![0];
    clip.tracks[0].keys.at(-1)!.value = [9, 0, 0];
    expect(sample(project, 'model', 'position', 2)).toEqual([-2, 0, 0]);
    expect(sample(clipPreview(project, clip.id), 'model', 'position', 2)).toEqual([9, 0, 0]);
    expect(project.clips).toHaveLength(3);
  });
  it('preserves held raw poses outside a replacement gap even when every key is inside it', () => {
    let original = putKey(makeProject(), 'model', 'position', 2.2, [2, 0, 0], 'smooth');
    original = putKey(original, 'model', 'position', 2.8, [8, 0, 0]);
    const replacement = validateAnimation({ id: 'replacement', name: 'Replacement', kind: 'humanoid', source: 'edited', duration: 1,
      tracks: [{ objectId: HUMANOID_ID, target: 'model', channel: 'position', keys: [{ id: 'replacement-key', time: 0, value: [20, 0, 0], ease: 'linear' }] }] });
    const saved = saveUnblockedKeyframes(original, HUMANOID_ID, 2, 3);
    const edited = parseProject(JSON.stringify(insertClip(saved, replacement, HUMANOID_ID, 2)));
    expect(saved.tracks).toEqual([]);
    expect(saved.clips?.map(clip => [clip.start, clip.duration])).toEqual([[0, 2], [3, 2]]);
    for (let frame = 0; frame <= 150; frame++) {
      const time = frame / 30;
      if (time < 2 || time >= 3) expect(sample(edited, 'model', 'position', time)).toEqual(sample(original, 'model', 'position', time));
    }
    expect(sample(edited, 'model', 'position', 2.5)).toEqual([20, 0, 0]);
  });
  it('preserves interpolation and the final one-frame span around gap-boundary keys', () => {
    let original = putKey(makeProject(), 'model', 'rotation', 0, [0, 0, 0], 'smooth');
    original = putKey(original, 'model', 'rotation', 2, [0, 90, 0], 'ease-in');
    original = putKey(original, 'model', 'rotation', 149 / 30, [0, 180, 0], 'ease-out');
    original = putKey(original, 'model', 'rotation', 5, [0, 270, 0]);
    const saved = saveUnblockedKeyframes(original, HUMANOID_ID, 2, 149 / 30);
    expect(saved.clips).toHaveLength(2);
    for (const time of [0, .5, 1.5, 149 / 30, 4.99, 5])
      sample(saved, 'model', 'rotation', time).forEach((value, axis) => expect(value).toBeCloseTo(sample(original, 'model', 'rotation', time)[axis], 8));
  });
  it('preserves raw motion before an existing clip without overlapping or reviving shadowed keys', () => {
    let raw = putKey(makeProject(), 'model', 'position', 0, [0, 0, 0], 'smooth');
    raw = putKey(raw, 'model', 'position', 5, [10, 0, 0]);
    const existing = validateAnimation({ id: 'existing', name: 'Existing', kind: 'humanoid', source: 'edited', duration: 1,
      tracks: [{ objectId: HUMANOID_ID, target: 'model', channel: 'position', keys: [{ id: 'existing-key', time: 0, value: [20, 0, 0], ease: 'linear' }] }] });
    const original = insertClip(raw, existing, HUMANOID_ID, 3), existingClip = original.clips![0];
    const saved = saveUnblockedKeyframes(original, HUMANOID_ID, 1, 2);
    expect(saved.clips?.map(clip => [clip.start, clip.duration])).toEqual([[0, 1], [2, 1], [3, 1]]);
    expect(saved.clips?.find(clip => clip.id === existingClip.id)).toEqual(existingClip);
    for (const time of [0, .5, 2, 2.5, 3, 4, 5])
      expect(sample(saved, 'model', 'position', time)).toEqual(sample(original, 'model', 'position', time));
    const afterExisting = saveUnblockedKeyframes(original, HUMANOID_ID, 4, 5);
    expect(afterExisting.clips?.map(clip => [clip.start, clip.duration])).toEqual([[0, 3], [3, 1]]);
    expect(sample(afterExisting, 'model', 'position', 4.5)).toEqual([20, 0, 0]);
  });
});
