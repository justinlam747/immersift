import { useSyncExternalStore } from 'react';
import { Quaternion, Vector3 } from 'three';
import { sampleHumanoidPose, CAMERA_ID, HUMANOID_DIMENSIONS, fromQuaternion, getSceneCamera, isSceneCamera, relativePosition, sample, sceneCameras, toQuaternion, uid, type AnimationClip, type Project, type Vec3 } from '../core/project';
import { MAX_PAIRED_PHONES, phonePoseSchema, phoneSettingsMessageSchema, translationScaleSchema, handMountSchema, handCameraOffsetSchema, handCameraYawSchema, type HandMount, type PhoneEvent, type PhonePairing, type PhonePose, type PhoneTake } from '../core/phoneProtocol';
import { phonePreviewSettingsSchema } from '../core/phoneSettings';
import { cameraLensSchema, defaultCameraLens, sameCameraLens, type CameraLens } from '../core/cameraOptics';
import { alignPhone, cameraTake, cameraRecordingSchema, defaultCameraRecording, interpolateMotionSample, type CameraRecording, type MotionSample } from '../core/phoneMotion';
import { alignPhonePov, interpolatePovSample, povTake, type PovAnchor, type PovSample } from '../core/phonePov';
import { createPovWalk, defaultLocomotionSettings, locomotionModes, locomotionSettingsSchema, type LocomotionSettings, type LocomotionOverride, type LocomotionMode } from '../core/phoneWalk';
import { createHandPredictor, handInputs, trackedHands, type HandInput, type HandSide, type TrackedHand, type HandSnapshot, type PhoneHands } from '../core/phoneHands';
import { HAND_RECEIPT_TIMEOUT, MAX_HAND_CAPTURE_AGE } from '../core/handTrackingPolicy';
import { createMediaPipeHands } from '../core/mediaPipeHands';
import { handFilterModes, type HandFilterMode } from '../core/handSmoothing';
import { createHandGrab, grabObjectAt, grabbedObjectTake, type HandObjectPose, type HandGrabDiagnostics } from '../core/handGrab';
import { EXPERIMENTAL_OBJECT_INTERACTIONS } from '../core/releaseFeatures';
import { createHandCalibration, type HandCalibrationState } from '../core/handCalibration';
import { createHandWorldMapper } from '../core/handWorld';
import { studio } from '../core/store';
import { changeCameraView } from './cameraNavigation';
import { PhonePreview, initialPreviewState, type PreviewState } from './phonePreview';
import { PhoneSensors } from './phoneSensors';
import type { PhoneSensorSnapshot } from '../core/phoneSensors';
import { phonePovOptics, type PhonePovOptics } from './phonePovProjection';
import { cameraPoseAt } from '../core/cameraPose';

