import { describe, expect, it } from 'vitest';
import { Euler, MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { makeCameraLock, orbitCameraPosition, resolveCameraLock } from '../src/core/cameraLock';
import { cameraLockTarget, cameraPoseAt } from '../src/core/cameraPose';
import { animationFromTracks, insertClip, transformClip } from '../src/core/clips';
import { createCameraTake, createCameraTakeFromClip, previewCameraTake, sampleCameraTake } from '../src/core/cameraTakes';
import { applyDirectorActions, directorSceneContext } from '../src/core/director';
import { cameraTake } from '../src/core/phoneMotion';
import { CAMERA_ID, HUMANOID_ID, fromQuaternion, makeCamera, makeObject, makeProject, parseProject, putKey, sample, toQuaternion, validateProject, type Project, type Vec3 } from '../src/core/project';
import { projectPreview } from '../src/core/projectPreview';
import { createSceneSampler } from '../src/core/sceneSampler';
import { staticSet } from '../src/core/sets';
import { sampleGuideScene } from '../src/scene/guideScene';
import { samplePhoneReviewCamera } from '../src/scene/phoneReviewCamera';

const makeOrbitLock = (targetId: string) => ({ ...makeCameraLock(targetId), mode: 'orbit' as const });

function locked(): Project {
  return { ...makeProject(), duration: 6, camera: { ...makeCamera(), position: [0, 1.25, 5], rotation: [0, 0, 0], cameraLock: makeOrbitLock(HUMANOID_ID) }, cameraTakes: [] };
}
function angles(rotation: Vec3) { return new Euler().setFromQuaternion(toQuaternion(rotation), 'YXZ'); }
function rotationYXZ(pitch: number, yaw: number, roll: number): Vec3 {
  return fromQuaternion(new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ')));
}
function expectAimed(position: Vec3, rotation: Vec3, target: Vec3) {
  const expected = new Vector3(...target).sub(new Vector3(...position)).normalize();
  expect(new Vector3(0, 0, -1).applyQuaternion(toQuaternion(rotation)).distanceTo(expected)).toBeLessThan(1e-7);
}
function staticCameraAsset(duration: number, position: Vec3) {
  return cameraTake(Array.from({ length: Math.round(duration * 30) + 1 }, (_, frame) => ({ time: frame / 30, position, quaternion: [0, 0, 0, 1] })));
}

describe('character-relative camera poses', () => {
  it('persists independent primary and secondary camera locks and still accepts ordinary scenes', () => {
    const project = locked();
    project.cameras = [{ ...makeCamera(), id: 'side', name: 'Side', cameraLock: { ...makeOrbitLock(HUMANOID_ID), mode: 'orbit', yaw: false, orbitAxis: [1, 2, 3] } }];
    expect(parseProject(JSON.stringify(project))).toEqual(project);
    expect(parseProject(JSON.stringify(makeProject())).camera).toBeUndefined();
    expect(cameraPoseAt(makeProject(), 0)).toBeUndefined();
  });

  it('rejects missing or nonhumanoid targets, invalid fields and degenerate axes', () => {
    const project = locked(), lock = project.camera!.cameraLock!;
    const invalid = (patch: unknown) => validateProject({ ...project, camera: { ...project.camera, cameraLock: { ...lock, ...patch as object } } });
    for (const patch of [{ targetId: 'missing' }, { mode: 'follow' }, { offset: [0, Infinity, 0] }, { orbitAxis: [0, 0, 0] }, { yaw: 'yes' }, { extra: true }]) expect(() => invalid(patch)).toThrow();
    const box = { ...makeObject('box'), id: 'box' };
    expect(() => validateProject({ ...project, objects: [...project.objects, box], camera: { ...project.camera, cameraLock: { ...lock, targetId: box.id } } })).toThrow('humanoid');
  });

  it('resolves a scaled and rotated local aim point with animation and global placement', () => {
    let project = locked();
    project.objects[0] = { ...project.objects[0], dimensions: [1.4, 3.8, .8], scale: [2, 1, .5], rotation: [0, 90, 0], globalPosition: [10, 0, 1] };
    project.camera!.cameraLock!.offset = [1, .5, 2];
    project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [2, 0, 0], 'linear');
    const target = cameraLockTarget(project, 1, project.camera!.cameraLock!)!;
    target.forEach((value, axis) => expect(value).toBeCloseTo([13, 1, -3][axis], 10));
    expect(cameraLockTarget(project, 1, project.camera!.cameraLock!, createSceneSampler(project)(1))).toEqual(target);
    expectAimed(cameraPoseAt(project, 1)!.position, cameraPoseAt(project, 1)!.rotation, target);
    expect(sample(project, 'model', 'rotation', 1, CAMERA_ID)).toEqual([0, 0, 0]);
    expect(createSceneSampler(project)(1)('model', 'rotation', CAMERA_ID)).toEqual([0, 0, 0]);
  });

  it('locks heading while allowing independent pitch, camera height and roll', () => {
    const pose = { position: [3, 2, 4] as Vec3, rotation: rotationYXZ(.3, .5, -.2) };
    const lock = { ...makeOrbitLock(HUMANOID_ID), pitch: false };
    const result = resolveCameraLock(pose, [0, 1, 0], lock), orientation = angles(result.rotation);
    expect(orientation.x).toBeCloseTo(.3, 10); expect(orientation.z).toBeCloseTo(-.2, 10);
    expect(orientation.y).toBeCloseTo(Math.atan2(3, 4), 10);
    const raised = resolveCameraLock({ ...pose, position: [3, 8, 4] }, [0, 1, 0], lock);
    expect(toQuaternion(raised.rotation).angleTo(toQuaternion(result.rotation))).toBeCloseTo(0, 7);
    expect(raised.position).toEqual([3, 8, 4]);
  });

  it('can lock only pitch and keeps free yaw and roll in the camera heading basis', () => {
    const pose = { position: [3, 2, 4] as Vec3, rotation: rotationYXZ(.3, .5, -.2) };
    const result = resolveCameraLock(pose, [0, 7, 0], { ...makeOrbitLock(HUMANOID_ID), yaw: false });
    const orientation = angles(result.rotation);
    expect(orientation.x).toBeCloseTo(Math.PI / 4, 10); expect(orientation.y).toBeCloseTo(.5, 10); expect(orientation.z).toBeCloseTo(-.2, 10);
    expect(pose.rotation).toEqual(rotationYXZ(.3, .5, -.2));
  });

  it('handles hidden targets and degenerate directions without corrupting the authored pose', () => {
    const project = locked(), original = structuredClone(project);
    project.objects[0].hidden = true;
    expect(cameraLockTarget(project, 0, project.camera!.cameraLock!)).toBeUndefined();
    expect(cameraPoseAt(project, 0)!.rotation).toEqual(project.camera!.rotation);
    expect(() => validateProject(project)).not.toThrow();
    const pose = { position: [0, 0, 0] as Vec3, rotation: [11, 22, 33] as Vec3 };
    expect(resolveCameraLock(pose, pose.position, makeOrbitLock(HUMANOID_ID))).toEqual(pose);
    expect(resolveCameraLock(pose, [1, 2, 3], { ...makeOrbitLock(HUMANOID_ID), yaw: false, pitch: false })).toEqual(pose);
    const vertical = resolveCameraLock(pose, [0, 3, 0], makeOrbitLock(HUMANOID_ID));
    expect(vertical.rotation.every(Number.isFinite)).toBe(true);
    expectAimed(vertical.position, vertical.rotation, [0, 3, 0]);
    expect(original.camera!.cameraLock!.offset).toEqual([0, 1.25, 0]);
  });

  it('orbits around a normalized arbitrary world axis while preserving radius and axis distance', () => {
    const position: Vec3 = [4, 2, 3], target: Vec3 = [1, 1, 1], axis: Vec3 = [2, 3, -1];
    const orbit = orbitCameraPosition(position, target, axis, Math.PI / 2), unit = new Vector3(...axis).normalize();
    const before = new Vector3(...position).sub(new Vector3(...target)), after = new Vector3(...orbit).sub(new Vector3(...target));
    expect(after.length()).toBeCloseTo(before.length(), 10); expect(after.dot(unit)).toBeCloseTo(before.dot(unit), 10);
    const reversed = orbitCameraPosition(orbit, target, axis, -Math.PI / 2);
    reversed.forEach((value, i) => expect(value).toBeCloseTo(position[i], 10));
    expect(orbitCameraPosition(position, target, [0, 0, 0], 1)).toEqual(position);
  });

  it('uses the same effective framing in previews, director snapshots, guide export and phone review', () => {
    const project = locked(); project.objects[0].position = [2, 0, 0];
    const pose = cameraPoseAt(project, 0)!;
    expect(projectPreview(project).camera).toEqual(pose);
    const context = directorSceneContext(project, { time: 0, objectId: HUMANOID_ID, clipId: null, placement: null });
    expect(context.camera).toEqual(pose);
    const camera = new PerspectiveCamera(); sampleGuideScene(project, 0, { models: new Map(), props: new Map() }, camera);
    expect(camera.quaternion.angleTo(toQuaternion(pose.rotation))).toBeCloseTo(0, 7);
    const asset = staticCameraAsset(2, pose.position);
    const reviewed = insertClip(project, asset, CAMERA_ID, 0), clip = reviewed.clips![0];
    samplePhoneReviewCamera(camera, reviewed, { id: clip.id, duration: 2, lens: project.camera!.lens!, mode: 'camera', name: 'Locked', translationScale: 1 }, { targetId: CAMERA_ID, mode: 'camera' }, 1);
    expect(camera.quaternion.angleTo(toQuaternion(pose.rotation))).toBeCloseTo(0, 7);
  });

  it('freezes a moving character constraint into independent take tracks rather than raw camera playback', () => {
    let source = locked();
    let body = putKey(putKey(source, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [2, 0, 0], 'linear');
    source = insertClip(source, animationFromTracks(body, HUMANOID_ID, 'Move target', 'edited'), HUMANOID_ID, 1);
    const motion = staticCameraAsset(2, [0, 1.25, 5]);
    source = insertClip(source, motion, CAMERA_ID, 1);
    const clip = source.clips!.find(value => value.objectId === CAMERA_ID)!, take = createCameraTakeFromClip(source, clip.id);
    expect(take.playbackClip).toBeUndefined(); expect(take.startingTransform.cameraLock).toBeUndefined();
    for (const time of [.5, 1, 1.5, 2]) {
      const sample = sampleCameraTake(take, time), expected = cameraPoseAt(source, 1 + time)!;
      expect(new Quaternion(...sample.quaternion).angleTo(toQuaternion(expected.rotation))).toBeCloseTo(0, 6);
    }
    const changed = structuredClone(source); changed.objects[0].position = [100, 20, 0]; changed.camera!.cameraLock!.offset = [100, 10, 0];
    const frozen = previewCameraTake({ ...changed, cameraTakes: [take] }, take.id);
    expect(frozen.camera!.cameraLock).toBeUndefined();
    expect(toQuaternion(cameraPoseAt(frozen, 1)!.rotation).angleTo(new Quaternion(...sampleCameraTake(take, 1).quaternion))).toBeCloseTo(0, 7);
    expect(() => parseProject(JSON.stringify(frozen))).not.toThrow();
    const reviewProject = { ...changed, cameraTakes: [take], clips: changed.clips!.map(value => value.id === clip.id ? { ...value, cameraTakeId: take.id } : value) };
    const reviewCamera = new PerspectiveCamera();
    samplePhoneReviewCamera(reviewCamera, reviewProject, { id: clip.id, duration: take.duration, lens: take.lens!, mode: 'camera', name: take.name, translationScale: 1 }, { targetId: CAMERA_ID, mode: 'camera' }, 1);
    expect(reviewCamera.quaternion.angleTo(new Quaternion(...sampleCameraTake(take, 1).quaternion))).toBeCloseTo(0, 7);
  });

  it.each([[89, 91], [179, -179]])('retains quaternion arcs between locked camera frames crossing yaw %s to %s', (start, end) => {
    const position = (yaw: number): Vec3 => [Math.sin(MathUtils.degToRad(yaw)) * 5, 1.25, Math.cos(MathUtils.degToRad(yaw)) * 5];
    const source = insertClip(locked(), cameraTake([{ time: 0, position: position(start), quaternion: [0, 0, 0, 1] },
      { time: 1 / 30, position: position(end), quaternion: [0, 0, 0, 1] }]), CAMERA_ID, 0);
    const clip = source.clips![0], take = createCameraTakeFromClip(source, clip.id);
    const legacy = structuredClone(source); delete legacy.cameraTakes;
    const migrated = parseProject(JSON.stringify(legacy));
    for (const retained of [take, migrated.cameraTakes![0]]) {
      const preview = previewCameraTake({ ...source, cameraTakes: [retained] }, retained.id), time = 1 / 60;
      expect(retained.tracks.find(track => track.channel === 'rotation')!.keys[1].rotationPath).toHaveLength(2);
      expect(toQuaternion(cameraPoseAt(preview, time)!.rotation).angleTo(toQuaternion(cameraPoseAt(source, time)!.rotation))).toBeLessThan(1e-6);
      expect(() => parseProject(JSON.stringify(preview))).not.toThrow();
    }
  });

  it('strips scene lock metadata from retained take transforms and remaps locks when cloning a filming set', () => {
    const project = locked(); project.cameras = [{ ...makeCamera(), id: 'side', name: 'Side', cameraLock: makeOrbitLock(HUMANOID_ID) }];
    const asset = staticCameraAsset(1, [0, 1, 4]);
    expect(createCameraTake(project, asset, { startingTransform: project.camera }).startingTransform.cameraLock).toBeUndefined();
    const saved = staticSet(project, 'Character camera setup');
    expect(saved.objects[0].id).not.toBe(HUMANOID_ID);
    expect(saved.camera!.cameraLock!.targetId).toBe(saved.objects[0].id);
    expect(saved.cameras![0].cameraLock!.targetId).toBe(saved.objects[0].id);
    expect(() => parseProject(JSON.stringify(saved))).not.toThrow();
  });

  it('clears deleted director targets and retains lock configuration during camera pose updates', () => {
    let project = locked(); project.cameras = [{ ...makeCamera(), id: 'side', name: 'Side', cameraLock: makeOrbitLock(HUMANOID_ID) }];
    const moved = applyDirectorActions(project, [{ kind: 'camera_pose', position: [3, 2, 5], rotation: [0, 0, 0] }]);
    expect(moved.camera!.cameraLock).toEqual(project.camera!.cameraLock);
    project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [4, 0, 0], 'linear');
    const primary = cameraPoseAt(project, 1)!, secondary = cameraPoseAt(project, 1, 'side')!;
    const deleted = applyDirectorActions(project, [{ kind: 'delete_object', objectId: HUMANOID_ID }], {}, false, {}, 1);
    expect(deleted.camera!.cameraLock).toBeUndefined(); expect(deleted.cameras![0].cameraLock).toBeUndefined();
    expect(toQuaternion(cameraPoseAt(deleted, 1)!.rotation).angleTo(toQuaternion(primary.rotation))).toBeLessThan(1e-7);
    expect(toQuaternion(cameraPoseAt(deleted, 1, 'side')!.rotation).angleTo(toQuaternion(secondary.rotation))).toBeLessThan(1e-7);
    expect(() => parseProject(JSON.stringify(deleted))).not.toThrow();
  });

  it('preserves framing at the playhead when Director deletes a target from a retimed camera block', () => {
    let project = locked();
    project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 4, [4, 0, 0], 'linear');
    project = insertClip(project, staticCameraAsset(4, [0, 1.25, 5]), CAMERA_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 2);
    const before = cameraPoseAt(project, 1.5)!;
    const deleted = applyDirectorActions(project, [{ kind: 'delete_object', objectId: HUMANOID_ID }], {}, false, {}, 1.5);
    expect(toQuaternion(cameraPoseAt(deleted, 1.5)!.rotation).angleTo(toQuaternion(before.rotation))).toBeLessThan(1e-7);
    expect(deleted.clips![0].tracks.find(track => track.channel === 'rotation')!.keys.some(key => key.time === 1)).toBe(true);
    expect(deleted.camera!.cameraLock).toBeUndefined();
  });
});
