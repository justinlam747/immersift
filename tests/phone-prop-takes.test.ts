import { beforeEach, describe, expect, it } from 'vitest';
import { insertClip } from '../src/core/clips';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeObject, makeProject, parseProject, sample, type AnimationAsset } from '../src/core/project';
import { studio } from '../src/core/store';

const cup = () => ({ ...makeObject('box'), id: 'cup', name: 'Cup', dimensions: [.12, .18, .12] as [number, number, number], position: [.3, 1, -.4] as [number, number, number] });
const scene = () => ({ ...makeProject(), camera: makeCamera(), objects: [...makeProject().objects, cup(), { ...makeObject('box'), id: 'table', name: 'Table' }] });
const key = (id: string, time: number, value: [number, number, number]) => ({ id, time, value, ease: 'linear' as const });
const armTake = (): AnimationAsset => ({ id: 'arm-take', name: 'Reach and grip', source: 'edited', kind: 'humanoid', duration: 1,
  tracks: [{ objectId: HUMANOID_ID, target: 'arm.L', channel: 'rotation', keys: [key('arm-start', 0, [0, 0, 12]), key('arm-end', 1, [-60, 0, 20])] }] });
const cupTake = (): AnimationAsset => ({ id: 'cup-take', name: 'Cup grab', source: 'edited', kind: 'box', duration: 1,
  tracks: [{ objectId: 'cup', target: 'model', channel: 'position', keys: [key('cup-start', 0, [.3, 1, -.4]), key('cup-end', 1, [.5, 1.4, -.2])] },
    { objectId: 'cup', target: 'model', channel: 'rotation', keys: [key('cup-turn-start', 0, [0, 0, 0]), key('cup-turn-end', 1, [0, 20, 0])] }] });

