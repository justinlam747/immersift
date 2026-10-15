import { useSyncExternalStore } from 'react';
import { fromQuaternion, relativePosition, sample, sampleHumanoidPose, toQuaternion, type Project, type Vec3 } from '../core/project';
import { bodyPoseTake, previewBodyPose, type BodyPoseSample } from '../core/bodyRecording';
import type { BodyPoseObservation } from '../core/bodyPose';
import { studio } from '../core/store';
import type { PhoneCameraController } from './phoneCamera';
import { startBodyCaptureStream } from './bodyCaptureStream';

type Solver = (objectId: string, observation: BodyPoseObservation, project: Project, time: number) => Record<string, Vec3> | undefined;
let solver: Solver | undefined;
export function registerBodyPoseSolver(handler: Solver) {
  solver = handler;
  return () => { if (solver === handler) { solver = undefined; bodyCapture.stop(); } };
}

const MAX_AGE_MS = 750;
interface CaptureState { phoneId: string | null; objectId: string | null; active: boolean; tracking: boolean; recording: boolean; elapsed: number; message: string }

export function createBodyCapture(startStream?: typeof startBodyCaptureStream) {
  let state: CaptureState = { phoneId: null, objectId: null, active: false, tracking: false, recording: false, elapsed: 0, message: 'Place your phone so your whole body is visible.' };
  const listeners = new Set<() => void>();
  let session: { controller: PhoneCameraController; project: Project; time: number; preview?: Project;
    joints?: Record<string, Vec3>; posedJoints?: Record<string, Vec3>; observedAt: number; sourceTime: number; recordingAt?: number; recordingLimit?: number; samples: BodyPoseSample[]; stopStream?: () => void } | undefined;
  function update(patch: Partial<CaptureState>) {
    if (!Object.entries(patch).some(([key, value]) => state[key as keyof CaptureState] !== value)) return;
    state = { ...state, ...patch }; listeners.forEach(listener => listener());
  }
  function clearPreview() { if (session?.preview && studio.get().preview === session.preview) studio.patch({ preview: null }); if (session) session.preview = undefined; }
  function validSession() {
    if (!session) return false;
    const editor = studio.get(), phone = session.controller.get();
    return editor.project === session.project && !editor.exporting && !editor.phoneControl && !editor.playing
      && (!editor.preview || editor.preview === session.preview) && phone.connected && phone.bodyTracking && !phone.aligned;
  }
  function endInterruptedSession() {
    if (!session) return;
    const editor = studio.get(), phone = session.controller.get();
    const canKeepTake = session.recordingAt !== undefined && (!phone.connected || !phone.bodyTracking)
      && editor.project === session.project && !editor.exporting && !editor.phoneControl
      && (!editor.preview || editor.preview === session.preview);
    if (canKeepTake) capture.finishRecording(session.samples.at(-1)?.time);
    else capture.stop(false);
  }
  const capture = {
    get: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start(controller: PhoneCameraController, objectId: string) {
      if (session) capture.stop();
      const editor = studio.get();
      if (!editor.project.objects.some(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Select a visible humanoid for body capture.');
      if (editor.exporting || editor.preview || editor.phoneControl || !controller.get().connected || !controller.setBodyTracking(true)) throw new Error('Connect the phone and stop camera or POV control before body capture.');
      studio.patch({ playing: false, objectId, selected: 'model', selectionActive: false });
      session = { controller, project: editor.project, time: editor.time, observedAt: -Infinity, sourceTime: -Infinity, samples: [] };
      update({ phoneId: controller.id, objectId, active: true, tracking: false, recording: false, elapsed: 0, message: 'Waiting for a visible body…' });
      try { session.stopStream = startStream?.(controller, capture); }
      catch (error) { capture.stop(false); throw error; }
    },
    observe(observation: BodyPoseObservation, now = performance.now()) {
      if (!session || !validSession()) { endInterruptedSession(); return; }
      if (session.recordingAt !== undefined && now - session.observedAt > MAX_AGE_MS) { capture.finishRecording(session.samples.at(-1)?.time); return; }
      if (observation.time <= session.sourceTime) return;
      session.sourceTime = observation.time;
      const solved = solver?.(state.objectId!, observation, session.project, session.time);
      if (!solved || !Object.keys(solved).length) { capture.loseTracking(); return; }
      const previous = session.joints, dt = (now - session.observedAt) / 1000;
      const joints = sampleHumanoidPose(session.project, session.time, state.objectId!);
      for (const [id, value] of Object.entries(solved)) joints[id] = previous && dt < .75
        ? fromQuaternion(toQuaternion(previous[id] ?? value).slerp(toQuaternion(value), 1 - Math.exp(-Math.max(0, dt) * 14))) : value;
      session.joints = joints; session.posedJoints = Object.fromEntries(Object.keys(solved).map(id => [id, joints[id]])); session.observedAt = now;
      session.preview = previewBodyPose(session.project, state.objectId!, session.time, joints);
      studio.patch({ preview: session.preview, time: session.time, playing: false });
      let elapsed: number | undefined;
      if (session.recordingAt !== undefined) {
        const time = Math.min((now - session.recordingAt) / 1000, session.recordingLimit!);
        if (time > (session.samples.at(-1)?.time ?? -1)) session.samples.push({ time, joints });
        elapsed = time;
        if (time >= session.recordingLimit!) { capture.finishRecording(); return; }
      }
      update({ tracking: true, message: state.recording ? 'Recording your full-body performance…' : `Body pose mapped · ${Object.keys(solved).length} joints`,
        ...(elapsed === undefined ? {} : { elapsed }) });
    },
    tick(now = performance.now()) {
      if (!session) return;
      if (!validSession()) { endInterruptedSession(); return; }
      if (session.recordingAt !== undefined && now - session.observedAt > MAX_AGE_MS) { capture.finishRecording(session.samples.at(-1)?.time); return; }
      if (now - session.observedAt > MAX_AGE_MS && state.tracking) capture.loseTracking();
      if (session.recordingAt !== undefined && now - session.recordingAt >= session.recordingLimit! * 1000) capture.finishRecording();
    },
    loseTracking() {
      clearPreview(); if (session) session.joints = undefined;
      if (state.tracking) update({ tracking: false, message: 'Body tracking lost. Keep shoulders, hips and limbs in view.' });
    },
    resetSource() {
      if (!session) return;
      if (state.recording) { capture.stop(false); update({ message: 'The phone camera session changed. Start a new body take.' }); return; }
      capture.loseTracking(); session.sourceTime = -Infinity; session.observedAt = -Infinity;
    },
    savePose() {
      if (!session || !state.tracking || !session.joints || !validSession()) throw new Error('Show your full body before saving a pose.');
      const { project, posedJoints, time } = session, objectId = state.objectId!;
      capture.stop(false); studio.patch({ time }); studio.saveBodyPose(objectId, posedJoints!, project);
      update({ message: 'Full-body pose saved at the playhead.' });
    },
    record() {
      if (!session || !validSession() || !state.tracking || !session.joints) throw new Error('Wait for body tracking before recording.');
      const clips = session.project.clips?.filter(clip => clip.objectId === state.objectId) ?? [];
      if (clips.some(clip => clip.start <= session!.time && clip.start + clip.duration > session!.time)) throw new Error('Move the playhead into an empty timeline gap before recording a body take.');
      session.recordingLimit = Math.min(session.project.duration, ...clips.filter(clip => clip.start > session!.time).map(clip => clip.start)) - session.time;
      if (session.recordingLimit < .1) throw new Error('Move the playhead earlier to leave space for a body take.');
      session.recordingAt = performance.now(); session.samples = [{ time: 0, joints: session.joints }];
      update({ recording: true, elapsed: 0, message: 'Recording your full-body performance…' });
    },
    finishRecording(endTime?: number) {
      if (!session || session.recordingAt === undefined) return;
      const { project, time, samples, recordingAt, recordingLimit } = session, objectId = state.objectId!;
      const duration = Math.min(endTime ?? (performance.now() - recordingAt) / 1000, recordingLimit!);
      session.recordingAt = undefined;
      capture.stop(false);
      try {
        const anchor = { position: relativePosition(project, objectId, sample(project, 'model', 'position', time, objectId)),
          rotation: sample(project, 'model', 'rotation', time, objectId), scale: sample(project, 'model', 'scale', time, objectId),
          hipsOffset: sample(project, 'hips', 'position', time, objectId) };
        studio.recordPhoneTake(bodyPoseTake(samples, objectId, duration, anchor), time, project, objectId);
        update({ message: 'Full-body take saved to the timeline.' });
      } catch (error) { update({ message: (error as Error).message }); }
    },
    stop(saveRecording = true) {
      if (!session) return;
      if (saveRecording && session.recordingAt !== undefined) { capture.finishRecording(); return; }
      clearPreview(); const { controller, stopStream } = session; session = undefined;
      stopStream?.();
      controller.setBodyTracking(false);
      update({ active: false, tracking: false, recording: false, phoneId: null, objectId: null, message: 'Body capture stopped.' });
    },
  };
  return capture;
}

export const bodyCapture = createBodyCapture(startBodyCaptureStream);
export const useBodyCapture = () => useSyncExternalStore(bodyCapture.subscribe, bodyCapture.get, bodyCapture.get);
