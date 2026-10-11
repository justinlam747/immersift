import { describe, expect, it } from 'vitest';
import { defaultCameraLens } from '../src/core/cameraOptics';
import { phoneMessageSchema, phoneStateSchema } from '../src/core/phoneProtocol';
import { CAMERA_ID, cameraLensAt, makeCamera, makeProject, parseProject } from '../src/core/project';
import { cameraTake } from '../src/core/phoneMotion';
import { insertClip } from '../src/core/clips';

describe('phone optics and review protocol', () => {
  it('accepts independent settings and rejects malformed or unbounded lens values', () => {
    expect(phoneMessageSchema.safeParse({ type: 'settings', lens: defaultCameraLens }).success).toBe(true);
    expect(phoneMessageSchema.safeParse({ type: 'settings' }).success).toBe(false);
    for (const patch of [{ focalLength: 71 }, { aperture: 1 }, { exposure: 3 }, { focusDistance: .4 }, { focalLength: NaN }, { extra: true }])
      expect(phoneMessageSchema.safeParse({ type: 'settings', lens: { ...defaultCameraLens, ...patch } }).success).toBe(false);
  });
  it('requires a take identity and bounded relative seek time while retaining old control messages', () => {
    expect(phoneMessageSchema.safeParse({ type: 'control', action: 'stop' }).success).toBe(true);
    expect(phoneMessageSchema.safeParse({ type: 'control', action: 'review-retake' }).success).toBe(false);
    expect(phoneMessageSchema.safeParse({ type: 'control', action: 'review-retake', takeId: 'clip-1' }).success).toBe(true);
    expect(phoneMessageSchema.safeParse({ type: 'control', action: 'review-seek', takeId: 'clip-1', time: 1 }).success).toBe(true);
    expect(phoneMessageSchema.safeParse({ type: 'control', action: 'review-seek', takeId: 'clip-1', time: Infinity }).success).toBe(false);
    expect(phoneStateSchema.safeParse({ aligned: false, recording: false, lastTake: null, lensAvailable: false, message: 'Ready.' }).success).toBe(true);
  });
  it('preserves captured camera optics across save, timeline playback and later setup edits', () => {
    const lens = { ...defaultCameraLens, focalLength: 70, exposure: -1 };
    const asset = cameraTake([{ time: 0, position: [0, 1, 3], quaternion: [0, 0, 0, 1] }, { time: .1, position: [0, 1, 2], quaternion: [0, 0, 0, 1] }]);
    asset.lens = lens;
    const source = insertClip({ ...makeProject(), camera: makeCamera() }, asset, CAMERA_ID, 0);
    const restored = parseProject(JSON.stringify({ ...source, camera: { ...source.camera, lens: defaultCameraLens } }));
    expect(cameraLensAt(restored, .05)).toEqual(lens);
    expect(restored.camera?.lens).toEqual(defaultCameraLens);
    expect(() => parseProject(JSON.stringify({ ...restored, camera: { ...restored.camera, lens: { ...lens, focalLength: Infinity } } }))).toThrow();
  });
});
