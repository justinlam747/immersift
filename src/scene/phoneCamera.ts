import { useSyncExternalStore } from 'react';
import { Quaternion } from 'three';
import { BONES, CAMERA_ID, fromQuaternion, relativePosition, sample, uid, type Project, type Vec3 } from '../core/project';
import { phonePoseSchema, translationScaleSchema, type PhoneEvent, type PhonePairing, type PhonePose } from '../core/phoneProtocol';
import { alignPhone, cameraTake, cameraRecordingSchema, defaultCameraRecording, interpolateMotionSample, type CameraRecording, type MotionSample } from '../core/phoneMotion';
import { alignPhonePov, povTake, type PovAnchor, type PovSample } from '../core/phonePov';
import { studio } from '../core/store';
import { changeCameraView } from './cameraNavigation';
import { PhonePreview, initialPreviewState, type PreviewState } from './phonePreview';

interface State {
  mode: 'camera' | 'pov'; targetId: string | null;
  pairing: PhonePairing | null; connected: boolean; tracking: 'waiting' | PhonePose['tracking'];
  aligned: boolean; recording: boolean; elapsed: number; message: string;
  paused: boolean; translationScale: number;
  preview: PreviewState;
  recordingOptions: CameraRecording;
}
let state: State = { mode: 'camera', targetId: null, pairing: null, connected: false, tracking: 'waiting', aligned: false, recording: false, paused: false, translationScale: 5, elapsed: 0, message: '', preview: initialPreviewState, recordingOptions: defaultCameraRecording };
const listeners = new Set<() => void>();
let events: EventSource | undefined, watch: ReturnType<typeof setInterval> | undefined;
let latest: PhonePose | undefined, receivedAt = 0, revision = 0;
let mapPose: ReturnType<typeof alignPhone> | undefined, live: MotionSample | undefined;
let mapPov: ReturnType<typeof alignPhonePov> | undefined, livePov: PovSample | undefined, anchor: PovAnchor | undefined;
let povJoints: Record<string, Vec3> = {}, povScale: Vec3 = [1, 1, 1];
let povModelScale: Vec3 = [1, 1, 1];
let take: { project: Project; objectId: string; start: number; limit: number; samples: MotionSample[]; povSamples: PovSample[]; pausedSeconds: number; pauseAt?: number; options: CameraRecording } | undefined;
let povAnchor: ((objectId: string) => Promise<PovAnchor>) | undefined;
export function registerPhonePovAnchor(handler: NonNullable<typeof povAnchor>) {
  povAnchor = handler;
  return () => { if (povAnchor === handler) povAnchor = undefined; };
}
const preview = typeof document === 'undefined' ? undefined : new PhonePreview(value => update({ preview: value }));
let stateMessages: Promise<unknown> = Promise.resolve();
function update(patch: Partial<State>) { state = { ...state, ...patch }; listeners.forEach(listener => listener()); }
function sendState() {
  const id = state.pairing?.id;
  if (!id) return;
  const body = JSON.stringify({ aligned: state.aligned, recording: state.recording, paused: state.paused, translationScale: state.translationScale, mode: state.mode });
  stateMessages = stateMessages.catch(() => {}).then(() => {
    if (state.pairing?.id !== id) return;
    return fetch(`/api/phone/${id}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(2000) });
  }).catch(() => {});
}
function stopTake(message = 'Take saved. Open Animate to replay and adjust it.') {
  const finished = take; take = undefined;
  if (finished) {
    try {
      const object = finished.project.objects.find(object => object.id === finished.objectId);
      const asset = finished.objectId === CAMERA_ID ? cameraTake(finished.samples, finished.options)
        : povTake(finished.povSamples.map(sample => ({ ...sample, position: relativePosition(finished.project, finished.objectId, sample.position) })), finished.options);
      if (finished.objectId !== CAMERA_ID && object) {
        // A clip replaces the object's timeline channels. Keep the calibrated pose
        // on untouched joints so replay matches the live performance.
        for (const bone of BONES) {
          const value = povJoints[bone.id], fallback = object.pose?.[bone.id] ?? bone.rest;
          if (bone.id !== 'head' && value && value.some((v, axis) => Math.abs(v - fallback[axis]) > 1e-7)) asset.tracks.push({ objectId: object.id, target: bone.id, channel: 'rotation', keys: [0, asset.duration].map(time => ({ id: uid(), time, value: [...value], ease: 'linear' })) });
        }
        if (povModelScale.some((value, axis) => Math.abs(value - object.scale[axis]) > 1e-7)) asset.tracks.push({ objectId: object.id, target: 'model', channel: 'scale', keys: [0, asset.duration].map(time => ({ id: uid(), time, value: [...povModelScale], ease: 'linear' })) });
      }
      studio.recordPhoneTake(asset, finished.start, finished.project, finished.objectId); studio.persistNow();
    }
    catch (error) { message = (error as Error).message; }
  }
  mapPose = undefined; mapPov = undefined; livePov = undefined; anchor = undefined; live = undefined;
  studio.patch({ phoneControl: false, playing: false });
  update({ aligned: false, recording: false, paused: false, message }); sendState();
}
function loseTracking(message: string) {
  latest = undefined;
  stopTake(message);
  update({ tracking: 'waiting' });
}
function rebase(translationScale: number) {
  if (!latest || !live) return;
  if (livePov && anchor) {
    anchor = { ...anchor, position: livePov.position, headRotation: livePov.headRotation, movementYaw: livePov.movementYaw };
    mapPov = alignPhonePov(latest, anchor, translationScale);
  } else mapPose = alignPhone(latest, { position: live.position, rotation: fromQuaternion(new Quaternion(...live.quaternion)) }, translationScale);
}
function receive(event: PhoneEvent) {
  if (event.type === 'ended') { phoneCamera.disconnect(); return; }
  if (event.type === 'connection') {
    if (event.connected && !state.connected && state.pairing) preview?.connect(state.pairing.id);
    update({ connected: event.connected });
    if (event.connected) sendState();
    if (!event.connected) { preview?.disconnect(); loseTracking('Phone disconnected. Any captured motion was saved; reconnect and set the starting pose again.'); }
    return;
  }
  if (event.type === 'preview-ready') { preview?.receiverReady(); return; }
  if (event.type === 'signal') { preview?.signal(event); return; }
  if (event.type === 'pulse') { preview?.pulse(event.streamId, event.id); return; }
  if (event.type === 'diagnostics') { preview?.diagnostics(event); return; }
  if (event.type === 'settings') { phoneCamera.setTranslationScale(event.translationScale); return; }
  if (event.type === 'control') {
    if (event.action === 'align') void phoneCamera.align();
    if (event.action === 'record') phoneCamera.record();
    if (event.action === 'stop') stopTake();
    if (event.action === 'pause') phoneCamera.pause();
    if (event.action === 'resume') phoneCamera.resume();
    return;
  }
  const parsed = phonePoseSchema.safeParse(event); if (!parsed.success) return;
  const pose = parsed.data;
  if (latest && (pose.seq <= latest.seq || pose.time <= latest.time)) return;
  if (latest && pose.time - latest.time > .35 && state.aligned) loseTracking('Tracking paused. The captured portion was saved. Set the starting pose again.');
  latest = pose; receivedAt = performance.now();
  preview?.poseReceived();
  if (state.tracking !== pose.tracking) update({ tracking: pose.tracking });
  if (pose.tracking !== 'normal') {
    if (state.aligned) stopTake('Tracking is limited. The captured portion was saved. Move slowly, then set the starting pose again.');
    return;
  }
  if ((!mapPose && !mapPov) || state.paused) return;
  if (mapPov) {
    livePov = mapPov(pose) ?? undefined;
    live = livePov?.view;
  } else live = mapPose!(pose);
  if (!live) return;
  if (!take) return;
  const recorded = { ...live, time: live.time - take.pausedSeconds };
  const elapsed = recorded.time - take.samples[0].time;
  take.samples.push(recorded);
  if (livePov) take.povSamples.push({ ...livePov, time: recorded.time });
  studio.patch({ time: take.start + Math.min(elapsed, take.limit) });
  if (Math.floor(elapsed * 10) !== Math.floor(state.elapsed * 10)) update({ elapsed: Math.min(elapsed, take.limit) });
  if (elapsed >= take.limit) {
    // Keep the last observed span for interpolation, but end at the available scene time.
    const a = take.samples.at(-2)!, b = take.samples.at(-1)!;
    const end = take.samples[0].time + take.limit;
    if (b.time > end) {
      take.samples[take.samples.length - 1] = interpolateMotionSample(a, b, end);
      if (take.povSamples.length) {
        const previous = take.povSamples.at(-2)!, next = take.povSamples.at(-1)!;
        const root = interpolateMotionSample(previous, next, end);
        const head = interpolateMotionSample({ ...previous, quaternion: previous.headQuaternion }, { ...next, quaternion: next.headQuaternion }, end);
        take.povSamples[take.povSamples.length - 1] = { ...next, ...root, headQuaternion: head.quaternion, headRotation: fromQuaternion(new Quaternion(...head.quaternion)), view: take.samples.at(-1)! };
      }
    }
    stopTake();
  }
}
export const phoneCamera = {
  get: () => state,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  pose: () => live,
  pov: () => livePov && state.targetId ? { ...livePov, objectId: state.targetId, joints: povJoints, scale: povScale } : undefined,
  setMode(mode: State['mode'], targetId: string | null = null) {
    if (state.aligned || take || !['camera', 'pov'].includes(mode)) return false;
    if (mode === 'pov' && targetId && !studio.get().project.objects.some(object => object.id === targetId && object.kind === 'humanoid' && !object.hidden)) return false;
    update({ mode, targetId: mode === 'pov' ? targetId : null, translationScale: mode !== state.mode ? mode === 'pov' ? 1 : 5 : state.translationScale, message: mode === 'pov' ? 'Pair your phone, then calibrate it as the character’s eyes.' : '' });
    sendState(); return true;
  },
  configureRecording(options: CameraRecording) {
    const parsed = cameraRecordingSchema.safeParse(options);
    if (!parsed.success || take) return false;
    update({ recordingOptions: parsed.data });
    return true;
  },
  positionDiagnostics: () => {
    const fresh = latest && performance.now() - receivedAt <= 500;
    return { received: fresh ? [...latest!.position] : null, mapped: fresh && live ? [...(livePov?.position ?? live.position)] : null };
  },
  setTranslationScale(value: number) {
    if (!translationScaleSchema.safeParse(value).success || take) { sendState(); return; }
    if (live && latest && !state.paused && latest.tracking === 'normal' && performance.now() - receivedAt <= 500) {
      rebase(value);
    }
    update({ translationScale: value }); sendState();
  },
  pause() {
    if (!state.aligned || state.paused || !live || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
    if (take) take.pauseAt = latest.time;
    update({ paused: true, message: 'Paused. Reposition the phone, then resume from this view.' }); sendState();
  },
  resume() {
    if (!state.paused || !live || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500 || document.hidden) return;
    // Rebase both axes at the held camera pose: moving the phone while paused
    // does not jump the shot, and paused time is omitted from a recorded take.
    rebase(state.translationScale);
    if (take?.pauseAt !== undefined) { take.pausedSeconds += latest.time - take.pauseAt; take.pauseAt = undefined; }
    if (mapPov) { livePov = mapPov(latest) ?? undefined; live = livePov?.view; }
    else live = mapPose!(latest);
    update({ paused: false, message: state.mode === 'pov' ? 'Move and look through the character’s eyes.' : take ? 'Recording your camera movement…' : 'Move the phone to frame your shot.' }); sendState();
  },
  async pair() {
    phoneCamera.disconnect(); const current = ++revision;
    update({ message: 'Opening phone connection…' });
    try {
      const response = await fetch('/api/phone/session', { method: 'POST', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('The phone bridge is unavailable. See the phone setup guide.');
      const pairing: PhonePairing = await response.json();
      if (current !== revision) { void fetch(`/api/phone/${pairing.id}`, { method: 'DELETE' }); return; }
      update({ pairing, message: 'Enter this computer address and pairing code in the iPhone companion.' });
      events = new EventSource(`/api/phone/${pairing.id}/events`);
      events.onmessage = event => { if (current === revision) { try { receive(JSON.parse(event.data)); } catch { loseTracking('Invalid tracking data. Pair again.'); } } };
      events.onerror = () => { if (current === revision) { phoneCamera.disconnect(); update({ message: 'Connection ended. Pair the phone again.' }); } };
      watch = setInterval(() => {
        if (latest && performance.now() - receivedAt > 500) loseTracking('No fresh tracking data. Any captured motion was saved. Set the starting pose after tracking returns.');
      }, 100);
    } catch (error) { if (current === revision) update({ message: (error as Error).message }); }
  },
  async align() {
    if (document.hidden || studio.get().exporting || studio.get().preview || take || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
    const current = revision;
    const mode = state.mode, targetId = state.targetId;
    let preparedAnchor: PovAnchor | undefined;
    if (mode === 'pov') {
      if (!targetId || !povAnchor) { update({ message: 'Select a loaded humanoid for POV.' }); return; }
      try { preparedAnchor = await povAnchor(targetId); }
      catch (error) { if (current === revision && mode === state.mode && targetId === state.targetId) update({ message: (error as Error).message }); return; }
    } else await changeCameraView('shot');
    if (document.hidden || current !== revision || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
    const s = studio.get(); if (s.exporting || s.preview || mode !== state.mode || targetId !== state.targetId || take) return;
    if (mode === 'pov') {
      if (!preparedAnchor || !s.project.objects.some(object => object.id === targetId && object.kind === 'humanoid' && !object.hidden)) return;
      anchor = preparedAnchor;
      povJoints = Object.fromEntries(BONES.map(bone => [bone.id, sample(s.project, bone.id, 'rotation', s.time, targetId!)]));
      povScale = anchor.scale ?? [1, 1, 1];
      povModelScale = sample(s.project, 'model', 'scale', s.time, targetId!);
      mapPose = undefined;
      mapPov = alignPhonePov(latest, anchor, state.translationScale);
      livePov = mapPov(latest) ?? undefined; live = livePov?.view;
      if (!live) return;
    } else {
      if (!s.project.camera) return;
      mapPov = undefined; livePov = undefined;
      mapPose = alignPhone(latest, { position: sample(s.project, 'model', 'position', s.time, CAMERA_ID), rotation: sample(s.project, 'model', 'rotation', s.time, CAMERA_ID) }, state.translationScale);
      live = mapPose(latest);
    }
    studio.patch({ phoneControl: true, editingClip: null, playing: false, selectionActive: false, ...(mode === 'pov' ? { objectId: targetId! } : {}) });
    update({ aligned: true, paused: false, elapsed: 0, message: mode === 'pov' ? 'The phone is your eyes. Walk forward, backward or sideways, then record a performance.' : 'Move the phone to frame your shot. Record when ready.' }); sendState();
  },
  record() {
    if (document.hidden || !state.aligned || state.paused || !live || take || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
    const s = studio.get(), start = Math.round(s.time * 30) / 30;
    const objectId = state.mode === 'pov' ? state.targetId! : CAMERA_ID;
    const clips = s.project.clips?.filter(clip => clip.objectId === objectId) ?? [];
    if (clips.some(clip => start >= clip.start && start < clip.start + clip.duration)) { update({ message: `Move the playhead to an empty part of the ${state.mode === 'pov' ? 'character' : 'camera'} track before recording.` }); return; }
    const end = Math.min(s.project.duration, ...clips.filter(clip => clip.start > start).map(clip => clip.start));
    if (end - start < 1 / 30) { update({ message: 'Move the playhead earlier to leave room for a take.' }); return; }
    take = { project: s.project, objectId, start, limit: end - start, samples: [live], povSamples: livePov ? [livePov] : [], pausedSeconds: 0, options: { ...state.recordingOptions } };
    update({ recording: true, elapsed: 0, message: state.mode === 'pov' ? 'Recording your character performance…' : 'Recording your camera movement…' }); sendState();
  },
  stop: () => stopTake(take ? undefined : 'Phone control released. Saved motion is unchanged.'),
  disconnect() {
    preview?.disconnect();
    revision++; events?.close(); events = undefined; clearInterval(watch); watch = undefined;
    const id = state.pairing?.id;
    stopTake(take ? undefined : 'Phone disconnected.'); latest = undefined;
    update({ pairing: null, connected: false, tracking: 'waiting' });
    if (id) void fetch(`/api/phone/${id}`, { method: 'DELETE', keepalive: true }).catch(() => {});
  },
  preview(canvas: HTMLCanvasElement, frame: { x: number; y: number; width: number; height: number }, cssWidth: number) {
    if (state.connected) preview?.frame(canvas, frame, cssWidth, !!live && !state.paused);
  },
  configurePreview: (mode: PreviewState['mode'], fps: 30 | 60 = 60) => preview?.configure(mode, fps),
};
const hide = () => { if (document.hidden) stopTake('Phone control paused because the editor was hidden. Set the starting pose again.'); };
if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', hide); window.addEventListener('pagehide', phoneCamera.disconnect);
  import.meta.hot?.dispose(() => { phoneCamera.disconnect(); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', phoneCamera.disconnect); });
}
export function usePhoneCamera() { return useSyncExternalStore(phoneCamera.subscribe, phoneCamera.get); }
