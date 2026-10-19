import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/core/api';
import { CAMERA_ID, makeCamera, makeProject, parseProject } from '../src/core/project';
import { saveCurrentProject } from '../src/core/projectSession';
import { appendShot, createShotSequence, deleteShot, moveShot, splitShot, trimShot } from '../src/core/shots';
import { studio } from '../src/core/store';
import { cameraPoseAt } from '../src/core/cameraPose';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() });
  studio.end(); studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false });
  studio.openProject(createShotSequence({ ...makeProject(), camera: makeCamera() }));
});
afterEach(() => { studio.end(); studio.openProject(makeProject()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('nested shot editing', () => {
  it('allows loading a newer revision of the same sequence document', () => {
    const incoming = structuredClone(studio.get().project);
    incoming.objects[0].position = [7, 0, 0];
    studio.openProject(incoming);
    expect(studio.get().project).toEqual(incoming);
    expect(studio.get().undoCount).toBe(0);
  });
  it('preserves current project references and name when removing the last shot', () => {
    studio.rename('Current edit'); studio.setSceneKnowledge({ ...makeSceneKnowledge(), brief: 'Current references' });
    studio.editShots(project => deleteShot(project, project.shots![0].id));
    expect(studio.get().project.shots).toBeUndefined();
    expect(studio.get().project.name).toBe('Current edit');
    expect(studio.get().project.sceneKnowledge?.brief).toBe('Current references');
  });
  it('skips unchanged frame trims and boundary moves without creating undo steps', () => {
    const initial = studio.get().project, shot = initial.shots![0], history = studio.get().undoCount;
    studio.editShots(project => trimShot(project, shot.id, 0, shot.sourceEnd));
    studio.editShots(project => moveShot(project, shot.id, -1));
    expect(studio.get().project).toBe(initial); expect(studio.get().undoCount).toBe(history);
  });
  it('plays the main edit through its output camera after restoring an orbit view', () => {
    studio.patch({ camera: 'orbit' }); studio.togglePlay();
    expect(studio.get().playing).toBe(true); expect(studio.get().camera).toBe('shot');
    expect(studio.get().objectId).toBe(CAMERA_ID);
  });
  it('retains project-wide references and camera takes when editing a shot', () => {
    const id = studio.get().project.shots![0].id;
    studio.openShot(id);
    studio.setSceneKnowledge({ ...makeSceneKnowledge(), brief: 'Shared office references' });
    const take = studio.saveCurrentCameraTake('Shot movement');
    studio.rename('The whole edit');
    studio.closeShot();
    expect(studio.get().project.name).toBe('The whole edit');
    expect(studio.get().project.sceneKnowledge?.brief).toBe('Shared office references');
    expect(studio.get().project.cameraTakes?.map(take => take.id)).toContain(take);
    expect(parseProject(JSON.stringify(studio.get().project)).shots).toHaveLength(1);
  });
  it('keeps authoring inside precomps and preserves the required output camera', () => {
    const initial = studio.get().project;
    studio.selectObject(CAMERA_ID); studio.setTransformValue([8, 3, 2]);
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().status).toContain('Open a shot precomp');
    studio.openShot(initial.shots![0].id); studio.removeObject(CAMERA_ID);
    expect(studio.get().project.camera).toBeDefined();
  });
  it('edits isolated camera motion and keeps the whole sequence in browser and server saves', async () => {
    studio.editShots(appendShot);
    const initial = studio.get().project, [first, second] = initial.shots!;
    studio.openShot(second.id);
    expect(studio.get().editingShotId).toBe(second.id);
    expect(studio.get().project.shots).toBeUndefined();
    studio.selectObject(CAMERA_ID); studio.setTransformValue([8, 3, 2]);
    const draft = studio.get().project;
    expect(cameraPoseAt(draft, studio.get().time)?.position).toEqual([8, 3, 2]);
    const document = studio.projectDocument();
    expect(document.shots![0]).toEqual(first);
    expect(cameraPoseAt(document.shots![1].composition, studio.get().time)?.position).toEqual([8, 3, 2]);
    expect(studio.projectDocument()).toBe(document);
    studio.persistNow();
    const saved = JSON.parse(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1]);
    expect(saved.shots).toHaveLength(2);
    const save = vi.spyOn(api, 'saveProject').mockImplementation(async project => project);
    await saveCurrentProject(); expect(save).toHaveBeenCalledWith(document);
    studio.closeShot();
    expect(studio.get().editingShotId).toBeNull();
    expect(studio.get().project).toEqual(document);
    expect(parseProject(JSON.stringify(document)).shots).toHaveLength(2);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo(); expect(studio.get().project).toEqual(document);
  });

  it('isolates precomp undo and returns to the original master playhead', () => {
    studio.editShots(project => splitShot(project, project.shots![0].id, 2));
    const initial = studio.get().project;
    studio.seek(3); studio.openShot(initial.shots![1].id);
    expect(studio.get().time).toBe(3);
    studio.selectObject(CAMERA_ID); studio.setTransformValue([9, 2, 1]); studio.undo();
    expect(studio.get().project.camera).toEqual(initial.shots![1].composition.camera);
    studio.closeShot();
    expect(studio.get().time).toBe(3); expect(studio.get().project).toEqual(initial);
    studio.undo(); expect(studio.get().project.shots).toHaveLength(1);
  });

  it('does not save a precomp over the sequence through direct API calls', async () => {
    const id = studio.get().project.shots![0].id;
    studio.openShot(id); studio.selectObject(CAMERA_ID); studio.setTransformValue([6, 2, 4]);
    const document = studio.projectDocument();
    const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => ({ ok: true, json: async () => document }));
    vi.stubGlobal('fetch', fetch);
    await api.saveProject(studio.get().project);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).shots).toHaveLength(1);
    expect(cameraPoseAt(JSON.parse(fetch.mock.calls[0][1]!.body as string).shots[0].composition, studio.get().time)?.position).toEqual([6, 2, 4]);
  });
});
