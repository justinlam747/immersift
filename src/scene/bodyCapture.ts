import { useSyncExternalStore } from 'react';
import { fromQuaternion, relativePosition, sample, sampleHumanoidPose, toQuaternion, type Project, type Vec3 } from '../core/project';
import { bodyPoseTake, previewBodyPose, type BodyPoseSample } from '../core/bodyRecording';
import { visibleBodyLandmark, type BodyPoseObservation } from '../core/bodyPose';
import { createOneEuroQuaternionFilter } from '../core/handSmoothing';
import { studio } from '../core/store';
import { EXPERIMENTAL_OBJECT_INTERACTIONS } from '../core/releaseFeatures';
import { makeSquishAnimation, restSquish, stepSquish, worldToSquishPoint, type SquishPose, type SquishState } from '../core/squishyBall';
import type { PhoneCameraController } from './phoneCamera';
import { startBodyCaptureStream } from './bodyCaptureStream';

type Solver = (objectId: string, observation: BodyPoseObservation, project: Project, time: number) => Record<string, Vec3> | undefined;
let solver: Solver | undefined;
type ContactSampler = (objectId: string, joints: Record<string, Vec3>, project: Project, time: number) => Vec3[];
let contactSampler: ContactSampler | undefined;
export function registerBodyPoseSolver(handler: Solver) {
  solver = handler;
  return () => { if (solver === handler) { solver = undefined; bodyCapture.stop(); } };
}
export function registerBodyContactSampler(handler: ContactSampler) {
  contactSampler = handler;
  return () => { if (contactSampler === handler) { contactSampler = undefined; bodyCapture.stop(); } };
}

const MAX_AGE_MS = 750;
interface CaptureState { phoneId: string | null; objectId: string | null; active: boolean; tracking: boolean; recording: boolean; elapsed: number; message: string }
interface SquishyCapture { objectId: string; state: SquishState; contact?: Vec3; samples: Array<SquishPose & { time: number }> }

