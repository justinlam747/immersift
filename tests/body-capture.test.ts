import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clipPreview, insertClip } from '../src/core/clips';
import { FINGER_JOINTS } from '../src/core/fingerRig';
import { validBodyPoseObservation, visibleBodyLandmark, type BodyPoseObservation } from '../src/core/bodyPose';
import { BONES, HUMANOID_ID, makeCamera, makeObject, makeProject, parseProject, sample, sampleHumanoidPose, toQuaternion, type AnimationAsset, type Project, type Vec3 } from '../src/core/project';
import { studio } from '../src/core/store';
import { createBodyCapture, registerBodyPoseSolver } from '../src/scene/bodyCapture';
import type { PhoneCameraController, PhoneCameraState } from '../src/scene/phoneCamera';
import { bodyPoseFixture } from './fixtures/bodyPose';

const finger = 'finger.index.1.L';
const key = (id: string, time: number, value: Vec3) => ({ id, time, value, ease: 'linear' as const });
function authoredScene(): Project {
  const project = makeProject();
  project.duration = 8; project.camera = makeCamera();
  project.objects[0] = { ...project.objects[0], position: [2, 0, -1], rotation: [0, 30, 0], scale: [1.1, 1.1, 1.1], globalPosition: [.5, 0, 0] };
  project.objects.push({ ...makeObject('box'), id: 'prop' });
  project.tracks = [
    { objectId: HUMANOID_ID, target: 'model', channel: 'position', keys: [key('root-start', 0, [2, 0, -1]), key('root-end', 8, [4, 0, -1])] },
    { objectId: HUMANOID_ID, target: 'model', channel: 'rotation', keys: [key('turn-start', 0, [0, 30, 0]), key('turn-end', 8, [0, 60, 0])] },
    { objectId: HUMANOID_ID, target: 'arm.L', channel: 'rotation', keys: [key('arm-start', 0, [-10, 0, 12]), key('arm-end', 8, [-20, 0, 12])] },
    { objectId: HUMANOID_ID, target: 'forearm.R', channel: 'rotation', keys: [key('elbow', 0, [-35, 0, 0])] },
    { objectId: HUMANOID_ID, target: finger, channel: 'rotation', keys: [key('grip-start', 0, [20, 0, 0]), key('grip-end', 8, [60, 0, 0])] },
    { objectId: 'prop', target: 'model', channel: 'rotation', keys: [key('prop-turn', 0, [0, 15, 0])] },
  ];
  return project;
}
function clipAsset(): AnimationAsset {
  return { id: 'existing-performance', name: 'Authored performance', kind: 'humanoid', source: 'edited', duration: 2, tracks: [
    { objectId: HUMANOID_ID, target: 'arm.L', channel: 'rotation', keys: [key('clip-arm-start', 0, [-20, 0, 12]), key('clip-arm-end', 2, [-30, 0, 12])] },
    { objectId: HUMANOID_ID, target: finger, channel: 'rotation', keys: [key('clip-finger', 0, [55, 0, 0])] },
    { objectId: HUMANOID_ID, target: 'model', channel: 'position', keys: [key('clip-root', 0, [3, 0, -1])] },
  ] };
}
const observation = (time: number): BodyPoseObservation => ({ ...bodyPoseFixture(), key: `body-${time}`, time });

