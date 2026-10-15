import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/core/releaseFeatures', () => ({ EXPERIMENTAL_OBJECT_INTERACTIONS: true }));
import { insertClip } from '../src/core/clips';
import { HUMANOID_ID, makeProject, parseProject, sample, type Project, type Vec3 } from '../src/core/project';
import { makeSquishyBall, makeSquishAnimation, sampleSquish } from '../src/core/squishyBall';
import { studio } from '../src/core/store';
import { createBodyCapture, registerBodyContactSampler, registerBodyPoseSolver } from '../src/scene/bodyCapture';
import type { PhoneCameraController, PhoneCameraState } from '../src/scene/phoneCamera';
import { bodyPoseFixture } from './fixtures/bodyPose';

const ballId = 'capture-ball';
function scene(): Project {
  return { ...makeProject(), duration: 4, objects: [...makeProject().objects,
    { ...makeSquishyBall([0, 0, 0]), id: ballId },
    { ...makeSquishyBall([0, 0, 0]), id: 'hidden-ball', hidden: true }] };
}
const observation = (time: number) => ({ ...bodyPoseFixture(), time, key: `body-${time}` });
let now: number, capture: ReturnType<typeof createBodyCapture>, controller: PhoneCameraController, phone: PhoneCameraState;
let unregisterSolver: () => void, unregisterContacts: () => void;
let contacts: Vec3[];

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  studio.openProject(scene()); studio.patch({ exporting: false, phoneControl: false, playing: false }); studio.seek(1);
  phone = { connected: true, bodyTracking: false, aligned: false } as PhoneCameraState;
  controller = { id: 'squish-phone', get: () => phone,
    setBodyTracking(enabled: boolean) { phone.bodyTracking = enabled; return true; } } as unknown as PhoneCameraController;
  capture = createBodyCapture();
  unregisterSolver = registerBodyPoseSolver(() => ({ 'arm.L': [-50, 0, 20] }));
  // Ball center is Y=.35, and normalized radius=.35. The left palm presses into its front surface.
  contacts = [[0, .35, .175], [10, 10, 10]];
  unregisterContacts = registerBodyContactSampler(() => contacts);
});
afterEach(() => {
  capture.stop(false); unregisterContacts(); unregisterSolver(); studio.persistNow(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

function start() { capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); }
function advance(milliseconds: number, sourceTime: number) { now += milliseconds; capture.observe(observation(sourceTime), now); }
const amount = () => capture.deformations().find(value => value.objectId === ballId)!.pose.amount;

describe('squishy props in full-body capture', () => {
  it('uses smoothed mapped joints to press visible balls without authoring the scene', () => {
    const sampler = vi.fn((_objectId: string, _joints: Record<string, Vec3>, _project: Project, _time: number) => contacts);
    unregisterContacts(); unregisterContacts = registerBodyContactSampler(sampler);
    const original = studio.get().project;
    start(); advance(100, 2);
    expect(amount()).toBeGreaterThan(.1);
    expect(capture.deformations()).toHaveLength(1);
    expect(sampler).toHaveBeenLastCalledWith(HUMANOID_ID, expect.any(Object), original, 1);
    sampler.mock.lastCall![1]['arm.L'].forEach((value, index) => expect(value).toBeCloseTo([-50, 0, 20][index]));
    expect(capture.deformations()[0].pose.point).toEqual([0, 0, 1]);
    expect(studio.get().project).toBe(original); expect(studio.get().undoCount).toBe(0);
    capture.stop(false); expect(capture.deformations()).toEqual([]); expect(studio.get().preview).toBeNull();
  });

  it('ignores an obscured wrist rather than pressing with an inferred stale hand', () => {
    start();
    const obscured = observation(2); obscured.worldLandmarks[15].visibility = .2;
    now += 100; capture.observe(obscured, now);
    expect(capture.get().tracking).toBe(true); expect(amount()).toBe(0);
    advance(100, 3); expect(amount()).toBeGreaterThan(.1);
  });

  it('springs back after tracking loss and never holds stale contact pressure', () => {
    start(); advance(100, 2); expect(amount()).toBeGreaterThan(.1);
    capture.loseTracking();
    for (let index = 0; index < 140; index++) { now += 16; capture.tick(now); }
    expect(amount()).toBe(0); expect(capture.get()).toMatchObject({ active: true, tracking: false });
    advance(100, 3); expect(amount()).toBeGreaterThan(.1);
    for (let index = 0; index < 180; index++) { now += 16; capture.tick(now); }
    expect(amount()).toBe(0); expect(capture.get().tracking).toBe(false);
  });

  it('records character and deformation as one undoable take on the same rounded clock', () => {
    const original = studio.get().project;
    start(); capture.record();
    advance(83, 2); advance(84, 3); now += 50; capture.finishRecording();
    const saved = studio.get().project;
    const characterClip = saved.clips!.find(clip => clip.objectId === HUMANOID_ID)!;
    const ballClip = saved.clips!.find(clip => clip.objectId === ballId)!;
    expect(capture.get()).toMatchObject({ active: false, recording: false });
    expect(capture.deformations()).toEqual([]); expect(studio.get().undoCount).toBe(1);
    expect(ballClip).toMatchObject({ start: characterClip.start, duration: characterClip.duration });
    expect(ballClip.duration).toBeCloseTo(7 / 30);
    expect(sampleSquish(saved, 1 + ballClip.duration, ballId)!.amount).toBeGreaterThan(.1);
    expect(ballClip.deformation!.samples.every(value => Math.abs(value.time * 30 - Math.round(value.time * 30)) < 1e-6)).toBe(true);
    expect(parseProject(JSON.stringify(saved))).toEqual(saved);
    studio.undo(); expect(studio.get().project).toEqual(original); studio.redo(); expect(studio.get().project).toEqual(saved);
  });

  it('freezes animated prop transforms to their visible capture pose for replay', () => {
    const authored = studio.get().project;
    authored.tracks.push({ objectId: ballId, target: 'model', channel: 'position', keys: [
      { id: 'prop-start', time: 0, value: [0, 0, 0], ease: 'linear' }, { id: 'prop-end', time: 4, value: [4, 0, 0], ease: 'linear' }] });
    studio.openProject(authored); studio.seek(1);
    const original = studio.get().project, visiblePosition = sample(original, 'model', 'position', 1, ballId);
    start(); capture.record(); advance(200, 2); now += 100; capture.finishRecording();
    expect(sample(studio.get().project, 'model', 'position', 1.2, ballId)).toEqual(visiblePosition);
    studio.undo(); expect(studio.get().project).toEqual(original);
  });

  it('protects prop blocks from overwrite and ends both takes at the next prop block', () => {
    for (const at of [.5, 2]) {
      const project = scene(), ball = project.objects.find(value => value.id === ballId)!;
      studio.openProject(insertClip(project, makeSquishAnimation(ball, 1, [
        { time: 0, point: [0, 0, 1], amount: 0 }, { time: 1, point: [0, 0, 1], amount: .2 }]), ballId, at));
      studio.seek(1); const existing = studio.get().project.clips![0];
      start();
      if (at < 1) { expect(() => capture.record()).toThrow(/empty timeline gap/); capture.stop(false); continue; }
      capture.record(); advance(500, 2); advance(500, 3);
      expect(capture.get().active).toBe(false);
      const clips = studio.get().project.clips!;
      expect(clips.filter(clip => clip.id !== existing.id)).toHaveLength(2);
      expect(clips.filter(clip => clip.id !== existing.id).every(clip => clip.start === 1 && clip.duration === 1)).toBe(true);
      expect(clips.find(clip => clip.id === existing.id)).toEqual(existing);
    }
  });

  it('clears deformation and discards unfinished data on project switch or solver failure', () => {
    start(); capture.record(); advance(100, 2);
    studio.openProject(makeProject()); const replacement = studio.get().project;
    capture.tick(now); expect(capture.deformations()).toEqual([]); expect(studio.get().project).toBe(replacement);
    expect(studio.get().undoCount).toBe(0);
    studio.openProject(scene()); start(); advance(100, 2); expect(amount()).toBeGreaterThan(0);
    unregisterContacts(); unregisterContacts = registerBodyContactSampler(() => { throw new Error('Rig unavailable'); });
    advance(100, 3);
    expect(capture.get()).toMatchObject({ active: false, recording: false, message: 'Rig unavailable' });
    expect(capture.deformations()).toEqual([]); expect(studio.get().preview).toBeNull();
  });
});
