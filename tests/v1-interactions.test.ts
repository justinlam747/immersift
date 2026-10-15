import { afterEach, expect, it, vi } from 'vitest';
import type { PhoneCameraController } from '../src/scene/phoneCamera';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('v1 preserves existing ball playback but captures only the character and refuses cup grabbing', async () => {
  vi.stubEnv('VITE_EXPERIMENTAL_OBJECT_INTERACTIONS', 'false'); vi.resetModules();
  const { EXPERIMENTAL_OBJECT_INTERACTIONS } = await import('../src/core/releaseFeatures');
  expect(EXPERIMENTAL_OBJECT_INTERACTIONS).toBe(false);
  const { makeProject, HUMANOID_ID } = await import('../src/core/project');
  const { makeSquishyBall, makeSquishAnimation, sampleSquish } = await import('../src/core/squishyBall');
  const { insertClip } = await import('../src/core/clips');
  const { studio } = await import('../src/core/store');
  const { createBodyCapture, registerBodyPoseSolver } = await import('../src/scene/bodyCapture');
  const { createPhoneCamera } = await import('../src/scene/phoneCamera');
  const { bodyPoseFixture } = await import('./fixtures/bodyPose');
  const ball = makeSquishyBall(), project = makeProject();
  studio.openProject(insertClip({ ...project, objects: [...project.objects, ball] }, makeSquishAnimation(ball, 2,
    [{ time: 0, point: [0, 0, 1], amount: .4 }, { time: 2, point: [0, 0, 1], amount: 0 }]), ball.id, 0));
  expect(sampleSquish(studio.get().project, 0, ball.id)?.amount).toBe(.4);
  const phone = createPhoneCamera();
  expect(phone.setGrabTarget(ball.id)).toBe(false);
  expect(phone.get().grabTargetId).toBeNull();
  let now = 1000; vi.spyOn(performance, 'now').mockImplementation(() => now);
  const controller = { id: 'v1-body', get: () => ({ connected: true, bodyTracking: true, aligned: false }), setBodyTracking: () => true } as unknown as PhoneCameraController;
  const capture = createBodyCapture(), unregister = registerBodyPoseSolver(() => ({ 'arm.L': [20, 0, 0] }));
  try {
    capture.start(controller, HUMANOID_ID);
    capture.observe({ ...bodyPoseFixture(), time: 1 }, now);
    expect(capture.deformations()).toEqual([]);
    // An existing ball clip must not block ordinary motion capture in v1.
    capture.record(); now += 200;
    capture.observe({ ...bodyPoseFixture(), time: 2 }, now); capture.finishRecording();
    expect(studio.get().project.clips!.filter(clip => clip.objectId === ball.id)).toHaveLength(1);
    expect(studio.get().project.clips!.some(clip => clip.objectId === HUMANOID_ID)).toBe(true);
  } finally { capture.stop(false); unregister(); phone.disconnect(); studio.persistNow(); }
});