describe('recorded phone prop interaction', () => {
  beforeEach(() => { studio.openProject(scene()); studio.patch({ exporting: false, phoneControl: false }); });

  it('records character and cup together, preserves other motion, and replays after undo, redo and reload', () => {
    const project = scene();
    project.tracks = [{ objectId: 'cup', target: 'model', channel: 'position', keys: [key('existing-cup-start', 0, [.3, 1, -.4]), key('existing-cup-end', 5, [.9, 1, -.4])] },
      { objectId: 'table', target: 'model', channel: 'rotation', keys: [key('table-turn', 0, [0, 15, 0])] }];
    studio.openProject(project);
    const initial = studio.get().project;
    const id = studio.recordPhoneTake(armTake(), 1, initial, HUMANOID_ID, { objectTakes: [{ objectId: 'cup', asset: cupTake() }] });
    const recorded = studio.get().project;
    expect(studio.get().undoCount).toBe(1);
    expect(recorded.clips!.find(clip => clip.id === id)).toMatchObject({ objectId: HUMANOID_ID, start: 1, duration: 1 });
    expect(recorded.clips!.filter(clip => clip.objectId === 'cup').map(clip => [clip.start, clip.duration])).toEqual([[0, 1], [1, 1], [2, 3]]);
    expect(sample(recorded, 'model', 'position', 1.5, 'cup')).toEqual([.4, 1.2, -.30000000000000004]);
    expect(sample(recorded, 'model', 'rotation', 1.5, 'cup')[1]).toBeCloseTo(10);
    expect(sample(recorded, 'arm.L', 'rotation', 2, HUMANOID_ID)[0]).toBeCloseTo(-60);
    expect(sample(recorded, 'model', 'position', .5, 'cup')).toEqual(sample(initial, 'model', 'position', .5, 'cup'));
    expect(sample(recorded, 'model', 'position', 4, 'cup')).toEqual(sample(initial, 'model', 'position', 4, 'cup'));
    expect(recorded.tracks.filter(track => track.objectId === 'table')).toEqual(initial.tracks.filter(track => track.objectId === 'table'));
    expect(recorded.objects).toEqual(initial.objects);
    studio.undo();
    expect(studio.get().project).toEqual(initial);
    studio.redo();
    expect(studio.get().project).toEqual(recorded);
    studio.openProject(parseProject(JSON.stringify(recorded)));
    expect(sample(studio.get().project, 'model', 'position', 1.5, 'cup')).toEqual(sample(recorded, 'model', 'position', 1.5, 'cup'));
    expect(sample(studio.get().project, 'arm.L', 'rotation', 2, HUMANOID_ID)[0]).toBeCloseTo(-60);
  });

  it('removes the complete interaction and associated camera take in one undoable retake', () => {
    const initial = studio.get().project;
    const id = studio.recordPhoneTake(armTake(), 0, initial, HUMANOID_ID, { objectTakes: [{ objectId: 'cup', asset: cupTake() }],
      samples: Array.from({ length: 31 }, (_, frame) => ({ time: frame / 30, position: [frame / 30, 1, 3], quaternion: [0, 0, 0, 1] })) });
    const saved = studio.get().project;
    const clip = saved.clips!.find(value => value.id === id)!, related = saved.clips!.filter(value => value.id !== id);
    expect(saved.cameraTakes).toHaveLength(1);
    expect(clip.cameraTakeId).toBe(saved.cameraTakes![0].id);
    expect(saved.clips).toHaveLength(2);
    studio.discardPhoneTake(clip, saved.id, related);
    expect(studio.get().undoCount).toBe(2);
    expect(studio.get().project.clips).toEqual([]);
    expect(studio.get().project.cameraTakes).toEqual([]);
    expect(studio.get().project.selectedCameraTakeId).toBeUndefined();
    expect(studio.get().project.camera).toEqual(initial.camera);
    studio.undo();
    expect(studio.get().project).toEqual(saved);
  });

  it('keeps every clip when a related cup block was edited or removed after capture', () => {
    const id = studio.recordPhoneTake(armTake(), 0, studio.get().project, HUMANOID_ID, { objectTakes: [{ objectId: 'cup', asset: cupTake() }] });
    const saved = studio.get().project, clip = saved.clips!.find(value => value.id === id)!, prop = saved.clips!.find(value => value.objectId === 'cup')!;
    studio.transformClip(prop.id, 2, 1);
    const edited = studio.get().project, undoCount = studio.get().undoCount;
    expect(() => studio.discardPhoneTake(clip, saved.id, [prop])).toThrow(/saved take changed/);
    expect(studio.get().project).toBe(edited);
    expect(studio.get().undoCount).toBe(undoCount);
    studio.selectClip(prop.id);
    studio.deleteClip();
    const removed = studio.get().project;
    expect(() => studio.discardPhoneTake(clip, saved.id, [prop])).toThrow(/saved take changed/);
    expect(studio.get().project).toBe(removed);
    expect(removed.clips!.map(value => value.id)).toEqual([id]);
    studio.openProject({ ...removed, id: 'different-project' });
    expect(() => studio.discardPhoneTake(clip, saved.id)).toThrow(/saved take changed/);
  });

  it('rejects a cup overlap atomically while retaining camera and character recordings', () => {
    const project = insertClip(studio.get().project, cupTake(), 'cup', 1);
    studio.openProject(project);
    const initial = studio.get().project;
    expect(() => studio.recordPhoneTake(armTake(), 1, initial, HUMANOID_ID, { replaceTimeline: true, objectTakes: [{ objectId: 'cup', asset: cupTake() }] })).toThrow(/overlapping/);
    expect(studio.get().project).toBe(initial);
    expect(studio.get().project.cameraTakes).toBeUndefined();
    expect(studio.get().undoCount).toBe(0);
  });

  it('rejects missing, hidden, duplicate, mismatched and non-prop captures before applying anything', () => {
    const hidden = { ...cup(), id: 'hidden-cup', hidden: true };
    studio.openProject({ ...scene(), objects: [...scene().objects, hidden] });
    const cases = [
      [{ objectId: 'missing', asset: cupTake() }],
      [{ objectId: 'hidden-cup', asset: cupTake() }],
      [{ objectId: HUMANOID_ID, asset: cupTake() }],
      [{ objectId: CAMERA_ID, asset: cupTake() }],
      [{ objectId: 'cup', asset: armTake() }],
      [{ objectId: 'cup', asset: { ...cupTake(), duration: 2 } }],
      [{ objectId: 'cup', asset: cupTake() }, { objectId: 'cup', asset: cupTake() }],
    ];
    const initial = studio.get().project;
    for (const objectTakes of cases) {
      expect(() => studio.recordPhoneTake(armTake(), 0, initial, HUMANOID_ID, { objectTakes })).toThrow();
      expect(studio.get().project).toBe(initial);
      expect(studio.get().undoCount).toBe(0);
    }
  });
});