export function createBodyCapture(startStream?: typeof startBodyCaptureStream) {
  let state: CaptureState = { phoneId: null, objectId: null, active: false, tracking: false, recording: false, elapsed: 0, message: 'Place your phone so your whole body is visible.' };
  const listeners = new Set<() => void>();
  let session: { controller: PhoneCameraController; project: Project; time: number; preview?: Project;
    joints?: Record<string, Vec3>; posedJoints?: Record<string, Vec3>; observedAt: number; sourceTime: number; recordingAt?: number; recordingLimit?: number; samples: BodyPoseSample[]; stopStream?: () => void;
    squishy: SquishyCapture[]; deformedAt: number;
    jointFilters: Map<string, ReturnType<typeof createOneEuroQuaternionFilter>> } | undefined;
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
  function recordDeformations(now: number) {
    if (!session || session.recordingAt === undefined) return;
    const time = Math.min((now - session.recordingAt) / 1000, session.recordingLimit!);
    for (const entry of session.squishy) {
      if (time - (entry.samples.at(-1)?.time ?? -Infinity) < 1 / 30 - 1e-8) continue;
      entry.samples.push({ time, point: [...entry.state.point], amount: entry.state.amount });
    }
  }
  function deform(now: number) {
    if (!session || now <= session.deformedAt) return;
    const delta = (now - session.deformedAt) / 1000;
    session.deformedAt = now;
    for (const entry of session.squishy) {
      const object = session.project.objects.find(object => object.id === entry.objectId)!;
      entry.state = stepSquish(entry.state, now - session.observedAt <= MAX_AGE_MS ? entry.contact : undefined, delta, object.squishy!);
    }
    recordDeformations(now);
  }
  const capture = {
    get: () => state,
    deformations: (): Array<{ objectId: string; pose: SquishPose }> => session?.squishy.map(entry => ({ objectId: entry.objectId,
      pose: { point: [...entry.state.point], amount: entry.state.amount } })) ?? [],
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start(controller: PhoneCameraController, objectId: string) {
      if (session) capture.stop();
      const editor = studio.get();
      if (!editor.project.objects.some(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Select a visible humanoid for body capture.');
      if (editor.exporting || editor.preview || editor.phoneControl || !controller.get().connected || !controller.setBodyTracking(true)) throw new Error('Connect the phone and stop camera or POV control before body capture.');
      studio.patch({ playing: false, objectId, selected: 'model', selectionActive: false });
      session = { controller, project: editor.project, time: editor.time, observedAt: -Infinity, sourceTime: -Infinity, samples: [], jointFilters: new Map(),
        squishy: editor.project.objects.filter(object => EXPERIMENTAL_OBJECT_INTERACTIONS && object.kind === 'box' && object.squishy && !object.hidden)
          .map(object => ({ objectId: object.id, state: restSquish(), samples: [] })), deformedAt: performance.now() };
      update({ phoneId: controller.id, objectId, active: true, tracking: false, recording: false, elapsed: 0, message: 'Waiting for a visible body…' });
      try { session.stopStream = startStream?.(controller, capture); }
      catch (error) { capture.stop(false); throw error; }
    },
    observe(observation: BodyPoseObservation, now = performance.now()) {
      if (!session || !validSession()) { endInterruptedSession(); return; }
      if (session.recordingAt !== undefined && now - session.observedAt > MAX_AGE_MS) { capture.finishRecording(session.samples.at(-1)?.time); return; }
      if (observation.time <= session.sourceTime) return;
      session.sourceTime = observation.time;
      let solved: Record<string, Vec3> | undefined;
      try { solved = solver?.(state.objectId!, observation, session.project, session.time); }
      catch (error) { capture.stop(false); update({ message: (error as Error).message }); return; }
      if (!solved || !Object.keys(solved).length) { capture.loseTracking(); return; }
      const joints = sampleHumanoidPose(session.project, session.time, state.objectId!);
      // Use capture time, not network arrival intervals. Missing joints restart at
      // their next observation rather than carrying a stale pose through occlusion.
      for (const id of session.jointFilters.keys()) if (!(id in solved)) session.jointFilters.delete(id);
      for (const [id, value] of Object.entries(solved)) {
        const rotation = toQuaternion(value);
        let filter = session.jointFilters.get(id);
        if (!filter) {
          filter = createOneEuroQuaternionFilter({ minCutoff: .8, beta: .8, derivativeCutoff: 1, maxGap: .3 });
          session.jointFilters.set(id, filter);
          filter.reset(rotation.toArray(), observation.time);
          joints[id] = value;
        } else joints[id] = fromQuaternion(rotation.fromArray(filter.filter(rotation.toArray(), observation.time)!));
      }
      session.joints = joints; session.posedJoints = Object.fromEntries(Object.keys(solved).map(id => [id, joints[id]])); session.observedAt = now;
      let contacts: Vec3[];
      try { contacts = session.squishy.length ? contactSampler?.(state.objectId!, joints, session.project, session.time)
        .filter((_point, index) => index < 2 && visibleBodyLandmark(observation, index === 0 ? 15 : 16)) ?? [] : []; }
      catch (error) { capture.stop(false); update({ message: (error as Error).message }); return; }
      for (const entry of session.squishy) {
        entry.contact = contacts.map(point => worldToSquishPoint(session!.project, session!.time, entry.objectId, point))
          .filter((point): point is Vec3 => !!point).sort((a, b) => Math.hypot(...a) - Math.hypot(...b))[0];
      }
      deform(now);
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
      deform(now);
      if (session.recordingAt !== undefined && now - session.recordingAt >= session.recordingLimit! * 1000) capture.finishRecording();
    },
    loseTracking() {
      clearPreview(); if (session) { session.joints = undefined; session.jointFilters.clear(); session.squishy.forEach(entry => { entry.contact = undefined; }); }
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
      const capturedIds = new Set([state.objectId!, ...session.squishy.map(entry => entry.objectId)]);
      const clips = session.project.clips?.filter(clip => capturedIds.has(clip.objectId)) ?? [];
      if (clips.some(clip => clip.start <= session!.time && clip.start + clip.duration > session!.time)) throw new Error('Move the playhead into an empty timeline gap before recording a body take.');
      session.recordingLimit = Math.min(session.project.duration, ...clips.filter(clip => clip.start > session!.time).map(clip => clip.start)) - session.time;
      if (session.recordingLimit < .1) throw new Error('Move the playhead earlier to leave space for a body take.');
      session.recordingAt = performance.now(); session.samples = [{ time: 0, joints: session.joints }];
      session.squishy.forEach(entry => { entry.samples = [{ time: 0, point: [...entry.state.point], amount: entry.state.amount }]; });
      update({ recording: true, elapsed: 0, message: 'Recording your full-body performance…' });
    },
    finishRecording(endTime?: number) {
      if (!session || session.recordingAt === undefined) return;
      const { project, time, samples, recordingAt, recordingLimit, squishy } = session, objectId = state.objectId!;
      const duration = Math.min(endTime ?? (performance.now() - recordingAt) / 1000, recordingLimit!);
      session.recordingAt = undefined;
      capture.stop(false);
      try {
        const anchor = { position: relativePosition(project, objectId, sample(project, 'model', 'position', time, objectId)),
          rotation: sample(project, 'model', 'rotation', time, objectId), scale: sample(project, 'model', 'scale', time, objectId),
          hipsOffset: sample(project, 'hips', 'position', time, objectId) };
        const asset = bodyPoseTake(samples, objectId, duration, anchor);
        const objectTakes = squishy.map(entry => {
          const object = project.objects.find(object => object.id === entry.objectId)!;
          const values = entry.samples.filter(sample => sample.time <= duration).map(sample => ({ ...sample, time: sample.time / duration * asset.duration }));
          const last = values.at(-1)!;
          if (last.time < asset.duration) values.push({ ...last, time: asset.duration });
          return { objectId: object.id, asset: makeSquishAnimation(object, asset.duration, values, {
            position: relativePosition(project, object.id, sample(project, 'model', 'position', time, object.id)),
            rotation: sample(project, 'model', 'rotation', time, object.id), scale: sample(project, 'model', 'scale', time, object.id),
          }) };
        });
        studio.recordPhoneTake(asset, time, project, objectId, { objectTakes });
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