let capture: ReturnType<typeof createBodyCapture>, unregister: () => void;
let phoneState: PhoneCameraState, controller: PhoneCameraController, now: number;
let solved: Record<string, Vec3> | undefined;
let canEnable: boolean;
const enableCalls = () => vi.mocked(controller.setBodyTracking).mock.calls.map(([enabled]) => enabled);
beforeEach(() => {
  now = 5000; canEnable = true; solved = { 'arm.L': [-70, 5, 30], 'thigh.R': [-20, 0, 3] };
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  studio.openProject(authoredScene()); studio.patch({ exporting: false, phoneControl: false, playing: false }); studio.seek(2);
  phoneState = { connected: true, bodyTracking: false, aligned: false, recording: false } as PhoneCameraState;
  controller = { id: 'paired-body-phone', get: () => phoneState,
    setBodyTracking: vi.fn((enabled: boolean) => { if (enabled && !canEnable) return false; phoneState.bodyTracking = enabled; return true; }),
  } as unknown as PhoneCameraController;
  capture = createBodyCapture(); unregister = registerBodyPoseSolver((_objectId, frame) => validBodyPoseObservation(frame)
    && [11, 12, 23, 24].every(index => visibleBodyLandmark(frame, index)) ? solved : undefined);
});
afterEach(() => {
  capture.stop(false); unregister(); studio.persistNow(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('paired iPhone full-body capture', () => {
  it('suppresses small stationary jitter while following a fast gesture', () => {
    capture.start(controller, HUMANOID_ID);
    const filtered: number[] = [];
    for (let frame = 0; frame < 40; frame++) {
      solved = { 'arm.L': [frame % 2 ? 2 : -2, 0, 0] };
      now += 100; capture.observe(observation(1 + frame / 10), now);
      if (frame >= 20) filtered.push(sample(studio.get().preview!, 'arm.L', 'rotation', 2)[0]);
    }
    expect(Math.sqrt(filtered.reduce((sum, value) => sum + value * value, 0) / filtered.length)).toBeLessThan(.7);
    solved = { 'arm.L': [90, 0, 0] }; now += 100; capture.observe(observation(5), now);
    const gesture = sample(studio.get().preview!, 'arm.L', 'rotation', 2)[0];
    expect(gesture).toBeGreaterThan(60); expect(gesture).toBeLessThan(90);
  });

  it('filters the same captured movement identically despite uneven network arrival times', () => {
    function movement(delays: number[]) {
      capture.start(controller, HUMANOID_ID);
      const poses: Vec3[] = [];
      for (let frame = 0; frame < 12; frame++) {
        solved = { 'arm.L': [Math.sin(frame / 3) * 45, 5, 10] };
        now += delays[frame % delays.length]; capture.observe(observation(1 + frame / 10), now);
        poses.push(sample(studio.get().preview!, 'arm.L', 'rotation', 2));
      }
      capture.stop(false); return poses;
    }
    expect(movement([20, 180, 80, 120])).toEqual(movement([100]));
  });

  it('restarts a joint after occlusion and takes the short path across rotation wrapping', () => {
    capture.start(controller, HUMANOID_ID);
    solved = { 'arm.L': [0, 0, 179] }; capture.observe(observation(1), now);
    solved = { 'arm.L': [0, 0, -179] }; now += 100; capture.observe(observation(1.1), now);
    const wrapped = sample(studio.get().preview!, 'arm.L', 'rotation', 2);
    expect(toQuaternion(wrapped).angleTo(toQuaternion([0, 0, 180]))).toBeLessThan(Math.PI / 180);
    solved = { 'thigh.R': [-20, 0, 3] }; now += 100; capture.observe(observation(1.2), now);
    solved = { 'arm.L': [-90, 0, 12] }; now += 100; capture.observe(observation(1.3), now);
    expect(sample(studio.get().preview!, 'arm.L', 'rotation', 2)).toEqual(solved['arm.L']);
  });

  it('owns its processing stream independently of UI subscribers and releases it on Stop', () => {
    const stopStream = vi.fn(), startStream = vi.fn(() => stopStream);
    capture = createBodyCapture(startStream);
    const closeSidebar = capture.subscribe(vi.fn());
    capture.start(controller, HUMANOID_ID);
    expect(startStream).toHaveBeenCalledWith(controller, capture);
    closeSidebar();
    capture.observe(observation(1), now);
    expect(capture.get()).toMatchObject({ active: true, tracking: true, objectId: HUMANOID_ID });
    expect(studio.get().preview).not.toBeNull(); expect(stopStream).not.toHaveBeenCalled();
    capture.stop(); capture.stop();
    expect(stopStream).toHaveBeenCalledOnce(); expect(phoneState.bodyTracking).toBe(false);
  });

  it('releases its stream on interruption and rolls back a processing startup failure', () => {
    const stopStream = vi.fn();
    capture = createBodyCapture(() => stopStream); capture.start(controller, HUMANOID_ID);
    studio.openProject({ ...makeProject(), id: 'new-body-scene' }); capture.tick();
    expect(stopStream).toHaveBeenCalledOnce(); expect(capture.get().active).toBe(false);
    capture = createBodyCapture(() => { throw new Error('Body processing unavailable'); });
    expect(() => capture.start(controller, HUMANOID_ID)).toThrow('Body processing unavailable');
    expect(capture.get()).toMatchObject({ active: false, recording: false });
    expect(phoneState.bodyTracking).toBe(false); expect(studio.get().preview).toBeNull();
  });

  it('previews mapped joints while preserving authored fingers, unsolved joints, roots and other objects', () => {
    const original = studio.get().project, serialized = JSON.stringify(original);
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now);
    const preview = studio.get().preview!;
    expect(capture.get()).toMatchObject({ active: true, tracking: true, phoneId: controller.id, objectId: HUMANOID_ID });
    expect(studio.get().project).toBe(original); expect(JSON.stringify(original)).toBe(serialized);
    expect(studio.get().undoCount).toBe(0);
    expect(sample(preview, 'arm.L', 'rotation', 2)).toEqual(solved!['arm.L']);
    expect(sample(preview, finger, 'rotation', 2)).toEqual(sample(original, finger, 'rotation', 2));
    expect(sample(preview, 'forearm.R', 'rotation', 2)).toEqual(sample(original, 'forearm.R', 'rotation', 2));
    for (const channel of ['position', 'rotation', 'scale'] as const) expect(sample(preview, 'model', channel, 2)).toEqual(sample(original, 'model', channel, 2));
    expect(preview.objects[0]).toMatchObject({ position: original.objects[0].position, rotation: original.objects[0].rotation, scale: original.objects[0].scale, globalPosition: original.objects[0].globalPosition });
    expect(preview.objects[1]).toBe(original.objects[1]); expect(preview.camera).toBe(original.camera);
    expect(sample(preview, 'model', 'rotation', 2, 'prop')).toEqual(sample(original, 'model', 'rotation', 2, 'prop'));
    capture.stop();
    expect(studio.get().preview).toBeNull(); expect(studio.get().project).toBe(original);
    expect(studio.get().undoCount).toBe(0); expect(enableCalls()).toEqual([true, false]);
  });

  it('clears stale or unobservable body poses without authoring a change and can reacquire fresh frames', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now);
    const firstPreview = studio.get().preview;
    capture.observe(observation(.9), now + 50); expect(studio.get().preview).toBe(firstPreview);
    now += 751; capture.tick(now);
    expect(studio.get().preview).toBeNull(); expect(capture.get().tracking).toBe(false);
    expect(studio.get().project).toBe(original); expect(studio.get().undoCount).toBe(0);
    solved = undefined; capture.observe(observation(2), now);
    expect(studio.get().preview).toBeNull(); expect(() => capture.savePose()).toThrow(/full body/);
    expect(() => capture.record()).toThrow(/tracking/);
    solved = { 'arm.L': [-90, 0, 12] }; now += 100; capture.observe(observation(3), now);
    expect(capture.get().tracking).toBe(true); expect(sample(studio.get().preview!, 'arm.L', 'rotation', 2)).toEqual(solved['arm.L']);
    capture.stop(false); expect(enableCalls()).toEqual([true, false]);
  });

  it('stops when the phone disconnects and preserves a newer preview owned by another editor operation', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now);
    const otherPreview = { ...original, name: 'Another preview' }; studio.patch({ preview: otherPreview });
    phoneState.connected = false; capture.tick(now + 100);
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    expect(studio.get().preview).toBe(otherPreview); expect(studio.get().project).toBe(original);
    expect(enableCalls()).toEqual([true, false]); expect(studio.get().undoCount).toBe(0);
  });

  it.each([
    { interruption: 'disconnect', clearPreview: false }, { interruption: 'disconnect', clearPreview: true },
    { interruption: 'capture disabled', clearPreview: false }, { interruption: 'capture disabled', clearPreview: true },
  ])('saves the last valid recording on $interruption with preview cleared=$clearPreview', ({ interruption, clearPreview }) => {
    studio.openProject(makeProject()); studio.seek(1);
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 200; capture.observe(observation(2), now);
    const lastGoodPose = sampleHumanoidPose(studio.get().preview!, 1);
    if (clearPreview) studio.patch({ preview: null });
    if (interruption === 'disconnect') phoneState.connected = false; else phoneState.bodyTracking = false;
    now += 600; capture.tick(now);
    const saved = studio.get().project, clip = saved.clips![0];
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    expect(clip).toMatchObject({ objectId: HUMANOID_ID, start: 1, duration: .2 });
    sample(saved, 'arm.L', 'rotation', 1.2).forEach((value, axis) => expect(value).toBeCloseTo(lastGoodPose['arm.L'][axis]));
    expect(studio.get().preview).toBeNull(); expect(studio.get().undoCount).toBe(1);
    expect(enableCalls()).toEqual([true, false]); studio.undo(); expect(studio.get().project).toEqual(original);
  });

  it('discards a disconnected recording while preserving a preview owned by another operation', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 200; capture.observe(observation(2), now);
    const otherPreview = { ...original, name: 'New editor preview' }; studio.patch({ preview: otherPreview });
    phoneState.connected = false; now += 100; capture.tick(now);
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    expect(studio.get().project).toBe(original); expect(studio.get().preview).toBe(otherPreview);
    expect(studio.get().undoCount).toBe(0); expect(enableCalls()).toEqual([true, false]);
  });

  it('drops low-confidence body observations before they can preview or save a pose', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now);
    const obscured = observation(2); obscured.landmarks[11].visibility = .2;
    now += 100; capture.observe(obscured, now);
    expect(capture.get().tracking).toBe(false); expect(studio.get().preview).toBeNull();
    expect(() => capture.savePose()).toThrow(); expect(studio.get().project).toBe(original);
    expect(studio.get().undoCount).toBe(0);
    now += 100; capture.observe(observation(3), now); expect(capture.get().tracking).toBe(true);
  });

  it('drops a recording on project switch without overwriting the new scene', () => {
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 200; capture.observe(observation(2), now);
    studio.openProject({ ...makeProject(), id: 'different-scene' });
    const replacement = studio.get().project;
    capture.tick(now); capture.finishRecording(); capture.stop();
    expect(studio.get().project).toBe(replacement); expect(studio.get().preview).toBeNull();
    expect(studio.get().undoCount).toBe(0); expect(replacement.clips).toBeUndefined();
    expect(capture.get().active).toBe(false); expect(enableCalls()).toEqual([true, false]);
  });

  it('saves into the current authored clip as one undoable pose edit', () => {
    studio.openProject(insertClip(authoredScene(), clipAsset(), HUMANOID_ID, 1));
    studio.selectClip(studio.get().project.clips![0].id, true); studio.seek(2);
    const original = studio.get().project, clip = original.clips![0];
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.savePose();
    const saved = studio.get().project, edited = saved.clips![0];
    expect(capture.get().active).toBe(false); expect(studio.get().preview).toBeNull(); expect(studio.get().undoCount).toBe(1);
    expect(edited.id).toBe(clip.id); expect(edited.start).toBe(clip.start); expect(edited.duration).toBe(clip.duration);
    expect(sample(saved, 'arm.L', 'rotation', 2)).toEqual(solved!['arm.L']);
    expect(sample(saved, finger, 'rotation', 2)).toEqual(sample(original, finger, 'rotation', 2));
    expect(edited.tracks.find(track => track.target === finger)).toEqual(clip.tracks.find(track => track.target === finger));
    expect(edited.tracks.find(track => track.target === 'head')).toBeUndefined();
    expect(edited.tracks.find(track => track.target === 'model')).toEqual(clip.tracks.find(track => track.target === 'model'));
    expect(saved.objects).toEqual(original.objects); expect(saved.tracks).toEqual(original.tracks);
    studio.undo(); expect(studio.get().project).toEqual(original);
    studio.redo(); expect(studio.get().project).toEqual(saved);
    expect(parseProject(JSON.stringify(saved))).toEqual(saved); expect(enableCalls()).toEqual([true, false]);
  });

  it('records a canonical editable humanoid clip with one undo and no live project mutation', () => {
    studio.openProject(makeProject()); studio.patch({ exporting: false, phoneControl: false }); studio.seek(1);
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    expect(capture.get().recording).toBe(true);
    solved = { 'arm.L': [-30, 0, 12], 'thigh.R': [-10, 0, 3] }; now += 200; capture.observe(observation(2), now);
    expect(studio.get().project).toBe(original); expect(studio.get().undoCount).toBe(0);
    const finalPose = sampleHumanoidPose(studio.get().preview!, 1);
    now += 100; capture.finishRecording();
    const saved = studio.get().project, clip = saved.clips![0];
    expect(capture.get()).toMatchObject({ active: false, recording: false }); expect(studio.get().preview).toBeNull();
    expect(studio.get().undoCount).toBe(1); expect(clip).toMatchObject({ objectId: HUMANOID_ID, start: 1, duration: .3, source: 'edited', name: 'Phone full-body take' });
    const knownJoints = new Set([...BONES, ...FINGER_JOINTS].map(joint => joint.id));
    expect(clip.tracks.every(track => track.objectId === HUMANOID_ID && (track.target === 'model'
      || knownJoints.has(track.target) && (track.channel === 'rotation' || track.target === 'hips' && track.channel === 'position')))).toBe(true);
    sample(saved, 'arm.L', 'rotation', 1).forEach((value, axis) => expect(value).toBeCloseTo([-70, 5, 30][axis]));
    sample(saved, 'arm.L', 'rotation', 1.3).forEach((value, axis) => expect(value).toBeCloseTo(finalPose['arm.L'][axis]));
    expect(saved.camera).toEqual(original.camera); expect(parseProject(JSON.stringify(saved))).toEqual(saved);
    studio.undo(); expect(studio.get().project).toEqual(original); studio.redo(); expect(studio.get().project).toEqual(saved);
    expect(enableCalls()).toEqual([true, false]);
  });

  it('replays the same authored fingers and model transforms that were visible during recording', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now);
    const preview = studio.get().preview!; capture.record();
    now += 200; capture.observe(observation(2), now); now += 100; capture.finishRecording();
    const recorded = studio.get().project;
    expect(sample(recorded, finger, 'rotation', 2)).toEqual(sample(preview, finger, 'rotation', 2));
    for (const channel of ['position', 'rotation', 'scale'] as const) expect(sample(recorded, 'model', channel, 2)).toEqual(sample(preview, 'model', channel, 2));
    expect(sample(recorded, 'model', 'rotation', 2, 'prop')).toEqual(sample(original, 'model', 'rotation', 2, 'prop'));
  });

  it('finishes at the scene end with capture and tracking fully stopped', () => {
    studio.openProject({ ...makeProject(), duration: 2 }); studio.seek(1);
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 500; capture.observe(observation(2), now); now += 500; capture.observe(observation(3), now);
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    expect(studio.get().preview).toBeNull(); expect(studio.get().project.clips).toHaveLength(1);
    expect(studio.get().project.clips![0]).toMatchObject({ start: 1, duration: 1 });
    expect(enableCalls()).toEqual([true, false]);
  });

  it('saves only the usable recording before prolonged confidence loss and releases capture', () => {
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 200; capture.observe(observation(2), now);
    const lastGoodPose = sampleHumanoidPose(studio.get().preview!, 2);
    const obscured = observation(3); obscured.worldLandmarks[23].visibility = .1;
    now += 100; capture.observe(obscured, now); expect(capture.get().tracking).toBe(false);
    now += 651; capture.tick(now);
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    const clip = studio.get().project.clips!.find(value => value.id === studio.get().selectedClip)!;
    expect(clip).toMatchObject({ start: 2, duration: .2 });
    sample(clipPreview(studio.get().project, clip.id), 'arm.L', 'rotation', 2.2)
      .forEach((value, axis) => expect(value).toBeCloseTo(lastGoodPose['arm.L'][axis]));
    expect(studio.get().undoCount).toBe(1); expect(studio.get().preview).toBeNull(); expect(enableCalls()).toEqual([true, false]);
  });

  it('discards an unusably short stale recording without changing the project', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 751; capture.tick(now);
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    expect(studio.get().project).toBe(original); expect(studio.get().preview).toBeNull(); expect(studio.get().undoCount).toBe(0);
    expect(enableCalls()).toEqual([true, false]);
  });

  it('can rebase a reset source clock and drops an in-progress take if the source resets', () => {
    const original = studio.get().project;
    capture.start(controller, HUMANOID_ID); capture.observe(observation(100), now);
    capture.resetSource(); expect(capture.get().tracking).toBe(false); expect(studio.get().preview).toBeNull();
    now += 100; capture.observe(observation(.1), now); expect(capture.get().tracking).toBe(true);
    capture.record(); now += 100; capture.observe(observation(.2), now); capture.resetSource();
    expect(capture.get()).toMatchObject({ active: false, recording: false, tracking: false });
    expect(studio.get().preview).toBeNull(); expect(studio.get().project).toBe(original);
    expect(studio.get().undoCount).toBe(0); expect(enableCalls()).toEqual([true, false]);
  });

  it('rejects recording inside authored blocks or a gap shorter than three frames', () => {
    for (const start of [1, 61 / 30]) {
      studio.openProject(insertClip(authoredScene(), clipAsset(), HUMANOID_ID, start)); studio.seek(2);
      const original = studio.get().project;
      capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now);
      expect(() => capture.record()).toThrow(start === 1 ? /empty timeline gap/ : /leave space/);
      expect(capture.get().recording).toBe(false); expect(studio.get().project).toBe(original); expect(studio.get().undoCount).toBe(0);
      capture.stop(false);
    }
  });

  it('ends a body take at the next authored character block and keeps that block intact', () => {
    studio.openProject(insertClip(authoredScene(), clipAsset(), HUMANOID_ID, 3)); studio.seek(2);
    const original = studio.get().project, existing = original.clips![0];
    capture.start(controller, HUMANOID_ID); capture.observe(observation(1), now); capture.record();
    now += 500; capture.observe(observation(2), now); now += 500; capture.observe(observation(3), now);
    const recorded = studio.get().project, take = recorded.clips!.find(clip => clip.id === studio.get().selectedClip)!;
    expect(capture.get()).toMatchObject({ active: false, tracking: false, recording: false });
    expect(take).toMatchObject({ start: 2, duration: 1 });
    expect(recorded.clips!.find(clip => clip.id === existing.id)).toEqual(existing);
    expect(sample(recorded, 'arm.L', 'rotation', 3)).toEqual(sample(original, 'arm.L', 'rotation', 3));
    expect(studio.get().undoCount).toBe(1); expect(enableCalls()).toEqual([true, false]);
  });

  it('rejects busy, disconnected or unavailable targets before enabling capture', () => {
    const original = studio.get().project;
    for (const patch of [{ exporting: true }, { phoneControl: true }, { preview: original }]) {
      studio.patch(patch); expect(() => capture.start(controller, HUMANOID_ID)).toThrow(/stop camera or POV/);
      studio.patch({ exporting: false, phoneControl: false, preview: null });
    }
    phoneState.connected = false; expect(() => capture.start(controller, HUMANOID_ID)).toThrow(/Connect/); phoneState.connected = true;
    expect(() => capture.start(controller, 'prop')).toThrow(/humanoid/);
    expect(() => capture.start(controller, 'missing')).toThrow(/humanoid/);
    expect(enableCalls()).toEqual([]);
    canEnable = false; expect(() => capture.start(controller, HUMANOID_ID)).toThrow(/Connect/);
    expect(capture.get().active).toBe(false); expect(studio.get().project).toBe(original); expect(studio.get().undoCount).toBe(0);
  });
});
