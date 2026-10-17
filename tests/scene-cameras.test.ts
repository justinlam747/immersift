import { beforeEach, describe, expect, it } from 'vitest';
import { Scene } from 'three';
import { CAMERA_ID, HUMANOID_ID, MAX_SCENE_CAMERAS, getSceneCamera, hasTarget, isSceneCamera, makeCamera, makeProject, parseProject, primaryTarget, putKey, sample, sceneCameras, validateProject, type Project, type SceneCamera } from '../src/core/project';
import { animationFromTracks, insertClip, transformClip } from '../src/core/clips';
import { applyDirectorActions, directorSceneContext } from '../src/core/director';
import { sceneSignature } from '../src/core/proposals';
import { projectPreview } from '../src/core/projectPreview';
import { staticSet } from '../src/core/sets';
import { studio } from '../src/core/store';
import { cameraTake } from '../src/core/phoneMotion';
import { createShotCamera } from '../src/scene/shotCamera';

function secondary(id = 'secondary-1'): SceneCamera {
  return { id, name: 'Side camera', position: [-3, 2, 4], rotation: [0, -30, 0] };
}
function sourceProject(): Project {
  return { ...makeProject(), camera: makeCamera(), cameras: [secondary(), secondary('secondary-2')] };
}
function cameraMove(project: Project, id = 'secondary-1'): Project {
  return putKey(putKey(project, 'model', 'position', 0, [-3, 2, 4], 'linear', undefined, id), 'model', 'position', 2, [-1, 2, 4], 'linear', undefined, id);
}
function phoneTake() {
  return cameraTake(Array.from({ length: 31 }, (_, frame) => ({ time: frame / 30, position: [frame / 30, 1, 3], quaternion: [0, 0, 0, 1] })));
}

