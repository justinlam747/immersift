import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { CAMERA_ID, HUMANOID_ID, getSceneCamera, makeCamera, makeObject, makeProject, parseProject, putKey, sample, toQuaternion, type Project, type Vec3 } from '../src/core/project';
import { makeCameraLock } from '../src/core/cameraLock';
import { cameraLockTarget, cameraPoseAt } from '../src/core/cameraPose';
import { previewCameraTake, sampleCameraTake } from '../src/core/cameraTakes';
import { studio } from '../src/core/store';

const source = (): Project => ({ ...makeProject(), camera: makeCamera(), cameras: [{ id: 'side-camera', name: 'Side', position: [-3, 2, 4], rotation: [0, -30, 0] }] });
const lock = () => makeCameraLock(HUMANOID_ID);
const rotationError = (a: Vec3, b: Vec3) => toQuaternion(a).angleTo(toQuaternion(b));

beforeEach(() => { studio.end(); studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false }); studio.openProject(source()); });
afterEach(() => { studio.end(); studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false }); });

describe('relative camera commands', () => {
  it('persists independent main and secondary camera locks with atomic undo and no-op detection', () => {
    const initial = studio.get().project;
    studio.setCameraLock(CAMERA_ID, lock());
    const main = studio.get().project;
    expect(main.camera?.cameraLock).toMatchObject(lock());
    expect(main.cameras).toEqual(initial.cameras);
    studio.setCameraLock(CAMERA_ID, lock()); expect(studio.get().undoCount).toBe(1);
    studio.setCameraLock('side-camera', { ...lock(), pitch: false, offset: [0, 1.6, .3] });
    const changed = studio.get().project;
    expect(parseProject(JSON.stringify(changed))).toEqual(changed);
    expect(changed.camera).toEqual(main.camera);
    studio.undo(); expect(studio.get().project).toEqual(main);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo(); expect(studio.get().project).toEqual(main);
  });

  it('keeps the visible aim when returning to Free or releasing one aim axis', () => {
    studio.seek(2); studio.setCameraLock(CAMERA_ID, { ...lock(), offset: [1, 2, -1] });
    const visible = cameraPoseAt(studio.get().project, 2)!;
    studio.setCameraLock(CAMERA_ID, { ...lock(), offset: [1, 2, -1], pitch: false });
    expect(rotationError(cameraPoseAt(studio.get().project, 2)!.rotation, visible.rotation)).toBeLessThan(1e-7);
    const partial = studio.get().project;
    studio.setCameraLock(CAMERA_ID, undefined);
    const free = studio.get().project;
    expect(free.camera?.cameraLock).toBeUndefined();
    expect(rotationError(cameraPoseAt(free, 2)!.rotation, visible.rotation)).toBeLessThan(1e-7);
    studio.undo(); expect(studio.get().project).toEqual(partial);
  });

  it('starts a new independent camera with the visible framing of a locked primary camera', () => {
    studio.setCameraLock(CAMERA_ID, { ...lock(), offset: [2, 1, -1] });
    const expected = cameraPoseAt(studio.get().project, 0)!;
    const id = studio.addSceneCamera('Independent framing'), camera = getSceneCamera(studio.get().project, id)!;
    expect(camera.position).toEqual(expected.position);
    expect(rotationError(camera.rotation, expected.rotation)).toBeLessThan(1e-7);
    expect(camera.cameraLock).toBeUndefined();
  });

  it('moves the lock point repeatedly in one gizmo transaction and clears target editing when selection changes', () => {
    studio.setCameraLock(CAMERA_ID, lock()); studio.selectObject(CAMERA_ID); studio.patch({ cameraTargetEditing: true });
    const initial = studio.get().project, history = studio.get().undoCount;
    studio.begin();
    studio.moveCameraLockPoint(CAMERA_ID, [.2, 1.3, 0]); studio.moveCameraLockPoint(CAMERA_ID, [.5, 1.5, .1]);
    studio.end();
    expect(studio.get().undoCount).toBe(history + 1);
    expect(studio.get().cameraTargetEditing).toBe(true);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.selectObject(HUMANOID_ID); expect(studio.get().cameraTargetEditing).toBe(false);
    studio.selectObject(CAMERA_ID); studio.patch({ cameraTargetEditing: true, playing: true });
    expect(studio.get().cameraTargetEditing).toBe(false);
  });

  it('rotates around a custom world axis, preserves radius and saves both transform channels in one undo step', () => {
    const cameraLock = { ...lock(), mode: 'orbit' as const, orbitAxis: [1, 1, 0] as Vec3 };
    studio.setCameraLock('side-camera', cameraLock);
    const initial = studio.get().project, pose = cameraPoseAt(initial, 0, 'side-camera')!, target = cameraLockTarget(initial, 0, cameraLock)!;
    const before = new Vector3(...pose.position).sub(new Vector3(...target)), axis = new Vector3(...cameraLock.orbitAxis).normalize();
    const history = studio.get().undoCount;
    studio.orbitSceneCamera('side-camera', 45);
    const changed = studio.get().project, after = new Vector3(...cameraPoseAt(changed, 0, 'side-camera')!.position).sub(new Vector3(...target));
    expect(after.length()).toBeCloseTo(before.length(), 8);
    expect(after.dot(axis)).toBeCloseTo(before.dot(axis), 8);
    expect(after.distanceTo(before)).toBeGreaterThan(.1);
    expect(changed.tracks.map(track => track.channel).sort()).toEqual(['position', 'rotation']);
    expect(studio.get().undoCount).toBe(history + 1);
    expect(changed.camera).toEqual(initial.camera);
    studio.undo(); expect(studio.get().project).toEqual(initial);
  });

  it('sets orbit radius at the playhead without changing the target or creating no-op history', () => {
    const cameraLock = { ...lock(), mode: 'orbit' as const };
    studio.setCameraLock(CAMERA_ID, cameraLock); studio.seek(3);
    const initial = studio.get().project, target = cameraLockTarget(initial, 3, cameraLock)!;
    studio.setCameraOrbitRadius(CAMERA_ID, 2.5);
    expect(new Vector3(...sample(studio.get().project, 'model', 'position', 3, CAMERA_ID)).distanceTo(new Vector3(...target))).toBeCloseTo(2.5, 8);
    expect(getSceneCamera(studio.get().project, CAMERA_ID)?.cameraLock).toEqual(cameraLock);
    const history = studio.get().undoCount;
    studio.setCameraOrbitRadius(CAMERA_ID, 2.5); expect(studio.get().undoCount).toBe(history);
    studio.undo(); expect(studio.get().project).toEqual(initial);
  });

  it('clears every reference when deleting the character and restores the camera constraints on undo', () => {
    studio.setCameraLock(CAMERA_ID, lock()); studio.setCameraLock('side-camera', { ...lock(), pitch: false });
    const initial = studio.get().project;
    studio.removeObject(HUMANOID_ID);
    expect(studio.get().project.camera?.cameraLock).toBeUndefined();
    expect(studio.get().project.cameras?.[0].cameraLock).toBeUndefined();
    expect(parseProject(JSON.stringify(studio.get().project))).toEqual(studio.get().project);
    studio.undo(); expect(studio.get().project).toEqual(initial);
  });

  it('bakes following aim into desktop takes so later character and lock edits cannot alter the saved shot', () => {
    studio.openProject(putKey(putKey(source(), 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [3, 0, 1], 'linear'));
    studio.setCameraLock(CAMERA_ID, lock());
    const expected = cameraPoseAt(studio.get().project, 2)!;
    const id = studio.saveCurrentCameraTake('Follow character');
    const take = studio.get().project.cameraTakes!.find(take => take.id === id)!;
    expect(new Quaternion(...sampleCameraTake(take, 2).quaternion).angleTo(toQuaternion(expected.rotation))).toBeLessThan(1e-7);
    expect(take.startingTransform).not.toHaveProperty('cameraLock');
    studio.setCameraLock(CAMERA_ID, { ...lock(), offset: [8, 0, 0] }); studio.removeObject(HUMANOID_ID);
    expect(studio.get().project.cameraTakes!.find(take => take.id === id)).toEqual(take);
  });

  it.each([
    { name: 'Euler wrap', from: [-.1, 0, 4] as Vec3, to: [.1, 0, 4] as Vec3 },
    { name: '90-degree Euler singularity', from: [-4, 0, -.1] as Vec3, to: [-4, 0, .1] as Vec3 },
  ])('keeps saved desktop take interpolation continuous across the $name', ({ from, to }) => {
    const project = { ...source(), camera: { position: [0, 1, 0] as Vec3, rotation: [0, 0, 0] as Vec3 } };
    studio.openProject(putKey(putKey(project, 'model', 'position', 0, from, 'linear'), 'model', 'position', 1 / 30, to, 'linear'));
    studio.setCameraLock(CAMERA_ID, { ...lock(), offset: [0, 1, 0] });
    const expected = cameraPoseAt(studio.get().project, 1 / 60)!;
    const id = studio.saveCurrentCameraTake(), preview = previewCameraTake(studio.get().project, id);
    expect(rotationError(sample(preview, 'model', 'rotation', 1 / 60, CAMERA_ID), expected.rotation)).toBeLessThan(1e-7);
    const track = studio.get().project.cameraTakes!.find(take => take.id === id)!.tracks.find(track => track.channel === 'rotation')!;
    expect(track.keys[1].rotationPath).toHaveLength(2);
    expect(track.keys.slice(1).every((key, index) => key.value.every((value, axis) => Math.abs(value - track.keys[index].value[axis]) <= 180))).toBe(true);
  });

  it('rejects unavailable targets, invalid settings, capture and active edits without mutating history', () => {
    const initial = studio.get().project;
    for (const value of [{ ...lock(), targetId: 'missing' }, { ...lock(), offset: [NaN, 0, 0] as Vec3 }, { ...lock(), orbitAxis: [0, 0, 0] as Vec3 }]) expect(() => studio.setCameraLock(CAMERA_ID, value)).toThrow();
    studio.spawn({ ...makeObject('box'), id: 'box' });
    expect(() => studio.setCameraLock(CAMERA_ID, { ...lock(), targetId: 'box' })).toThrow(/visible character/);
    studio.openProject(initial);
    for (const patch of [{ exporting: true }, { phoneControl: true }, { preview: initial }, { playing: true }]) {
      studio.patch({ exporting: false, phoneControl: false, preview: null, playing: false, ...patch });
      expect(() => studio.setCameraLock(CAMERA_ID, lock())).toThrow(/Finish/);
      expect(studio.get().project).toEqual(initial);
    }
    studio.patch({ exporting: false, phoneControl: false, preview: null, playing: false }); studio.begin();
    expect(() => studio.setCameraLock(CAMERA_ID, lock())).toThrow(/Finish/); studio.end();
    expect(studio.get().undoCount).toBe(0);
    expect(() => studio.orbitSceneCamera(CAMERA_ID, 15)).toThrow(/Orbit/);
  });
});
