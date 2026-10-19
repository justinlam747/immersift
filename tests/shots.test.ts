import { describe, expect, it } from 'vitest';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeProject, parseProject, putKey, sample, validateProject, type Project } from '../src/core/project';
import { appendShot, createShotSequence, deleteShot, moveShot, replaceShotComposition, setShotCamera, shotAt, shotPlayback, splitShot, trimShot } from '../src/core/shots';

function animatedProject(): Project {
  let project = { ...makeProject(), camera: makeCamera() };
  project = putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear', undefined, HUMANOID_ID) as typeof project;
  return putKey(project, 'model', 'position', 5, [5, 0, 0], 'linear', undefined, HUMANOID_ID);
}

describe('nested shot editing', () => {
  it('seeds an independent source with the existing motion and a usable camera', () => {
    const source = animatedProject(), edit = createShotSequence(source), shot = edit.shots![0];
    expect(shot).toMatchObject({ duration: 5, sourceStart: 0, sourceEnd: 5, cameraId: CAMERA_ID });
    expect(sample(shot.composition, 'model', 'position', 2)).toEqual([2, 0, 0]);
    expect(shot.composition.tracks).not.toBe(source.tracks);
    expect(shot.composition).not.toHaveProperty('shots');
    expect(createShotSequence(makeProject()).camera).toBeDefined();
    expect(createShotSequence(edit)).toBe(edit);
    expect(parseProject(JSON.stringify(edit))).toEqual(edit);
  });

  it('splits source windows without changing easing, keys, or motion at the cut', () => {
    const edit = createShotSequence(animatedProject()), first = edit.shots![0];
    const cut = splitShot(edit, first.id, 2), [left, right] = cut.shots!;
    expect(left).toMatchObject({ id: first.id, duration: 2, sourceStart: 0, sourceEnd: 2 });
    expect(right).toMatchObject({ duration: 3, sourceStart: 2, sourceEnd: 5 });
    expect(right.id).not.toBe(left.id);
    expect(right.composition).toEqual(left.composition);
    expect(right.composition).not.toBe(left.composition);
    expect(cut.duration).toBe(5);
    expect(shotAt(cut, 2)).toMatchObject({ index: 1, start: 2, time: 2 });
    expect(shotAt(cut, 5)).toMatchObject({ index: 1, time: 5 });
    const at = shotPlayback(cut, 2.5);
    expect(sample(at.project, 'model', 'position', at.time)).toEqual([2.5, 0, 0]);
    expect(parseProject(JSON.stringify(cut))).toEqual(cut);
    expect(() => splitShot(edit, first.id, 0)).toThrow(/one frame/);
    expect(() => splitShot(edit, first.id, 5)).toThrow(/one frame/);
  });

  it('hard cuts to independent camera and object poses without interpolating between shots', () => {
    let edit = appendShot(animatedProject());
    const incoming = structuredClone(edit.shots![1].composition);
    incoming.camera!.position = [10, 2, 0];
    incoming.tracks = [];
    incoming.objects[0].position = [20, 0, 0];
    edit = replaceShotComposition(edit, edit.shots![1].id, incoming);
    expect(shotPlayback(edit, 4.99).project.camera!.position).not.toEqual([10, 2, 0]);
    expect(shotPlayback(edit, 5).project.camera!.position).toEqual([10, 2, 0]);
    expect(shotPlayback(edit, 5).project.objects[0].position).toEqual([20, 0, 0]);
    expect(shotPlayback(edit, 5).time).toBe(0);
    expect(shotPlayback(edit, 5).project).toBe(shotPlayback(edit, 6).project);
    expect(edit.shots![0].composition.camera!.position).not.toEqual([10, 2, 0]);
  });

  it('ripples trim, reorder, and delete operations while retaining source timing', () => {
    let edit = appendShot(animatedProject()), [first, second] = edit.shots!;
    edit = trimShot(edit, first.id, 1, 3);
    expect(edit.duration).toBe(7);
    expect(shotAt(edit, 1)?.time).toBe(2);
    expect(shotAt(edit, 2)).toMatchObject({ index: 1, time: 0 });
    edit = moveShot(edit, second.id, -1);
    expect(edit.shots!.map(shot => shot.id)).toEqual([second.id, first.id]);
    expect(shotAt(edit, 5)).toMatchObject({ shot: { id: first.id }, time: 1 });
    edit = deleteShot(edit, second.id);
    expect(edit.duration).toBe(2);
    expect(parseProject(JSON.stringify(edit))).toEqual(edit);
    edit = trimShot(edit, first.id, 1, 1 + 1 / 30);
    expect(edit.duration).toBeCloseTo(1 / 30);
    expect(() => validateProject(edit)).not.toThrow();
    edit = deleteShot(edit, first.id);
    expect(edit.shots).toBeUndefined();
    expect(edit.duration).toBe(5);
    expect(sample(edit, 'model', 'position', 5)).toEqual([5, 0, 0]);
  });

  it('preserves source trims while editing a precomp and rejects source truncation', () => {
    let edit = createShotSequence(animatedProject()), id = edit.shots![0].id;
    edit = trimShot(edit, id, 1, 4);
    const precomp = structuredClone(edit.shots![0].composition);
    precomp.camera!.position = [1, 1, 1];
    edit = replaceShotComposition(edit, id, precomp);
    expect(edit.shots![0]).toMatchObject({ sourceStart: 1, sourceEnd: 4, duration: 3, cameraId: CAMERA_ID });
    expect(() => replaceShotComposition(edit, id, { ...precomp, duration: 3 })).toThrow(/source window/);
    expect(() => trimShot(edit, id, -1, 2)).toThrow();
    expect(() => trimShot(edit, id, 0, 6)).toThrow();
    expect(() => trimShot(edit, id, 2, 2)).toThrow();
  });

  it('retains animation blocks and velocity sampling through cuts and short master trims', () => {
    const source = animatedProject();
    source.clips = [{ id: 'motion_clip', name: 'Walk', objectId: HUMANOID_ID, source: 'edited', start: 0, duration: 5,
      sourceDuration: 5, sourceStart: 0, sourceEnd: 5, tracks: structuredClone(source.tracks), velocityKeys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 5, speed: 2 }] }];
    source.tracks = [];
    let edit = createShotSequence(source);
    edit = splitShot(edit, edit.shots![0].id, 2);
    const at = shotPlayback(edit, 3);
    expect(sample(at.project, 'model', 'position', at.time)).toEqual(sample(source, 'model', 'position', 3));
    edit = deleteShot(edit, edit.shots![1].id);
    edit = trimShot(edit, edit.shots![0].id, 0, 1);
    expect(edit.duration).toBe(1);
    expect(() => validateProject(edit)).not.toThrow();
    expect(parseProject(JSON.stringify(edit)).shots![0].composition.clips).toEqual(source.clips);
  });

  it('uses named camera animation as the shot output while keeping the camera available', () => {
    let source = animatedProject();
    source.cameras = [{ ...makeCamera(), id: 'closeup', name: 'Close-up', position: [1, 2, 3] }];
    source = putKey(source, 'model', 'position', 0, [1, 2, 3], 'linear', undefined, 'closeup');
    source = putKey(source, 'model', 'position', 5, [2, 2, 3], 'linear', undefined, 'closeup');
    let edit = appendShot(source, 'closeup');
    expect(edit.shots![1].composition.camera!.position).toEqual([1, 2, 3]);
    expect(sample(edit.shots![1].composition, 'model', 'position', 2.5, CAMERA_ID)).toEqual([1.5, 2, 3]);
    expect(edit.shots![1].composition.cameras![0].id).toBe('closeup');
    edit = setShotCamera(edit, edit.shots![0].id, 'closeup');
    expect(edit.shots![0].cameraId).toBe('closeup');
    expect(() => validateProject(edit)).not.toThrow();
    expect(() => setShotCamera(edit, edit.shots![0].id, 'missing')).toThrow(/available camera/);
    const precomp = structuredClone(edit.shots![0].composition);
    precomp.cameras = [];
    precomp.tracks = precomp.tracks.filter(track => track.objectId !== 'closeup');
    edit = replaceShotComposition(edit, edit.shots![0].id, precomp);
    expect(edit.shots![0].cameraId).toBe(CAMERA_ID);
    expect(() => validateProject(edit)).not.toThrow();
  });

  it('restores the main camera after a named camera without replacing character edits', () => {
    let source = animatedProject();
    source.cameras = [{ ...makeCamera(), id: 'side', name: 'Side', position: [12, 3, 0] }];
    source = putKey(source, 'model', 'position', 0, [3, 2, 5], 'linear', undefined, CAMERA_ID);
    source = putKey(source, 'model', 'position', 5, [4, 2, 5], 'linear', undefined, CAMERA_ID);
    let edit = createShotSequence(source), id = edit.shots![0].id;
    edit = setShotCamera(edit, id, 'side');
    expect(edit.shots![0].composition.camera!.position).toEqual([12, 3, 0]);
    const composition = structuredClone(edit.shots![0].composition);
    composition.objects[0].globalPosition = [10, 0, 0];
    edit = replaceShotComposition(edit, id, composition);
    edit = setShotCamera(edit, id, CAMERA_ID);
    expect(edit.shots![0].cameraId).toBe(CAMERA_ID);
    expect(edit.shots![0].composition.objects[0].globalPosition).toEqual([10, 0, 0]);
    expect(sample(edit.shots![0].composition, 'model', 'position', 2.5, CAMERA_ID)).toEqual([3.5, 2, 5]);
    expect(() => validateProject(edit)).not.toThrow();
  });

  it('reuses the shared environment even when a shot retains an older background', () => {
    const edit = createShotSequence(animatedProject());
    edit.shots![0].composition.skybox = { assetId: 'old_sky', name: 'Old', rotation: 0, brightness: 1, lighting: true, showFloor: true };
    edit.skybox = { assetId: 'current_sky', name: 'Current', rotation: 0, brightness: 1, lighting: true, showFloor: true };
    expect(shotPlayback(edit, 0).project.skybox!.assetId).toBe('current_sky');
    expect(shotPlayback(edit, 1).project).toBe(shotPlayback(edit, 0).project);
    expect(shotPlayback(animatedProject(), 1).time).toBe(1);
    expect(shotAt(animatedProject(), 1)).toBeUndefined();
  });

  it('rejects corrupt sequence windows, recursion, duplicate IDs, and overlong edits', () => {
    const edit = appendShot(animatedProject());
    const corrupt = (change: (project: Project) => void) => { const next = structuredClone(edit); change(next); return () => validateProject(next); };
    expect(corrupt(next => { next.duration++; })).toThrow(/duration/);
    expect(corrupt(next => { next.shots![0].duration = Infinity; })).toThrow();
    expect(corrupt(next => { next.shots![1].id = next.shots![0].id; })).toThrow();
    expect(corrupt(next => { next.shots![0].sourceEnd = 6; next.shots![0].duration = 6; next.duration = 11; })).toThrow(/window/);
    expect(corrupt(next => { (next.shots![0].composition as Project).shots = []; })).toThrow(/only its composition/);
    expect(corrupt(next => { next.shots![0].composition.id = 'other_project'; })).toThrow(/window/);
    expect(corrupt(next => { next.shots![0].cameraId = 'missing'; })).toThrow(/camera reference/);
    let full = createShotSequence({ ...makeProject(), duration: 60 });
    expect(() => appendShot(full)).toThrow(/60 seconds/);
    full = splitShot(full, full.shots![0].id, 30);
    expect(full.duration).toBe(60);
    expect(() => validateProject(full)).not.toThrow();
  });
});