describe('persisted scene cameras', () => {
  it('preserves legacy scenes and enumerates added cameras without changing the output camera', () => {
    const legacy = { ...makeProject(), camera: makeCamera() };
    const restored = parseProject(JSON.stringify(legacy));
    expect(restored.cameras).toBeUndefined();
    expect(sceneSignature({ ...legacy, cameras: [] })).toBe(sceneSignature(legacy));
    expect(sceneCameras(restored)).toEqual([{ id: CAMERA_ID, name: 'Camera', ...legacy.camera }]);
    const project = parseProject(JSON.stringify(sourceProject()));
    expect(sceneCameras(project).map(camera => camera.id)).toEqual([CAMERA_ID, 'secondary-1', 'secondary-2']);
    expect(getSceneCamera(project, 'secondary-1')).toEqual(secondary());
    expect(isSceneCamera(project, 'missing')).toBe(false);
    expect(hasTarget(project, 'secondary-1')).toBe(true);
    expect(primaryTarget({ ...project, objects: [], camera: undefined })).toBe('secondary-1');
    expect(project.camera).toEqual(legacy.camera);
    expect(sceneSignature({ ...legacy, cameras: [secondary()] })).not.toBe(sceneSignature(legacy));
    const imported = validateProject({ ...legacy, camera: { ...legacy.camera, id: 'secondary-1', name: 'Imported metadata' } });
    expect(sceneCameras(imported)[0]).toMatchObject({ id: CAMERA_ID, name: 'Camera' });
    expect(getSceneCamera(imported, CAMERA_ID)).toMatchObject({ id: CAMERA_ID, name: 'Camera' });
  });

  it('samples and retimes independent camera animation blocks and velocity tracks', () => {
    const source = cameraMove(sourceProject());
    const main = sample(source, 'model', 'position', 1, CAMERA_ID);
    expect(sample(source, 'model', 'position', 1, 'secondary-1')).toEqual([-2, 2, 4]);
    expect(sample(source, 'model', 'rotation', 1, 'secondary-2')).toEqual([0, -30, 0]);
    const asset = animationFromTracks({ ...source, duration: 2 }, 'secondary-1', 'Side move', 'edited');
    expect(asset.kind).toBe('camera');
    let project = insertClip(sourceProject(), asset, 'secondary-2', 1);
    project = transformClip(project, project.clips![0].id, 1, 4);
    project = parseProject(JSON.stringify(project));
    expect(project.clips![0].tracks.every(track => track.objectId === 'secondary-2')).toBe(true);
    expect(sample(project, 'model', 'position', 3, 'secondary-2')).toEqual([-2, 2, 4]);
    expect(sample(project, 'model', 'position', 3, CAMERA_ID)).toEqual(main);
    expect(sample(project, 'model', 'position', 3, 'secondary-1')).toEqual(secondary().position);
    const slowed = validateProject({ ...source, velocities: [{ objectId: 'secondary-1', keys: [{ id: 'velocity-start', time: 0, speed: 0 }, { id: 'velocity-end', time: 5, speed: 2 }] }] });
    expect(sample(slowed, 'model', 'position', 2.5, 'secondary-1')).toEqual([-1.75, 2, 4]);
  });

  it.each([
    { cameras: [secondary(CAMERA_ID)] },
    { cameras: [secondary(HUMANOID_ID)] },
    { cameras: [secondary(), secondary()] },
    { cameras: [{ ...secondary(), name: ' ' }] },
    { cameras: [{ ...secondary(), position: [Infinity, 0, 0] }] },
    { cameras: Array.from({ length: MAX_SCENE_CAMERAS }, (_, index) => secondary(`camera-${index}`)) },
  ])('rejects malformed, colliding or excessive cameras: %j', patch => {
    expect(() => validateProject({ ...sourceProject(), ...patch })).toThrow();
  });

  it('rejects object ID collisions, unsupported channels and orphan camera animation', () => {
    const project = sourceProject();
    expect(() => validateProject({ ...project, cameras: [secondary(project.objects[0].id)] })).toThrow();
    expect(() => validateProject(putKey(project, 'model', 'scale', 0, [1, 1, 1], 'linear', undefined, 'secondary-1'))).toThrow();
    expect(() => validateProject(putKey(project, 'head', 'rotation', 0, [0, 1, 0], 'linear', undefined, 'secondary-1'))).toThrow();
    expect(() => validateProject({ ...cameraMove(project), cameras: [] })).toThrow();
    expect(() => validateProject({ ...project, velocities: [{ objectId: 'missing-camera', keys: [] }] })).toThrow();
  });

  it('retains sampled additional cameras in previews and reusable sets', () => {
    const project = putKey(sourceProject(), 'model', 'position', 0, [9, 2, 3], 'linear', undefined, 'secondary-1');
    const preview = projectPreview(project), set = staticSet(project, 'Camera set');
    expect(preview.cameras?.[0]).toEqual({ ...secondary(), position: [9, 2, 3] });
    expect(preview.camera).toEqual(project.camera);
    expect(set.cameras?.[0]).toMatchObject({ name: secondary().name, position: [9, 2, 3], rotation: secondary().rotation });
    expect(set.cameras?.[0].id).not.toBe('secondary-1');
    expect(set.camera).toEqual(project.camera);
    expect(set.tracks).toEqual([]);
    expect(parseProject(JSON.stringify(set))).toEqual(set);
  });

  it('renders the requested camera rig while keeping its selectable body ID', () => {
    const project = cameraMove(sourceProject()), scene = new Scene();
    const main = createShotCamera(scene), extra = createShotCamera(scene, 'secondary-1');
    try {
      main.sync(project, 1); extra.sync(project, 1); extra.show(true);
      expect(extra.camera.position.toArray()).toEqual([-2, 2, 4]);
      expect(extra.body.userData.objectId).toBe('secondary-1');
      expect(extra.body.position.toArray()).toEqual([-2, 2, 4]);
      expect(main.camera.position.toArray()).toEqual(project.camera!.position);
    } finally { main.dispose(); extra.dispose(); }
    expect(scene.children).toHaveLength(0);
  });

  it('supports added camera targets in Director animation, context and deletion', () => {
    const project = sourceProject();
    const animated = applyDirectorActions(project, [{ kind: 'animate', objectId: 'secondary-1', name: 'Follow', start: 0, duration: 2,
      tracks: [{ target: 'model', channel: 'position', keys: [{ time: 0, value: [-3, 2, 4], ease: 'linear' }, { time: 2, value: [-1, 2, 4], ease: 'linear' }] }] }]);
    expect(sample(animated, 'model', 'position', 1, 'secondary-1')).toEqual([-2, 2, 4]);
    expect(directorSceneContext(animated, { objectId: 'secondary-1', clipId: null, time: 1, placement: null }).cameras.find(camera => camera.id === 'secondary-1')?.position).toEqual([-2, 2, 4]);
    const removed = applyDirectorActions(animated, [{ kind: 'delete_object', objectId: 'secondary-1' }]);
    expect(removed.clips).toEqual([]);
    expect(removed.cameras?.map(camera => camera.id)).toEqual(['secondary-2']);
    expect(removed.camera).toEqual(project.camera);
  });
});

