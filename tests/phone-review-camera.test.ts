import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { animationFromTracks, insertClip } from '../src/core/clips';
import { defaultCameraLens } from '../src/core/cameraOptics';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeProject, putKey, toQuaternion, type Project } from '../src/core/project';
import { samplePhoneReviewCamera } from '../src/scene/phoneReviewCamera';

describe('owned phone review camera', () => {
  it('keeps a saved take pose and lens independent of idle setup and desktop camera drafts', () => {
    let source: Project = { ...makeProject(), duration: 1, camera: makeCamera() };
    source = putKey(putKey(source, 'model', 'position', 0, [0, 1, 5], 'linear', undefined, CAMERA_ID), 'model', 'position', 1, [1, 1, 5], 'linear', undefined, CAMERA_ID);
    const lens = { ...defaultCameraLens, focalLength: 50 };
    const asset = { ...animationFromTracks(source, CAMERA_ID, 'Saved take', 'edited'), lens };
    const base = { ...makeProject(), camera: { ...makeCamera(), position: [99, 99, 99] as [number, number, number], lens: { ...lens, focalLength: 70 } } };
    const project = insertClip(base, asset, CAMERA_ID, 0), clip = project.clips![0];
    const take = { id: clip.id, duration: 1, lens, mode: 'camera' as const, name: asset.name, translationScale: 5 };
    const camera = new PerspectiveCamera(38, 16 / 9); camera.position.set(88, 88, 88);
    expect(samplePhoneReviewCamera(camera, project, take, { targetId: CAMERA_ID, mode: 'camera' }, .5)).toBe(true);
    expect(camera.position.toArray()).toEqual([.5, 1, 5]); expect(camera.getFocalLength()).toBeCloseTo(50);
    expect(project.camera).toEqual(base.camera);
    expect(samplePhoneReviewCamera(camera, { ...project, clips: [] }, take, { targetId: CAMERA_ID, mode: 'camera' }, .5)).toBe(false);
  });

  it('replays calibrated POV eyes using saved root scale, world placement and camera basis', () => {
    let source: Project = { ...makeProject(), duration: 2 };
    source.objects[0].globalPosition = [10, 0, 0]; source.objects[0].scale = [2, 2, 2];
    source = putKey(putKey(source, 'model', 'position', 0, [1, 0, 0], 'linear'), 'model', 'rotation', 0, [0, 90, 0], 'linear');
    source = putKey(source, 'hips', 'position', 0, [.04, .03, 0], 'linear');
    const asset = animationFromTracks(source, HUMANOID_ID, 'POV take', 'edited'), project = insertClip({ ...source, tracks: [] }, asset, HUMANOID_ID, 0), clip = project.clips![0];
    const take = { id: clip.id, duration: 2, lens: defaultCameraLens, mode: 'pov' as const, name: asset.name, translationScale: 1 };
    const camera = new PerspectiveCamera();
    samplePhoneReviewCamera(camera, project, take, { targetId: HUMANOID_ID, mode: 'pov', eyeOffset: [0, 1.72, .08] }, .5);
    expect(camera.position.x).toBeCloseTo(11.16); expect(camera.position.y).toBeCloseTo(3.5); expect(camera.position.z).toBeCloseTo(-.08);
    const basis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);
    expect(camera.quaternion.angleTo(toQuaternion([0, 90, 0]).multiply(basis))).toBeCloseTo(0); expect(camera.fov).toBe(65);
  });
});