export interface PhoneCameraState {
  mode: 'camera' | 'pov' | 'secondary'; targetId: string | null;
  pairing: PhonePairing | null; connected: boolean; tracking: 'waiting' | PhonePose['tracking'];
  aligned: boolean; recording: boolean; elapsed: number; message: string;
  paused: boolean; translationScale: number; horizontalAssist: boolean;
  preview: PreviewState;
  handTracking: boolean; trackedHand: TrackedHand; handInput: HandInput; handFilter: HandFilterMode; handReachScale: number;
  bodyTracking: boolean;
  grabTargetId: string | null; heldObjectId: string | null;
  handMount: HandMount; handCameraOffset: Vec3; handCameraYaw: number;
  handCalibration: HandCalibrationState;
  recordingOptions: CameraRecording;
  lens: CameraLens; lensAvailable: boolean; cameraName: string;
  lastTake: PhoneTake | null; reviewPlaying: boolean; reviewTime: number;
  locomotion: LocomotionSettings;
  locomotionTest: { enabled: boolean; speed: number; direction: 1 | -1; mode: LocomotionOverride };
}
export interface PhoneCameraController {
  id: string;
  get(): PhoneCameraState;
  subscribe(listener: () => void): () => void;
  pose(): MotionSample | undefined;
  pov(): (PovSample & { objectId: string; joints: Record<string, Vec3>; scale: Vec3 }) | undefined;
  setMode(mode: PhoneCameraState['mode'], targetId?: string | null): boolean;
  configureRecording(options: CameraRecording): boolean;
  positionDiagnostics(): { received: number[] | null; mapped: number[] | null };
  setTranslationScale(value: number): void;
  setHorizontalAssist(value: boolean): boolean;
  setLocomotion(value: LocomotionSettings): boolean;
  setLocomotionTest(value: Partial<PhoneCameraState['locomotionTest']>): void;
  testPose(deltaSeconds: number): { objectId: string; joints: Record<string, Vec3>; hipsOffset: Vec3 } | undefined;
  locomotionStatus(): { mode: LocomotionMode; speed: number } | undefined;
  setHandTracking(enabled: boolean): void;
  setBodyTracking(enabled: boolean): boolean;
  setGrabTarget(objectId: string | null): boolean;
  objectPoses(): HandObjectPose[];
  grabDiagnostics(): HandGrabDiagnostics;
  setTrackedHand(side: TrackedHand): boolean;
  setHandInput(input: HandInput): boolean;
  setHandFilter(filter: HandFilterMode): boolean;
  setHandReachScale(value: number): boolean;
  setHandMount(mount: HandMount): boolean;
  setHandCameraOffset(offset: Vec3): boolean;
  setHandCameraYaw(yaw: number): boolean;
  startHandCalibration(side: HandSide, restDistance: number, reachDistance: number): boolean;
  saveHandCalibration(): boolean;
  cancelHandCalibration(): void;
  handDebug(): { hands: HandSnapshot[]; observation?: PhoneHands; status: string; paused: boolean; sensors: PhoneSensorSnapshot; sensorEpoch: number };
  povOptics(): PhonePovOptics | undefined;
  setLens(value: CameraLens): boolean;
  reviewing(): { targetId: string; mode: 'camera' | 'pov'; eyeOffset?: Vec3 } | undefined;
  review(action: 'review-play' | 'review-pause' | 'review-seek' | 'review-keep' | 'review-retake', takeId: string, time?: number): boolean;
  pause(): void;
  resume(): void;
  pair(): Promise<void>;
  align(): Promise<void>;
  record(): void;
  stop(): void;
  disconnect(): void;
  dispose(): void;
  previewDue(): boolean;
  preview(canvas: HTMLCanvasElement, frame: { x: number; y: number; width: number; height: number }, cssWidth: number): void;
  configurePreview(mode: PreviewState['mode'], fps?: 30 | 60, quality?: PreviewState['quality']): Promise<void> | undefined;
}
const controllers = new Set<PhoneCameraController>();
const editorHidden = () => typeof document !== 'undefined' && document.hidden;
function parentOrientation(joints: Record<string, Vec3>) {
  const parent = new Quaternion();
  for (const id of ['hips', 'spine', 'chest', 'neck']) parent.multiply(toQuaternion(joints[id]));
  return parent;
}
let povAnchor: ((objectId: string) => Promise<PovAnchor>) | undefined;
export function registerPhonePovAnchor(handler: NonNullable<typeof povAnchor>) {
  povAnchor = handler;
  return () => { if (povAnchor === handler) povAnchor = undefined; };
}
let handPose: ((objectId: string, pose: PovSample & { scale: Vec3 }, targets: HandSnapshot[]) => Record<string, Vec3>) | undefined;
export function registerPhoneHandPose(handler: NonNullable<typeof handPose>) {
  handPose = handler; return () => { if (handPose === handler) handPose = undefined; };
}
let handFrame: ((objectId: string, side: HandSide, time: number) => MotionSample | undefined) | undefined;
export function registerPhoneHandFrame(handler: NonNullable<typeof handFrame>) {
  handFrame = handler; return () => { if (handFrame === handler) handFrame = undefined; };
}
export function readPhoneHandFrame(objectId: string, side: HandSide, time: number): MotionSample | undefined {
  return handFrame?.(objectId, side, time);
}
export function createPhoneCamera(id: string = uid(), initialHandInput: HandInput = 'mediapipe', compatibility: { legacyHands?: boolean } = {}): PhoneCameraController {
  const calibration = createHandCalibration();
  let state: PhoneCameraState = { mode: 'camera', targetId: CAMERA_ID, pairing: null, connected: false, tracking: 'waiting', aligned: false, recording: false, paused: false, translationScale: 5, horizontalAssist: true, elapsed: 0, message: '', preview: initialPreviewState, recordingOptions: defaultCameraRecording,
    lens: { ...defaultCameraLens }, lensAvailable: false, cameraName: 'Camera', lastTake: null, reviewPlaying: false, reviewTime: 0, bodyTracking: false,
    handTracking: false, handInput: initialHandInput, handFilter: 'kalman', handReachScale: 1, trackedHand: initialHandInput === 'mediapipe' ? 'Left' : 'Both', grabTargetId: null, heldObjectId: null, handMount: 'head', handCameraOffset: [0, 0, 0], handCameraYaw: 0, handCalibration: calibration.get(), locomotion: structuredClone(defaultLocomotionSettings), locomotionTest: { enabled: false, speed: 1.1, direction: 1, mode: 'auto' } };
  const defaults = structuredClone(state);
  const listeners = new Set<() => void>();
  let events: EventSource | undefined, watch: ReturnType<typeof setInterval> | undefined;
  let sensorWatch: ReturnType<typeof setInterval> | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let latest: PhonePose | undefined, receivedAt = 0, revision = 0, alignmentRevision = 0;
  let mapPose: ReturnType<typeof alignPhone> | undefined, live: MotionSample | undefined;
  let mapPov: ReturnType<typeof alignPhonePov> | undefined, livePov: PovSample | undefined, anchor: PovAnchor | undefined;
  let povJoints: Record<string, Vec3> = {}, povScale: Vec3 = [1, 1, 1];
  const hands = createHandPredictor(calibration.range);
  const mediaPipeHands = createMediaPipeHands();
  const grab = createHandGrab();
  let tripodOrigin: PhonePose | undefined;
  let handWorld: ReturnType<typeof createHandWorldMapper> | undefined;
  let cachedPovOptics: PhonePovOptics | undefined;
  let handPacket: PhoneHands | undefined, handStatus = 'Waiting for hand detector', handReceivedAt = -Infinity;
  function mediaPipeStatus() { return `MediaPipe + ${state.handFilter === 'one-euro' ? 'One Euro' : 'Kalman'} · one arm · SLAM world position · ${state.handReachScale.toFixed(2)}× reach`; }
  const sensors = new PhoneSensors(snapshot => {
    if (state.handInput === 'mediapipe' || !snapshot.frame || state.mode !== 'pov' || !state.handTracking || !state.aligned || state.paused || !latest || latest.tracking !== 'normal') return false;
    const age = Math.max(0, latest.time - snapshot.frame.time + (performance.now() - receivedAt) / 1000);
    if (age > .25 || snapshot.frame.time - latest.time > .1) return false;
    const now = performance.now() / 1000;
    const analysisFrame = snapshot.analysisFrame ?? snapshot.frame;
    const sameCapture = analysisFrame.seq === snapshot.frame.seq && analysisFrame.time === snapshot.frame.time;
    const rawAccepted = hands.enrich(snapshot.frame, sameCapture ? snapshot.analysis : undefined, now);
    const analysisAccepted = snapshot.analysis && !sameCapture ? hands.enrich(analysisFrame, snapshot.analysis, now) : false;
    return snapshot.analysis && !sameCapture ? analysisAccepted : rawAccepted;
  });
  const clearHands = (resetWorld = false, keepObjects = false) => { hands.reset(); mediaPipeHands.reset(); if (keepObjects) grab.release(); else grab.reset(); if (state.heldObjectId) update({ heldObjectId: null }); sensors.reset(); if (resetWorld) handWorld = undefined; handPacket = undefined; handReceivedAt = -Infinity; handStatus = 'Waiting for hand detector'; calibration.cancel(); if (state.handCalibration !== calibration.get()) update({ handCalibration: calibration.get() }); };
  let povModelScale: Vec3 = [1, 1, 1];
  let walk: ReturnType<typeof createPovWalk> | undefined;
  let testWalk: ReturnType<typeof createPovWalk> | undefined, testProject: string | undefined;
  let povHipsOffset: Vec3 = [0, 0, 0], testHipsOffset: Vec3 = [0, 0, 0];
  let take: { project: Project; objectId: string; start: number; limit: number; samples: MotionSample[]; povSamples: PovSample[]; objectSamples: Map<string, MotionSample[]>; pausedSeconds: number; pauseAt?: number; options: CameraRecording; lens: CameraLens; translationScale: number; eyeOffset?: Vec3 } | undefined;
  let review: { clip: AnimationClip; relatedClips: AnimationClip[]; projectId: string; previousLoop: boolean; observed?: AnimationClip; eyeOffset?: Vec3 } | undefined;
  let targetsProjectId = studio.get().project.id;
  const rememberedTargets: Partial<Record<'camera' | 'pov', { mode: PhoneCameraState['mode']; targetId: string }>> = {};
  const preview = typeof document === 'undefined' ? undefined : new PhonePreview(value => {
    const changed = value.mode !== state.preview.mode || value.quality !== state.preview.quality || value.fps !== state.preview.fps;
    update({ preview: value }); if (changed) sendState();
  });
  let stateSending = false, stateDirty = false, lastProgressSent = 0, settingsDepth = 0;
  const modeAcknowledgments: string[] = [];
  let stateRequest: AbortController | undefined;
  let deletion: Promise<unknown> = Promise.resolve();
  function update(patch: Partial<PhoneCameraState>) { state = { ...state, ...patch }; listeners.forEach(listener => listener()); }
  function serializeState(modeRequestId?: string) {
    return JSON.stringify({ aligned: state.aligned, recording: state.recording, paused: state.paused, translationScale: state.translationScale, mode: state.mode,
      ...(modeRequestId ? { modeRequestId } : {}),
      handTracking: state.handTracking, handInput: state.handInput, handFilter: state.handFilter, handReachScale: state.handReachScale, trackedHand: state.trackedHand, horizontalAssist: state.horizontalAssist, recordingOptions: state.recordingOptions,
      handMount: state.handMount, handCameraOffset: state.handCameraOffset, handCameraYaw: state.handCameraYaw, bodyTracking: state.bodyTracking,
      preview: { mode: state.preview.mode, quality: state.preview.quality, fps: state.preview.fps }, locomotion: state.locomotion,
      lens: state.lens, lensAvailable: state.lensAvailable, elapsed: state.elapsed, cameraName: state.cameraName,
      lastTake: state.lastTake, reviewPlaying: state.reviewPlaying, reviewTime: state.reviewTime, message: state.message.slice(0, 500) });
  }
  function sendState(modeRequestId?: string) {
    // Remote settings acknowledge the complete packet after its setters finish.
    if (settingsDepth) return;
    const id = state.pairing?.id;
    if (!id) { stateDirty = false; modeAcknowledgments.length = 0; return; }
    if (modeRequestId) {
      modeAcknowledgments.push(serializeState(modeRequestId));
      // Native sends one mode request at a time; bound retention if a different caller floods a stalled connection.
      if (modeAcknowledgments.length > 16) modeAcknowledgments.shift();
      stateDirty = false;
    } else stateDirty = true;
    flushState();
  }
  function flushState() {
    if (stateSending) return;
    const id = state.pairing?.id;
    if (!id || !modeAcknowledgments.length && !stateDirty) return;
    const acknowledgment = modeAcknowledgments.shift();
    const body = acknowledgment ?? serializeState();
    if (!acknowledgment) stateDirty = false;
    stateSending = true;
    const request = new AbortController(); stateRequest = request;
    void fetch(`/api/phone/${id}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.any([request.signal, AbortSignal.timeout(2000)]) })
      .catch(() => {}).finally(() => {
        if (stateRequest !== request) return;
        stateRequest = undefined; stateSending = false;
        flushState();
      });
  }
  function progressState() {
    const now = performance.now();
    if (now - lastProgressSent >= 250) { lastProgressSent = now; sendState(); }
  }
  function currentReview() {
    if (!review || studio.get().project.id !== review.projectId) return undefined;
    const clip = studio.get().project.clips?.find(value => value.id === review!.clip.id);
    if (!clip) return undefined;
    if (clip !== review.observed) {
      if (JSON.stringify(clip) !== JSON.stringify(review.clip)) return undefined;
      review.observed = clip;
    }
    return review;
  }
  function closeReview() {
    if (!review && !state.lastTake) return;
    const previous = review; review = undefined;
    if (previous && studio.get().project.id === previous.projectId && (studio.get().editingClip === previous.clip.id || !studio.get().editingClip)) studio.patch({ playing: false, editingClip: null, loop: previous.previousLoop });
    update({ lastTake: null, reviewPlaying: false, reviewTime: 0 });
  }
  function otherTargetOwner(targetId: string) {
    return [...controllers].find(phone => phone !== controller &&
      ((phone.get().aligned || phone.get().locomotionTest.enabled) && phone.get().targetId === targetId || phone.reviewing()?.targetId === targetId));
  }
  function targetUnavailable(targetId: string) {
    if (!otherTargetOwner(targetId)) return false;
    update({ message: 'Another phone already controls this target or is reviewing its take. Keep or retake that take, or choose a different target.' });
    sendState(); return true;
  }
  function rememberTarget() {
    const project = studio.get().project;
    if (targetsProjectId !== project.id) {
      targetsProjectId = project.id; delete rememberedTargets.camera; delete rememberedTargets.pov;
    }
    if (state.targetId && (state.mode === 'pov'
      ? project.objects.some(object => object.id === state.targetId && object.kind === 'humanoid' && !object.hidden)
      : isSceneCamera(project, state.targetId))) {
      rememberedTargets[state.mode === 'pov' ? 'pov' : 'camera'] = { mode: state.mode, targetId: state.targetId };
    }
  }
  function requestMode(mode: 'camera' | 'pov') {
    const s = studio.get();
    const reject = (message: string) => { update({ message }); return false; };
    if ([...controllers].some(phone => phone.get().recording)) return reject('Stop recording before switching Camera or POV mode.');
    if (review || state.lastTake) return reject('Keep or retake the saved take before switching Camera or POV mode.');
    if (s.exporting || s.preview) return reject('Finish the render or preview before switching Camera or POV mode.');
    rememberTarget();
    const targets = mode === 'pov'
      ? s.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).map(object => object.id)
      : sceneCameras(s.project).map(camera => camera.id);
    const available = (targetId: string | null | undefined): targetId is string => !!targetId && targets.includes(targetId) && !otherTargetOwner(targetId);
    if ((state.mode === 'pov' ? 'pov' : 'camera') === mode && available(state.targetId)) return true;
    const remembered = rememberedTargets[mode];
    const targetId = [remembered?.targetId, s.objectId, ...targets].find(available);
    if (!targetId) return reject(targets.length
      ? `Every ${mode === 'pov' ? 'character' : 'camera'} is controlled by another phone or reserved for take review. Release a target in the editor before switching modes.`
      : mode === 'pov' ? 'Add a visible humanoid in the editor before switching to POV.' : 'Add a scene camera in the editor before switching to Camera.');
    const nextMode = mode === 'camera' && remembered?.targetId === targetId ? remembered.mode : mode;
    controller.setLocomotionTest({ enabled: false });
    if (state.aligned) stopTake('Phone control released for mode change.');
    if (!controller.setMode(nextMode, targetId)) return reject('Mode could not be changed. Stop phone control in the editor and try again.');
    update({ message: `${mode === 'pov' ? 'POV' : 'Camera'} mode selected. Set starting pose to begin.` });
    return true;
  }
  function stopTake(message = 'Take saved. Open Animate to replay and adjust it.') {
    alignmentRevision++; clearHands(true);
    mediaPipeHands.clearReference();
    const finished = take; take = undefined;
    const ownsPlayback = !!finished || !!review && studio.get().editingClip === review.clip.id;
    if (finished) {
      try {
        const object = finished.project.objects.find(object => object.id === finished.objectId);
        const asset = isSceneCamera(finished.project, finished.objectId) ? cameraTake(finished.samples, finished.options)
          : povTake(finished.povSamples.map(sample => ({ ...sample, position: relativePosition(finished.project, finished.objectId, sample.position) })), finished.options);
        if (asset.kind !== 'camera' && object) {
          if (povModelScale.some((value, axis) => Math.abs(value - object.scale[axis]) > 1e-7)) asset.tracks.push({ objectId: object.id, target: 'model', channel: 'scale', keys: [0, asset.duration].map(time => ({ id: uid(), time, value: [...povModelScale], ease: 'linear' })) });
        }
        if (asset.kind === 'camera') asset.lens = { ...finished.lens };
        const clipId = studio.recordPhoneTake(asset, finished.start, finished.project, finished.objectId, {
          samples: asset.kind === 'camera' ? finished.samples : finished.povSamples.map(sample => ({ ...sample.view, time: sample.time })),
          movementScale: finished.translationScale, lens: { ...finished.lens }, settings: { ...finished.options }, trackingQuality: 'normal',
          replaceTimeline: !compatibility.legacyHands && !state.handTracking,
          objectTakes: [...finished.objectSamples].map(([objectId, samples]) => grabbedObjectTake(objectId,
            samples.map(pose => ({ ...pose, position: relativePosition(finished.project, objectId, pose.position) })), finished.options)),
        });
        if (!studio.persistNow()) message = 'Take added to the scene. Browser storage is unavailable; use Save scene on the computer.';
        const clip = studio.get().project.clips!.find(value => value.id === clipId)!;
        const relatedClips = studio.get().project.clips!.filter(value => finished.objectSamples.has(value.objectId)
          && Math.abs(value.start - clip.start) < 1e-8 && Math.abs(value.duration - clip.duration) < 1e-8 && !finished.project.clips?.some(before => before.id === value.id));
        review = { clip: structuredClone(clip), relatedClips: structuredClone(relatedClips), projectId: finished.project.id, previousLoop: studio.get().loop, eyeOffset: finished.eyeOffset };
        update({ lastTake: { id: clipId, duration: asset.duration, lens: { ...finished.lens }, mode: asset.kind === 'camera' ? 'camera' : 'pov', name: asset.name, translationScale: finished.translationScale }, reviewPlaying: false, reviewTime: 0 });
      }
      catch (error) { message = (error as Error).message; }
    }
    mapPose = undefined; mapPov = undefined; livePov = undefined; anchor = undefined; live = undefined; walk = undefined; tripodOrigin = undefined;
    update({ aligned: false, recording: false, paused: false, message });
    studio.patch({ phoneControl: [...controllers].some(phone => phone.get().aligned), ...(ownsPlayback ? { playing: false } : {}) });
    if (review && finished) studio.patch({ objectId: review.clip.objectId, editingClip: review.clip.id, selectedClip: review.clip.id, time: review.clip.start, loop: false, ...(state.lastTake?.mode === 'camera' ? { camera: 'shot' as const } : {}) });
    sendState();
  }
  function loseTracking(message: string) {
    latest = undefined;
    stopTake(message);
    update({ tracking: 'waiting' });
  }
  function rebase(translationScale: number) {
    if (!latest || !live) return;
    if (livePov && anchor) {
      const parent = parentOrientation(livePov.joints ?? povJoints);
      anchor = { ...anchor, position: livePov.position, rotation: fromQuaternion(new Quaternion(...livePov.quaternion)), headRotation: livePov.headRotation,
        parentRotation: fromQuaternion(parent),
        bodyHeadingOffset: livePov.bodyHeadingOffset, viewHeading: livePov.viewHeading, phoneAngles: livePov.phoneAngles };
      mapPov = alignPhonePov(bodyPose(latest), anchor, translationScale, state.horizontalAssist);
      walk?.rebase({ ...livePov, time: latest.time });
    } else mapPose = alignPhone(latest, { position: live.position, rotation: fromQuaternion(new Quaternion(...live.quaternion)) }, translationScale, state.horizontalAssist);
  }
  function bodyPose(pose: PhonePose): PhonePose {
    return state.handMount === 'tripod' && tripodOrigin ? { ...pose, position: tripodOrigin.position, quaternion: tripodOrigin.quaternion } : pose;
  }
  function sampleMediaPipeHands() {
    return mediaPipeHands.sample(performance.now() / 1000, livePov?.view, latest && livePov
      ? { cameraPosition: latest.position, bodyPosition: livePov.position } : undefined);
  }
  function changeHandReference(patch: Partial<Pick<PhoneCameraState, 'handMount' | 'handCameraOffset' | 'handCameraYaw'>>) {
    if (!compatibility.legacyHands) { sendState(); return false; }
    if (take) { sendState(); return false; }
    if (Object.entries(patch).every(([key, value]) => JSON.stringify(value) === JSON.stringify(state[key as keyof PhoneCameraState]))) { sendState(); return true; }
    cachedPovOptics = undefined;
    if (state.aligned) stopTake('Hand camera reference changed. Set the starting pose again.');
    else { alignmentRevision++; clearHands(true); }
    update({ ...patch, message: 'Hand camera reference changed. Set the starting pose again.' }); sendState(); return true;
  }
  function applyPovPose(pose: PhonePose) {
    const mapped = mapPov?.(bodyPose(pose));
    livePov = mapped ? { ...mapped, joints: walk?.update(mapped, mapped.travelDirection) ?? povJoints, hipsOffset: walk?.hipsOffset() } : undefined;
    if (livePov?.joints) {
      if (state.handTracking && state.handInput === 'mediapipe') {
        const other = state.trackedHand === 'Right' ? 'L' : 'R';
        for (const [joint, value] of Object.entries(povJoints)) if (joint.endsWith(`.${other}`)
          && /^(arm|forearm|hand|finger)\./.test(joint)) livePov.joints[joint] = [...value];
      }
      const relativeOffset = livePov.hipsOffset ?? [0, 0, 0];
      livePov.hipsOffset = relativeOffset.map((value, axis) => value + povHipsOffset[axis]) as Vec3;
      const offset = new Vector3(...relativeOffset).multiply(new Vector3(...povScale)).applyQuaternion(new Quaternion(...livePov.quaternion));
      livePov.view = { ...livePov.view, position: new Vector3(...livePov.view.position).add(offset).toArray() };
      // Keep the starting camera frame even when hands are enabled or selected later.
      if (compatibility.legacyHands && state.handInput === 'fused' && latest && !handWorld) {
        handWorld = createHandWorldMapper({ cameraPosition: latest.position, cameraQuaternion: latest.rawQuaternion ?? latest.quaternion },
          livePov.view, Math.max(.05, (povScale[0] + povScale[1] + povScale[2]) / 3),
          { mount: state.handMount, cameraOffset: state.handCameraOffset, cameraYaw: state.handCameraYaw, bodyQuaternion: livePov.quaternion });
      }
      if (state.handTracking && latest && handPose && state.targetId) {
        const targets = (state.handInput === 'mediapipe' ? sampleMediaPipeHands()
          : hands.sample(performance.now() / 1000, { cameraPosition: latest.position, cameraQuaternion: latest.rawQuaternion ?? latest.quaternion }))
          .filter(target => state.handInput === 'mediapipe' ? target.side === state.trackedHand : target.weight >= .001)
          .map(target => state.handInput === 'mediapipe' ? { ...target, active: true } : target);
        if (targets.length) {
          const mappedTargets = state.handInput === 'mediapipe' ? targets : handWorld!(targets, { cameraPosition: latest.position, cameraQuaternion: latest.rawQuaternion ?? latest.quaternion }, livePov.view);
          livePov.joints = handPose(state.targetId, { ...livePov, scale: povScale }, mappedTargets);
          if (state.handInput === 'mediapipe') {
            const selected = mappedTargets[0];
            if (EXPERIMENTAL_OBJECT_INTERACTIONS) grab.update(pose.time, selected, selected && readPhoneHandFrame(state.targetId, selected.side, pose.time), grabObjectAt(studio.get().project, state.grabTargetId, studio.get().time));
            if ((grab.held() ?? null) !== state.heldObjectId) update({ heldObjectId: grab.held() ?? null });
          }
        }
      }
      // Compensate the authored torso/neck motion so the gaze remains independent.
      const parent = parentOrientation(livePov.joints);
      const head = new Quaternion(...livePov.quaternion).multiply(parent).invert().multiply(new Quaternion(...livePov.view.quaternion))
        .multiply(new Quaternion(0, 1, 0, 0)).normalize();
      livePov.headQuaternion = head.toArray(); livePov.headRotation = fromQuaternion(head);
    }
    live = livePov?.view;
  }
  function lockCameraSample(pose: MotionSample): MotionSample {
    if (state.mode === 'pov' || !state.targetId) return pose;
    const s = studio.get();
    const project = take?.project ?? s.project, lock = getSceneCamera(project, state.targetId)?.cameraLock;
    if (!lock) return pose;
    const time = take ? take.start + Math.max(0, Math.min(take.limit, pose.time - take.pausedSeconds - take.samples[0].time)) : s.time;
    const target = [...controllers].find(phone => phone.get().aligned && phone.get().targetId === lock.targetId && phone.get().mode === 'pov')?.pov();
    const object = target && project.objects.find(object => object.id === target.objectId);
    const resolved = cameraPoseAt(project, time, state.targetId,
      { position: pose.position, rotation: fromQuaternion(new Quaternion(...pose.quaternion)) },
      target && object ? (joint, channel, id) => id === target.objectId && joint === 'model'
        ? channel === 'position' ? target.position : channel === 'rotation' ? fromQuaternion(new Quaternion(...target.quaternion))
          : target.scale.map((value, axis) => value * HUMANOID_DIMENSIONS[axis] / object.dimensions[axis]) as Vec3
        : sample(project, joint, channel, time, id) : undefined);
    return resolved ? { ...pose, position: resolved.position, quaternion: toQuaternion(resolved.rotation).toArray() } : pose;
  }
  function receive(event: PhoneEvent) {
    if (event.type === 'ended') { controller.disconnect(); return; }
    if (event.type === 'connection' || event.type === 'pairing') {
      const pairing = state.pairing;
      if (pairing && Number.isFinite(event.expiresAt) && event.expiresAt! > Date.now()) update({ pairing: { ...pairing, expiresAt: event.expiresAt! } });
      if (event.type === 'pairing') return;
      if (event.connected && !state.connected && state.pairing) preview?.connect(state.pairing.id);
      update({ connected: event.connected });
      if (event.connected) sendState();
      if (!event.connected) { cachedPovOptics = undefined; calibration.reset(); preview?.disconnect(); loseTracking('Phone disconnected. Any captured motion was saved; reconnect and set the starting pose again.'); }
      return;
    }
    if (event.type === 'preview-ready') { preview?.receiverReady(); return; }
    if (event.type === 'signal') { preview?.signal(event); return; }
    if (event.type === 'pulse') { preview?.pulse(event.streamId, event.id); return; }
    if (event.type === 'diagnostics') { preview?.diagnostics(event); return; }
    if (event.type === 'hands') {
      if (state.mode !== 'pov' || !state.handTracking || !state.aligned || state.paused || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500 || latest.time - event.time > (state.handInput === 'mediapipe' ? MAX_HAND_CAPTURE_AGE : .25) || event.time - latest.time > .1) return;
      const now = performance.now(), tracker = state.handInput === 'mediapipe' ? mediaPipeHands : hands;
      const resolved = state.handInput === 'mediapipe' ? mediaPipeHands.resolve(event, state.trackedHand === 'Right' ? 'Right' : 'Left') : hands.resolve(event);
      const selected = { ...resolved, hands: resolved.hands.filter(hand => state.trackedHand === 'Both' || hand.side === state.trackedHand) };
      const captureAge = Math.max(0, latest.time - selected.time + (now - receivedAt) / 1000);
      if (tracker.ingest(selected, now / 1000, { captureAge, resolved: true })) {
        if (state.handInput === 'fused') calibration.observe(selected);
        if (state.handCalibration !== calibration.get()) update({ handCalibration: calibration.get() });
        handPacket = selected; handReceivedAt = performance.now();
        handStatus = event.status === 'unavailable' ? event.message ?? 'Hand detector unavailable' : state.handInput === 'mediapipe' ? mediaPipeStatus() : 'Tracking hands';
      }
      return;
    }
    if (event.type === 'settings') {
      const parsed = phoneSettingsMessageSchema.safeParse(event);
      if (!parsed.success) { sendState(); return; }
      const settings = parsed.data;
      settingsDepth++;
      try {
        if (settings.mode !== undefined && !requestMode(settings.mode)) return;
        if (settings.translationScale !== undefined) controller.setTranslationScale(settings.translationScale);
        if (settings.horizontalAssist !== undefined) controller.setHorizontalAssist(settings.horizontalAssist);
        if (settings.recordingOptions !== undefined) controller.configureRecording({ ...state.recordingOptions, ...settings.recordingOptions });
        if (settings.preview !== undefined) {
          const value = { ...state.preview, ...settings.preview };
          void controller.configurePreview(value.mode, value.fps, value.quality);
        }
        if (settings.handTracking !== undefined) controller.setHandTracking(settings.handTracking);
        if (settings.bodyTracking !== undefined) controller.setBodyTracking(settings.bodyTracking);
        if (settings.handInput !== undefined) controller.setHandInput(settings.handInput);
        if (settings.handFilter !== undefined) controller.setHandFilter(settings.handFilter);
        if (settings.handReachScale !== undefined) controller.setHandReachScale(settings.handReachScale);
        if (settings.trackedHand !== undefined) controller.setTrackedHand(settings.trackedHand);
        if (settings.handMount !== undefined) controller.setHandMount(settings.handMount);
        if (settings.handCameraOffset !== undefined) controller.setHandCameraOffset(settings.handCameraOffset);
        if (settings.handCameraYaw !== undefined) controller.setHandCameraYaw(settings.handCameraYaw);
        if (settings.locomotion !== undefined) controller.setLocomotion({ ...state.locomotion, ...settings.locomotion,
          playback: { ...state.locomotion.playback, ...settings.locomotion.playback } });
        if (settings.lens !== undefined) controller.setLens(settings.lens);
      } finally {
        settingsDepth--; sendState(settings.modeRequestId);
      }
      return;
    }
    if (event.type === 'control') {
      if ('takeId' in event) { controller.review(event.action, event.takeId, 'time' in event ? event.time : undefined); return; }
      if (event.action === 'align') void controller.align();
      if (event.action === 'record') controller.record();
      if (event.action === 'stop') stopTake();
      if (event.action === 'pause') controller.pause();
      if (event.action === 'resume') controller.resume();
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
    if (mapPov) applyPovPose(pose);
    else live = lockCameraSample(mapPose!(pose));
    if (!live) return;
    if (!take) return;
    const recorded = { ...live, time: live.time - take.pausedSeconds };
    const elapsed = recorded.time - take.samples[0].time;
    take.samples.push(recorded);
    if (livePov) take.povSamples.push({ ...livePov, time: recorded.time, view: { ...livePov.view, time: recorded.time } });
    for (const [objectId, samples] of take.objectSamples) {
      const current = grab.poses().find(value => value.objectId === objectId) ?? grabObjectAt(take.project, objectId, take.start + elapsed);
      if (current) samples.push({ time: recorded.time, position: [...current.position], quaternion: [...current.quaternion] });
    }
    studio.patch({ time: take.start + Math.min(elapsed, take.limit) });
    if (Math.floor(elapsed * 10) !== Math.floor(state.elapsed * 10)) { update({ elapsed: Math.min(elapsed, take.limit) }); progressState(); }
    if (elapsed >= take.limit) {
      // Keep the last observed span for interpolation, but end at the available scene time.
      const a = take.samples.at(-2)!, b = take.samples.at(-1)!;
      const end = take.samples[0].time + take.limit;
      if (b.time > end) {
        take.samples[take.samples.length - 1] = interpolateMotionSample(a, b, end);
        for (const samples of take.objectSamples.values()) samples[samples.length - 1] = interpolateMotionSample(samples.at(-2)!, samples.at(-1)!, end);
        if (take.povSamples.length) {
          const previous = take.povSamples.at(-2)!, next = take.povSamples.at(-1)!;
          take.povSamples[take.povSamples.length - 1] = interpolatePovSample(previous, next, end);
        }
      }
      stopTake();
    }
  }
  const controller: PhoneCameraController = {
    id,
    get: () => state,
    objectPoses: () => grab.poses(),
    setGrabTarget(objectId) {
      if (objectId !== null && !EXPERIMENTAL_OBJECT_INTERACTIONS) return false;
      if (take || objectId !== null && !grabObjectAt(studio.get().project, objectId, studio.get().time)) return false;
      grab.reset(); update({ grabTargetId: objectId, heldObjectId: null }); return true;
    },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    pose: () => live,
    pov: () => livePov && state.targetId ? { ...livePov, objectId: state.targetId, joints: livePov.joints ?? povJoints, scale: povScale } : undefined,
    setMode(mode: PhoneCameraState['mode'], targetId: string | null = null) {
      if (state.aligned || state.locomotionTest.enabled || take || !['camera', 'pov', 'secondary'].includes(mode)) return false;
      if (mode === 'secondary' && targetId === CAMERA_ID) return false;
      if (mode === 'pov' && targetId && !studio.get().project.objects.some(object => object.id === targetId && object.kind === 'humanoid' && !object.hidden)) return false;
      if (mode !== 'pov' && targetId && targetId !== CAMERA_ID && !isSceneCamera(studio.get().project, targetId)) return false;
      rememberTarget();
      cachedPovOptics = undefined;
      alignmentRevision++; clearHands(true);
      mediaPipeHands.clearReference();
      if (review) closeReview();
      const nextTarget = mode === 'camera' ? targetId ?? CAMERA_ID : targetId;
      update({ mode, targetId: nextTarget, translationScale: mode !== state.mode ? mode === 'pov' ? 1 : 5 : state.translationScale,
        ...cameraState(mode, nextTarget), message: mode === 'pov' ? 'Pair your phone, then align POV.' : '' });
      rememberTarget();
      sendState(); return true;
    },
    configureRecording(options: CameraRecording) {
      const parsed = cameraRecordingSchema.safeParse(options);
      if (!parsed.success || take) { sendState(); return false; }
      update({ recordingOptions: parsed.data }); sendState();
      return true;
    },
    setHandTracking(enabled) {
      if (take || enabled && state.bodyTracking || typeof enabled !== 'boolean') { sendState(); return; }
      clearHands(); update({ handTracking: enabled && compatibility.legacyHands !== false }); sendState();
    },
    setBodyTracking(enabled) {
      if (typeof enabled !== 'boolean' || enabled && (take || state.aligned || state.locomotionTest.enabled || [...controllers].some(phone => phone !== controller && phone.get().bodyTracking))) { sendState(); return false; }
      if (enabled) clearHands();
      update({ bodyTracking: enabled, ...(enabled ? { handTracking: false } : {}) }); sendState(); return true;
    },
    setTrackedHand(side) {
      if (compatibility.legacyHands === false) { sendState(); return false; }
      if (take || !trackedHands.includes(side) || state.handInput === 'mediapipe' && side === 'Both') { sendState(); return false; }
      if (state.trackedHand === side) { sendState(); return true; }
      clearHands(); update({ trackedHand: side }); sendState(); return true;
    },
    setHandInput(input) {
      if (!compatibility.legacyHands && input !== 'mediapipe') { sendState(); return false; }
      if (take || !handInputs.includes(input)) { sendState(); return false; }
      if (input === state.handInput) return true;
      if (input === 'mediapipe' && state.handMount === 'tripod' && state.aligned) stopTake('MediaPipe-only uses the humanoid eyes. Set the starting pose again.');
      clearHands(true);
      update({ handInput: input, ...(input === 'mediapipe' ? { handMount: 'head' as const, ...(state.trackedHand === 'Both' ? { trackedHand: 'Left' as const } : {}) } : {}) });
      sendState(); return true;
    },
    setHandFilter(filter) {
      const s = studio.get();
      if (take || s.exporting || s.preview || state.handInput !== 'mediapipe' || !handFilterModes.includes(filter)) { sendState(); return false; }
      if (filter === state.handFilter) return true;
      mediaPipeHands.setFilter(filter);
      update({ handFilter: filter });
      if (handPacket && handPacket.status !== 'unavailable') handStatus = mediaPipeStatus();
      sendState(); return true;
    },
    setHandReachScale(value) {
      const s = studio.get();
      if (take || s.exporting || s.preview || state.handInput !== 'mediapipe' || !mediaPipeHands.setReachScale(value)) { sendState(); return false; }
      if (value === state.handReachScale) return true;
      update({ handReachScale: value });
      if (handPacket && handPacket.status !== 'unavailable') handStatus = mediaPipeStatus();
      sendState(); return true;
    },
    setHandMount(mount) { return handMountSchema.safeParse(mount).success && (state.handInput !== 'mediapipe' || mount === 'head') ? changeHandReference({ handMount: mount }) : false; },
    setHandCameraOffset(offset) { const parsed = handCameraOffsetSchema.safeParse(offset); return parsed.success ? changeHandReference({ handCameraOffset: parsed.data }) : false; },
    setHandCameraYaw(yaw) { return handCameraYawSchema.safeParse(yaw).success ? changeHandReference({ handCameraYaw: yaw }) : false; },
    startHandCalibration(side, restDistance, reachDistance) {
      if (state.handInput === 'mediapipe' || take || state.mode !== 'pov' || !state.handTracking || !state.aligned || !state.connected || state.paused || state.tracking !== 'normal') return false;
      if (!calibration.start(side, restDistance, reachDistance)) return false;
      hands.reset(); handPacket = undefined;
      update({ trackedHand: state.trackedHand === 'Both' ? 'Both' : side, handCalibration: calibration.get() }); sendState(); return true;
    },
    saveHandCalibration() {
      if (take || !calibration.save()) return false;
      hands.reset(); handPacket = undefined; update({ handCalibration: calibration.get() }); return true;
    },
    cancelHandCalibration() { if (take) return; clearHands(); },
    grabDiagnostics: () => grab.diagnostics(),
    handDebug() {
      return { hands: state.handInput === 'mediapipe' ? sampleMediaPipeHands() : hands.sample(performance.now() / 1000, latest ? { cameraPosition: latest.position, cameraQuaternion: latest.rawQuaternion ?? latest.quaternion } : undefined),
        ...(state.handTracking && !state.paused && handPacket && performance.now() - handReceivedAt < HAND_RECEIPT_TIMEOUT * 1000 ? { observation: handPacket } : {}),
        status: !state.handTracking ? 'Hand tracking off' : performance.now() - handReceivedAt > 500 && handPacket?.status !== 'unavailable' ? 'Waiting for hand detector' : handStatus, paused: state.paused, sensors: sensors.snapshot(), sensorEpoch: sensors.captureEpoch };
    },
    povOptics() {
      if (state.mode !== 'pov' || state.handMount !== 'head' || !state.connected) return;
      const { video, frame } = sensors.snapshot();
      let optics: PhonePovOptics | undefined;
      if (video?.camera && (!frame || video.time >= frame.time)) optics = phonePovOptics(video.camera.intrinsics, video.rgb);
      else if (frame) optics = phonePovOptics(frame.hands.intrinsics, frame.rgb);
      else if (handPacket?.status === 'tracking' && performance.now() - handReceivedAt <= 500) optics = phonePovOptics(handPacket.intrinsics,
        cachedPovOptics && { width: cachedPovOptics.aspect, height: 1 });
      // Optical calibration stays valid when images briefly drop; observation freshness remains independent.
      if (optics) cachedPovOptics = optics;
      return cachedPovOptics;
    },
    setLocomotion(value) {
      const parsed = locomotionSettingsSchema.safeParse(value);
      if (!parsed.success || take) { sendState(); return false; }
      walk?.configure(parsed.data); testWalk?.configure(parsed.data);
      update({ locomotion: parsed.data }); sendState(); return true;
    },
    setLocomotionTest(value) {
      const next = { ...state.locomotionTest, ...value };
      if (Object.entries(next).every(([key, value]) => value === state.locomotionTest[key as keyof typeof next])) return;
      if (!Number.isFinite(next.speed) || next.speed < 0 || next.speed > 8 || (next.mode !== 'auto' && !locomotionModes.includes(next.mode)) || ![1, -1].includes(next.direction)) return;
      if (next.enabled && (state.aligned || take || review || state.mode !== 'pov' || !state.targetId || studio.get().exporting || studio.get().preview || studio.get().playing)) return;
      if (next.enabled && !state.locomotionTest.enabled) {
        const s = studio.get(), object = s.project.objects.find(object => object.id === state.targetId && object.kind === 'humanoid' && !object.hidden);
        if (!object || targetUnavailable(object.id)) return;
        const scale = sample(s.project, 'model', 'scale', s.time, object.id).map((value, axis) => value * object.dimensions[axis] / HUMANOID_DIMENSIONS[axis]) as Vec3;
        testWalk = createPovWalk(sampleHumanoidPose(s.project, s.time, object.id), scale, state.locomotion);
        testHipsOffset = sample(s.project, 'hips', 'position', s.time, object.id);
        testProject = s.project.id;
      }
      if (!next.enabled) { testWalk = undefined; testProject = undefined; }
      update({ locomotionTest: next });
    },
    testPose(deltaSeconds) {
      if (!testWalk || !state.locomotionTest.enabled || !state.targetId) return undefined;
      const s = studio.get();
      if (testProject !== s.project.id || s.playing || s.exporting || s.preview || !s.project.objects.some(object => object.id === state.targetId && !object.hidden)) {
        controller.setLocomotionTest({ enabled: false }); return undefined;
      }
      const test = state.locomotionTest;
      return { objectId: state.targetId, joints: testWalk.advance(deltaSeconds, test.speed * state.translationScale, test.direction, test.mode),
        hipsOffset: testWalk.hipsOffset().map((value, axis) => value + testHipsOffset[axis]) as Vec3 };
    },
    locomotionStatus: () => (testWalk ?? walk)?.status(),
    positionDiagnostics: () => {
      const fresh = latest && performance.now() - receivedAt <= 500;
      return { received: fresh ? [...latest!.position] : null, mapped: fresh && live ? [...(livePov?.position ?? live.position)] : null };
    },
    setLens(value: CameraLens) {
      const parsed = cameraLensSchema.safeParse(value);
      if (!parsed.success || state.mode === 'pov' || take || review || [...controllers].some(phone => phone.get().recording) || !state.targetId || !isSceneCamera(studio.get().project, state.targetId)) {
        sendState(); return false;
      }
      if (targetUnavailable(state.targetId)) return false;
      try {
        if (!state.lensAvailable || !sameCameraLens(state.lens, parsed.data)) studio.cameraLens(parsed.data, state.targetId);
        else sendState();
        return true;
      } catch (error) { update({ message: (error as Error).message }); sendState(); return false; }
    },
    reviewing: () => {
      const saved = currentReview();
      return saved && state.lastTake ? { targetId: saved.clip.objectId, mode: state.lastTake.mode, ...(saved.eyeOffset ? { eyeOffset: saved.eyeOffset } : {}) } : undefined;
    },
    review(action, takeId, time) {
      const saved = currentReview();
      if (!saved || state.lastTake?.id !== takeId || take || [...controllers].some(phone => phone.get().recording)) { sendState(); return false; }
      if (targetUnavailable(saved.clip.objectId)) return false;
      const s = studio.get();
      if (s.exporting || s.preview) { update({ message: 'Finish capture or preview before reviewing the take.' }); sendState(); return false; }
      if (action === 'review-keep') {
        closeReview(); studio.patch({ time: saved.clip.start + saved.clip.duration });
        update({ message: 'Take kept in the scene timeline.' }); sendState(); return true;
      }
      if (action === 'review-retake') {
        try {
          studio.discardPhoneTake(saved.clip, saved.projectId, saved.relatedClips);
          closeReview(); studio.persistNow(); update({ elapsed: 0, message: 'Set your starting pose for another take.' }); sendState(); return true;
        } catch (error) { update({ message: (error as Error).message }); sendState(); return false; }
      }
      if (action === 'review-seek' && (time === undefined || !Number.isFinite(time) || time < 0 || time > saved.clip.duration)) { sendState(); return false; }
      const at = Math.max(saved.clip.start, Math.min(saved.clip.start + saved.clip.duration, s.time));
      studio.patch({ objectId: saved.clip.objectId, selectedClip: saved.clip.id, editingClip: saved.clip.id,
        ...(state.lastTake.mode === 'camera' ? { camera: 'shot' as const } : {}), loop: false,
        time: action === 'review-seek' ? saved.clip.start + time! : action === 'review-play' && at >= saved.clip.start + saved.clip.duration ? saved.clip.start : at,
        playing: action === 'review-play' });
      syncStudioState(); sendState(); return true;
    },
    setTranslationScale(value: number) {
      if (!translationScaleSchema.safeParse(value).success || take) { sendState(); return; }
      if (live && latest && !state.paused && latest.tracking === 'normal' && performance.now() - receivedAt <= 500) {
        rebase(value);
      }
      update({ translationScale: value }); sendState();
    },
    setHorizontalAssist(value: boolean) {
      if (take || typeof value !== 'boolean') { sendState(); return false; }
      if (value === state.horizontalAssist) { sendState(); return true; }
      update({ horizontalAssist: value });
      if (live && latest && !state.paused && latest.tracking === 'normal' && performance.now() - receivedAt <= 500) rebase(state.translationScale);
      sendState(); return true;
    },
    pause() {
      if (!state.aligned || state.paused || !live || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
      if (take) take.pauseAt = latest.time;
      update({ paused: true, message: 'Paused.' }); sendState();
    },
    resume() {
      if (!state.paused || !live || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500 || editorHidden()) return;
      // Rebase both axes at the held camera pose: moving the phone while paused
      // does not jump the shot, and paused time is omitted from a recorded take.
      clearHands(state.handMount !== 'tripod', true); rebase(state.translationScale);
      if (take?.pauseAt !== undefined) { take.pausedSeconds += latest.time - take.pauseAt; take.pauseAt = undefined; }
      if (!mapPov) live = mapPose!(latest);
      update({ paused: false, message: state.mode === 'pov' ? 'Move and look through the character’s eyes.' : take ? 'Recording your camera movement…' : 'Move the phone to frame your shot.' }); sendState();
    },
    async pair() {
      controller.disconnect(); const current = ++revision;
      update({ message: 'Opening phone connection…' });
      try {
        await deletion;
        if (current !== revision) return;
        const response = await fetch('/api/phone/session', { method: 'POST', signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error('The phone bridge is unavailable. See the phone setup guide.');
        const pairing: PhonePairing = await response.json();
        if (current !== revision) { void fetch(`/api/phone/${pairing.id}`, { method: 'DELETE' }).catch(() => {}); return; }
        update({ pairing, message: 'Scan this code in immersift Camera.' });
        const source = new EventSource(`/api/phone/${pairing.id}/events`); events = source;
        source.onmessage = event => { if (current === revision && source === events) { try { receive(JSON.parse(event.data)); } catch { loseTracking('Invalid tracking data. Pair again.'); } } };
        source.onopen = () => {
          if (current !== revision || source !== events || !recoveryTimer) return;
          clearTimeout(recoveryTimer); recoveryTimer = undefined;
          update({ message: 'Phone bridge reconnected. Set the starting pose after phone tracking returns.' });
        };
        source.onerror = () => {
          if (current !== revision || source !== events) return;
          // Network interruptions enter CONNECTING and EventSource retries them itself.
          // A CLOSED stream (including HTTP 404) will not retry and needs a new pairing.
          if (source.readyState === EventSource.CLOSED) {
            controller.disconnect(); update({ message: 'Connection ended. Pair the phone again.' }); return;
          }
          if (recoveryTimer) return;
          update({ connected: false }); calibration.reset(); preview?.disconnect();
          loseTracking('Phone bridge interrupted. Reconnecting automatically; any captured motion was saved.');
          recoveryTimer = setTimeout(() => {
            if (current !== revision || source !== events) return;
            controller.disconnect(); update({ message: 'The bridge did not return. Pair the phone again.' });
          }, 60 * 60_000);
        };
        watch = setInterval(() => {
          if (latest && performance.now() - receivedAt > 500) loseTracking('No fresh tracking data. Any captured motion was saved. Set the starting pose after tracking returns.');
        }, 100);
        sensorWatch = setInterval(() => {
          if (state.connected) void sensors.poll(pairing.id);
        }, 33);
      } catch (error) { if (current === revision) update({ message: (error as Error).message }); }
    },
    async align() {
      if ([...controllers].some(phone => phone.get().bodyTracking)) { update({ message: 'Stop body capture before aligning camera or POV control.' }); sendState(); return; }
      controller.setLocomotionTest({ enabled: false });
      if (editorHidden() || studio.get().exporting || studio.get().preview || take || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
      const current = revision, alignment = ++alignmentRevision, projectId = studio.get().project.id;
      const mode = state.mode, targetId = state.targetId;
      if (mode === 'secondary' && (!targetId || targetId === CAMERA_ID)) { update({ message: 'Select an additional scene camera before aligning.' }); return; }
      if (targetId && targetUnavailable(targetId)) return;
      const busy = [...controllers].find(phone => phone !== controller && phone.get().recording);
      if (busy) { update({ message: 'Finish the current take before aligning another phone.' }); return; }
      let preparedAnchor: PovAnchor | undefined;
      if (mode === 'pov') {
        if (!targetId || !povAnchor) { update({ message: 'Select a loaded humanoid for POV.' }); return; }
        try { preparedAnchor = await povAnchor(targetId); }
        catch (error) { if (current === revision && alignment === alignmentRevision && mode === state.mode && targetId === state.targetId) update({ message: (error as Error).message }); return; }
      } else if (targetId === CAMERA_ID) {
        try { await changeCameraView('shot', CAMERA_ID); }
        catch (error) { if (current === revision && alignment === alignmentRevision) update({ message: (error as Error).message }); return; }
      } else if (!targetId || !getSceneCamera(studio.get().project, targetId)) {
        update({ message: 'Select a scene camera before setting the starting pose.' }); return;
      }
      if (editorHidden() || current !== revision || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
      const s = studio.get(); if (s.exporting || s.preview || s.project.id !== projectId || alignment !== alignmentRevision || mode !== state.mode || targetId !== state.targetId || take) return;
      if (targetId && targetUnavailable(targetId)) return;
      if (review) closeReview();
      if (targetId && targetUnavailable(targetId)) return;
      if ([...controllers].some(phone => phone !== controller && phone.get().recording)) { update({ message: 'Finish the current take before aligning another phone.' }); return; }
      if (mode === 'pov') {
        if (!preparedAnchor || !s.project.objects.some(object => object.id === targetId && object.kind === 'humanoid' && !object.hidden)) return;
        clearHands(true); anchor = preparedAnchor;
        tripodOrigin = state.handMount === 'tripod' ? structuredClone(latest) : undefined;
        povJoints = sampleHumanoidPose(s.project, s.time, targetId!);
        povHipsOffset = sample(s.project, 'hips', 'position', s.time, targetId!);
        povScale = anchor.scale ?? [1, 1, 1];
        povModelScale = sample(s.project, 'model', 'scale', s.time, targetId!);
        walk = createPovWalk(povJoints, povScale, state.locomotion);
        mapPose = undefined;
        mapPov = alignPhonePov(latest, anchor, state.translationScale, state.horizontalAssist);
        applyPovPose(latest);
        if (!live) return;
        if (livePov && !mediaPipeHands.setReference({ cameraPosition: latest.position, cameraQuaternion: latest.rawQuaternion ?? latest.quaternion },
          livePov.view, Math.max(.05, (povScale[0] + povScale[1] + povScale[2]) / 3), livePov.position)) {
          stopTake('Unable to establish the hand reference. Wait for normal tracking and set the starting pose again.'); return;
        }
      } else {
        if (!targetId || !getSceneCamera(s.project, targetId)) return;
        if (!getSceneCamera(studio.get().project, targetId)!.lens) {
          try { studio.cameraLens(defaultCameraLens, targetId); }
          catch (error) { update({ message: (error as Error).message }); sendState(); return; }
        }
        mapPov = undefined; livePov = undefined; walk = undefined;
        mapPose = alignPhone(latest, cameraPoseAt(s.project, s.time, targetId)!, state.translationScale, state.horizontalAssist);
        live = lockCameraSample(mapPose(latest));
      }
      update({ aligned: true, paused: false, elapsed: 0, message: mode === 'pov' ? 'Character POV is live.' : 'Camera is live.' });
      studio.patch({ phoneControl: true, editingClip: null, playing: false, selectionActive: false, objectId: targetId! }); sendState();
    },
    record() {
      if (state.handCalibration.step !== 'idle') { update({ message: 'Save or cancel hand calibration before recording.' }); return; }
      if (editorHidden() || !state.aligned || state.paused || !live || take || !latest || latest.tracking !== 'normal' || performance.now() - receivedAt > 500) return;
      const s = studio.get(), start = Math.round(s.time * 30) / 30;
      const objectId = state.targetId ?? CAMERA_ID;
      if ([...controllers].some(phone => phone !== controller && phone.get().recording)) { update({ message: 'Another phone is recording. Stop and save that take first.' }); return; }
      const reachCapture = state.mode === 'pov' && state.handTracking;
      const clips = s.project.clips?.filter(clip => clip.objectId === objectId || reachCapture && clip.objectId === state.grabTargetId) ?? [];
      if ((compatibility.legacyHands || reachCapture) && clips.some(clip => start >= clip.start && start < clip.start + clip.duration)) { update({ message: 'Move the playhead to an empty part of the recorded tracks before recording.' }); return; }
      const end = compatibility.legacyHands || reachCapture ? Math.min(s.project.duration, start + 10, ...clips.filter(clip => clip.start > start).map(clip => clip.start)) : s.project.duration;
      if (end - start < 1 / 30) { update({ message: 'Move the playhead earlier to leave room for a take.' }); return; }
      closeReview();
      const objectSamples = new Map<string, MotionSample[]>(), prop = reachCapture && grabObjectAt(s.project, state.grabTargetId, start);
      if (prop) {
        const pose = grab.poses().find(value => value.objectId === prop.id) ?? prop;
        objectSamples.set(prop.id, [{ time: live.time, position: [...pose.position], quaternion: [...pose.quaternion] }]);
      }
      take = { project: s.project, objectId, start, limit: end - start, samples: [live], povSamples: livePov ? [livePov] : [], objectSamples, pausedSeconds: 0, options: { ...state.recordingOptions }, lens: { ...state.lens }, translationScale: state.translationScale,
        ...(anchor && state.mode === 'pov' ? { eyeOffset: (anchor.eyeOffset ?? [0, 1.72, .08]).map((value, axis) => value - povHipsOffset[axis]) as Vec3 } : {}) };
      update({ recording: true, elapsed: 0, message: state.mode === 'pov' ? 'Recording your character performance…' : 'Recording your camera movement…' }); sendState();
    },
    stop: () => stopTake(take ? undefined : 'Phone control released. Saved motion is unchanged.'),
    disconnect() {
      cachedPovOptics = undefined;
      const projectChanged = targetsProjectId !== studio.get().project.id;
      targetsProjectId = studio.get().project.id;
      delete rememberedTargets.camera; delete rememberedTargets.pov;
      calibration.reset();
      controller.setLocomotionTest({ enabled: false });
      preview?.disconnect();
      revision++; events?.close(); events = undefined; clearInterval(watch); watch = undefined;
      clearInterval(sensorWatch); sensorWatch = undefined;
      clearTimeout(recoveryTimer); recoveryTimer = undefined;
      stateRequest?.abort(); stateRequest = undefined; stateSending = false; stateDirty = false; modeAcknowledgments.length = 0; lastProgressSent = 0;
      const id = state.pairing?.id;
      update({ pairing: null, connected: false, bodyTracking: false });
      stopTake(take ? undefined : 'Phone disconnected.'); latest = undefined;
      closeReview();
      receivedAt = 0; povJoints = {}; povScale = [1, 1, 1]; povModelScale = [1, 1, 1]; povHipsOffset = [0, 0, 0]; testHipsOffset = [0, 0, 0];
      update({ tracking: 'waiting', elapsed: 0, handCalibration: calibration.get(), preview: preview?.state ?? { ...initialPreviewState } });
      if (projectChanged) {
        mediaPipeHands.setFilter(defaults.handFilter);
        mediaPipeHands.setReachScale(defaults.handReachScale);
        update({ ...structuredClone(defaults), handCalibration: calibration.get(), ...cameraState('camera', CAMERA_ID), message: 'Project changed. Pair the phone for this scene.' });
        void preview?.configure(initialPreviewState.mode, initialPreviewState.fps, initialPreviewState.quality);
      }
      if (id) deletion = fetch(`/api/phone/${id}`, { method: 'DELETE', keepalive: true, signal: AbortSignal.timeout(2000) }).catch(() => {});
    },
    preview(canvas: HTMLCanvasElement, frame: { x: number; y: number; width: number; height: number }, cssWidth: number) {
      if (state.connected) preview?.frame(canvas, frame, cssWidth, !!live && !state.paused);
    },
    previewDue: () => state.connected && !!preview?.captureDue(),
    dispose() { controller.disconnect(); unsubscribeStudio(); controllers.delete(controller); listeners.clear(); },
    configurePreview(mode: PreviewState['mode'], fps = state.preview.fps, quality = state.preview.quality) {
      const parsed = phonePreviewSettingsSchema.safeParse({ mode, fps, quality });
      if (!parsed.success) { sendState(); return undefined; }
      if (preview) return preview.configure(mode, fps, quality);
      update({ preview: { ...state.preview, ...parsed.data } }); sendState(); return undefined;
    },
  };
  function cameraState(mode = state.mode, targetId = state.targetId) {
    const s = studio.get(), camera = mode === 'pov' || !targetId ? undefined : getSceneCamera(s.project, targetId);
    const lens = camera?.lens ?? defaultCameraLens, lensAvailable = !!camera?.lens;
    const cameraName = mode === 'pov' ? s.project.objects.find(object => object.id === targetId)?.name ?? 'Character POV' : camera?.name ?? 'Camera';
    return { lens: { ...lens }, lensAvailable, cameraName };
  }
  function syncStudioState() {
    const s = studio.get();
    if (targetsProjectId !== s.project.id) { controller.disconnect(); return; }
    const { lens, lensAvailable, cameraName } = cameraState();
    if (state.lensAvailable !== lensAvailable || state.cameraName !== cameraName || !sameCameraLens(state.lens, lens)) {
      update({ lens: { ...lens }, lensAvailable, cameraName }); sendState();
    }
    if (review && !currentReview()) { closeReview(); update({ message: 'The take changed in the editor. Review its timeline block.' }); sendState(); }
    if (review) {
      const reviewPlaying = s.editingClip === review.clip.id && s.playing;
      const reviewTime = Math.max(0, Math.min(review.clip.duration, s.time - review.clip.start));
      const transportChanged = state.reviewPlaying !== reviewPlaying;
      if (transportChanged || state.reviewTime !== reviewTime) {
        update({ reviewPlaying, reviewTime });
        if (transportChanged) sendState(); else progressState();
      }
    }
  }
  const unsubscribeStudio = studio.subscribe(syncStudioState);
  controllers.add(controller);
  syncStudioState();
  return controller;
}
export const phoneCamera = createPhoneCamera('phone-1');
export interface PhoneMapping { id: string; name: string; controller: PhoneCameraController }
let mappings: PhoneMapping[] = [{ id: phoneCamera.id, name: 'iPhone 1', controller: phoneCamera }];
let mappingSnapshot: readonly PhoneMapping[] = mappings;
const mappingListeners = new Set<() => void>();
const mappingSubscriptions = new Map<string, () => void>();
function publishMappings() {
  mappingSnapshot = mappings.map(mapping => ({ ...mapping }));
  mappingListeners.forEach(listener => listener());
}
function watchMapping(mapping: PhoneMapping) { mappingSubscriptions.set(mapping.id, mapping.controller.subscribe(publishMappings)); }
watchMapping(mappings[0]);
export const phoneMappings = {
  get: () => mappingSnapshot,
  subscribe(listener: () => void) { mappingListeners.add(listener); return () => { mappingListeners.delete(listener); }; },
  add(name?: string) {
    if (mappings.length >= MAX_PAIRED_PHONES) return null;
    const controller = createPhoneCamera();
    let ordinal = 1;
    while (mappings.some(mapping => mapping.name === `iPhone ${ordinal}`)) ordinal++;
    const mapping: PhoneMapping = { id: controller.id, name: name?.trim().slice(0, 120) || `iPhone ${ordinal}`, controller };
    mappings = [...mappings, mapping]; watchMapping(mapping); publishMappings(); return mapping;
  },
  remove(id: string) {
    if (mappings.length <= 1) return false;
    const mapping = mappings.find(mapping => mapping.id === id); if (!mapping) return false;
    mappingSubscriptions.get(id)?.(); mappingSubscriptions.delete(id);
    mapping.controller.dispose(); mappings = mappings.filter(mapping => mapping.id !== id); publishMappings(); return true;
  },
  rename(id: string, name: string) {
    if (!name.trim() || name.length > 120 || !mappings.some(mapping => mapping.id === id)) return false;
    mappings = mappings.map(mapping => mapping.id === id ? { ...mapping, name: name.trim() } : mapping); publishMappings(); return true;
  },
  stopAll() { [...controllers].forEach(controller => controller.stop()); },
  disconnectAll() { [...controllers].forEach(controller => controller.disconnect()); },
};
let projectId = studio.get().project.id;
const unsubscribeProject = studio.subscribe(() => {
  const project = studio.get().project;
  if (project.id !== projectId) { projectId = project.id; phoneMappings.disconnectAll(); return; }
  for (const controller of controllers) {
    const state = controller.get();
    if (state.aligned && state.targetId && (state.mode === 'pov'
      ? !project.objects.some(object => object.id === state.targetId && object.kind === 'humanoid' && !object.hidden)
      : !isSceneCamera(project, state.targetId))) controller.stop();
  }
});
const hide = () => { if (editorHidden()) phoneMappings.stopAll(); };
if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', hide); window.addEventListener('pagehide', phoneMappings.disconnectAll);
  import.meta.hot?.dispose(() => { phoneMappings.disconnectAll(); unsubscribeProject(); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', phoneMappings.disconnectAll); });
}
export function usePhoneCamera(controller = phoneCamera) { return useSyncExternalStore(controller.subscribe, controller.get); }
export function usePhoneMappings() { return useSyncExternalStore(phoneMappings.subscribe, phoneMappings.get); }