describe('scene camera commands', () => {
  beforeEach(() => { studio.openProject(sourceProject()); studio.patch({ phoneControl: false, exporting: false }); });

  it('adds, renames and poses a camera with undo while leaving the main camera intact', () => {
    const output = structuredClone(studio.get().project.camera);
    const id = studio.addSceneCamera('  Closeup  ');
    expect(getSceneCamera(studio.get().project, id)?.name).toBe('Closeup');
    expect(studio.get().objectId).toBe(id);
    studio.renameSceneCamera(id, 'Reverse');
    studio.cameraPose({ position: [1, 2, 3], rotation: [0, 90, 0] }, id);
    expect(sample(studio.get().project, 'model', 'position', 0, id)).toEqual([1, 2, 3]);
    expect(studio.get().project.camera).toEqual(output);
    expect(studio.get().project.tracks.every(track => track.objectId === id)).toBe(true);
    studio.setMode('scale');
    expect(studio.get().channel).toBe('position');
    studio.undo();
    expect(studio.get().project.tracks).toEqual([]);
    studio.undo(); expect(getSceneCamera(studio.get().project, id)?.name).toBe('Closeup');
    studio.undo(); expect(getSceneCamera(studio.get().project, id)).toBeUndefined();
    studio.redo(); expect(getSceneCamera(studio.get().project, id)?.name).toBe('Closeup');
  });

  it('records a phone take on an added camera and removes all of its motion atomically', () => {
    const initial = studio.get().project;
    studio.recordPhoneTake(phoneTake(), 1, initial, 'secondary-1');
    const recorded = studio.get().project;
    expect(recorded.clips?.[0].objectId).toBe('secondary-1');
    expect(sample(recorded, 'model', 'position', 1.5, 'secondary-1')).toEqual([.5, 1, 3]);
    expect(recorded.camera).toEqual(initial.camera);
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo();
    const withVelocity = { ...studio.get().project, velocities: [{ objectId: 'secondary-1', keys: [{ id: 'velocity', time: 0, speed: 1 }] }] };
    studio.openProject(withVelocity); studio.removeObject('secondary-1');
    expect(studio.get().project.cameras?.map(camera => camera.id)).toEqual(['secondary-2']);
    expect(studio.get().project.clips).toEqual([]);
    expect(studio.get().project.velocities).toEqual([]);
    expect(studio.get().project.camera).toEqual(initial.camera);
    studio.undo(); expect(studio.get().project).toEqual(withVelocity);
  });

  it('keeps default camera labels distinct after deleting an earlier camera', () => {
    studio.openProject({ ...makeProject(), camera: makeCamera() });
    const first = studio.addSceneCamera(), second = studio.addSceneCamera();
    studio.removeObject(first);
    const replacement = studio.addSceneCamera();
    expect(getSceneCamera(studio.get().project, replacement)?.name).toBe('Camera 2');
    expect(getSceneCamera(studio.get().project, second)?.name).toBe('Camera 3');
    expect(new Set(sceneCameras(studio.get().project).map(camera => camera.name)).size).toBe(3);
  });

  it('adds library camera animation to the selected camera and rejects a stale or missing recording target', () => {
    studio.selectObject('secondary-2'); studio.addAnimation(phoneTake(), 0);
    expect(studio.get().project.clips?.[0].objectId).toBe('secondary-2');
    const expected = studio.get().project;
    studio.renameSceneCamera('secondary-1', 'Changed');
    expect(() => studio.recordPhoneTake(phoneTake(), 2, expected, 'secondary-1')).toThrow(/scene changed/);
    const current = studio.get().project;
    expect(() => studio.recordPhoneTake(phoneTake(), 2, current, 'missing')).toThrow(/camera is no longer available/);
  });

  it('caps cameras and blocks additions during capture or preview', () => {
    studio.patch({ exporting: true });
    expect(() => studio.addSceneCamera()).toThrow(/capture/);
    studio.patch({ exporting: false, preview: sourceProject() });
    expect(() => studio.addSceneCamera()).toThrow(/preview/);
    studio.openProject({ ...makeProject(), cameras: Array.from({ length: MAX_SCENE_CAMERAS }, (_, index) => secondary(`camera-${index}`)) });
    expect(() => studio.addSceneCamera()).toThrow(/16 cameras/);
    expect(studio.get().undoCount).toBe(0);
  });
});
