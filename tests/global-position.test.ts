import { sampleProposal } from './fixtures/proposal';
import { describe, expect, it } from 'vitest';
import { animationFromTracks, clipPreview, insertClip, splitClip } from '../src/core/clips';
import { makeObject, makeProject, objectPosition, parseProject, putKey, sample, translateObject, validateProject, type Vec3 } from '../src/core/project';
import { studio } from '../src/core/store';
import { staticSet } from '../src/core/sets';
import { projectPreview } from '../src/core/projectPreview';
import { applyDirectorActions, rebaseMotion } from '../src/core/director';
import { applyProposal } from '../src/core/proposals';

function motion() {
  return putKey(putKey(makeProject(), 'model', 'position', 0, [1, 0, 0], 'linear'), 'model', 'position', 5, [6, 0, 2], 'linear');
}

describe('global object position', () => {
  it('moves every manual frame without modifying keys or other objects', () => {
    const p = motion(); p.objects.push(makeObject('box'));
    const before = structuredClone(p), delta: Vec3 = [3, 2, -4];
    const moved = translateObject(p, p.objects[0].id, delta);
    expect(p).toEqual(before); expect(moved.tracks).toEqual(p.tracks);
    for (let frame = 0; frame <= 150; frame++) {
      expect(sample(moved, 'model', 'position', frame / 30)).toEqual(sample(p, 'model', 'position', frame / 30).map((v, axis) => v + delta[axis]));
    }
    expect(sample(moved, 'model', 'position', 3, p.objects[1].id)).toEqual(p.objects[1].position);
    expect(parseProject(JSON.stringify(moved))).toEqual(moved);
  });
  it('moves all blocks and their holds while leaving animation data unchanged', () => {
    const asset = animationFromTracks(motion(), 'humanoid', 'Walk', 'edited');
    const p = insertClip({ ...makeProject(), duration: 10 }, asset, 'humanoid', 1);
    // Split the actual block, keeping its original source windows.
    const split = splitClip(p, p.clips![0].id, 3);
    const moved = translateObject(split, 'humanoid', [4, 0, 0]);
    expect(moved.clips).toEqual(split.clips);
    for (let frame = 0; frame <= 300; frame++) expect(sample(moved, 'model', 'position', frame / 30)[0]).toBeCloseTo(sample(split, 'model', 'position', frame / 30)[0] + 4);
  });
  it('groups repeated whole-object gizmo updates into one undoable placement', () => {
    const p = motion(); studio.openProject(p); studio.selectObject('humanoid'); studio.seek(2);
    const start = sample(p, 'model', 'position', 2);
    studio.begin(); studio.setTransformValue([start[0] + 2, 0, start[2]], undefined, true);
    studio.setTransformValue([start[0] + 4, 0, start[2]], undefined, true); studio.end();
    const moved = studio.get().project;
    expect(moved.tracks).toEqual(p.tracks); expect(moved.objects[0].globalPosition![0]).toBeCloseTo(4);
    expect(moved.objects[0].globalPosition!.slice(1)).toEqual([0, 0]);
    studio.undo(); expect(studio.get().project).toEqual(p);
    studio.redo(); expect(studio.get().project).toEqual(moved);
  });
  it('edits block position keys relative to placement and adds world-space keys without double offset', () => {
    const base = insertClip(makeProject(), animationFromTracks(motion(), 'humanoid', 'Walk', 'edited'), 'humanoid', 0);
    const p = translateObject(base, 'humanoid', [4, 0, 0]);
    studio.openProject(p); studio.selectClip(p.clips![0].id, true); studio.seek(0);
    studio.setTransformValue([2, 0, 0]);
    expect(studio.get().project.clips![0].tracks[0].keys[0].value).toEqual([2, 0, 0]);
    expect(sample(studio.get().project, 'model', 'position', 0)).toEqual([6, 0, 0]);
    expect(sample(studio.get().project, 'model', 'position', 5)).toEqual([10, 0, 2]);
    studio.seek(2); const world = sample(studio.get().project, 'model', 'position', 2); studio.addKey();
    expect(sample(studio.get().project, 'model', 'position', 2)).toEqual(world);
    expect(studio.get().project.objects[0].globalPosition).toEqual([4, 0, 0]);
  });
  it('moves the whole object from the position shown in an isolated block preview', () => {
    const asset = animationFromTracks(motion(), 'humanoid', 'Walk', 'edited');
    const p = insertClip(insertClip({ ...makeProject(), duration: 10 }, asset, 'humanoid', 0), asset, 'humanoid', 5);
    const clip = p.clips![1]; studio.openProject(p); studio.selectClip(clip.id, true); studio.patch({ time: 2 }); studio.select('model', 'position');
    const origin = sample(clipPreview(p, clip.id), 'model', 'position', 2);
    studio.setTransformValue([origin[0] + 4, origin[1], origin[2]], undefined, true);
    expect(studio.get().project.objects[0].globalPosition).toEqual([4, 0, 0]);
    expect(studio.get().project.clips).toEqual(p.clips);
  });
  it('bakes placement once into set snapshots and project previews', () => {
    const moved = translateObject(motion(), 'humanoid', [4, 0, 2]);
    const expected = sample(moved, 'model', 'position', 0), set = staticSet(moved, 'Moved set');
    expect(sample(set, 'model', 'position', 0, set.objects[0].id)).toEqual(expected);
    expect(projectPreview(moved).objects[0].position).toEqual(expected);
    expect(objectPosition(moved.objects[0])).toEqual([4, 0, 2]);
  });
  it('anchors new generated motion and Director world-space keys without applying placement twice', () => {
    const moved = translateObject(makeProject(), 'humanoid', [4, 0, 2]);
    const asset = animationFromTracks(motion(), 'humanoid', 'Walk', 'ai');
    const anchored = rebaseMotion(asset, moved, 0);
    const replay = insertClip(moved, anchored, 'humanoid', 0);
    expect(sample(replay, 'model', 'position', 0)).toEqual([4, 0, 2]);
    expect(sample(replay, 'model', 'position', 5)).toEqual([9, 0, 4]);
    const directed = applyDirectorActions(moved, [{ kind: 'animate', objectId: 'humanoid', name: 'Walk', start: 0, duration: 5,
      tracks: [{ target: 'model', channel: 'position', keys: [{ time: 0, value: [4, 0, 2], ease: 'linear' }, { time: 5, value: [8, 0, 2], ease: 'linear' }] }] }]);
    expect(sample(directed, 'model', 'position', 5)).toEqual([8, 0, 2]);
    const proposed = applyProposal(moved, sampleProposal(moved, 'movement', 'move', 'humanoid'));
    expect(sample(proposed, 'model', 'position', 2.5)).toEqual([5, 0, 2]);
  });
  it('rejects invalid global positions and preserves legacy coordinates', () => {
    const p = motion(); expect(parseProject(JSON.stringify(p))).toEqual(p);
    for (const globalPosition of [[Infinity, 0, 0], [1, 2], [10001, 0, 0]]) expect(() => validateProject({ ...p, objects: [{ ...p.objects[0], globalPosition }] })).toThrow();
    expect(() => translateObject(p, 'missing', [1, 0, 0])).toThrow();
    expect(() => translateObject(translateObject(p, 'humanoid', [10000, 0, 0]), 'humanoid', [1, 0, 0])).toThrow();
  });
});
