import { Quaternion } from 'three';
import { assetUrl } from '../core/api';
import { bodyPoseTake, type BodyPoseSample } from '../core/bodyRecording';
import { validBodyPoseObservation, type BodyPoseObservation } from '../core/bodyPose';
import { createOneEuroQuaternionFilter } from '../core/handSmoothing';
import { fromQuaternion, HUMANOID_ID, sampleHumanoidPose, toQuaternion, type AnimationAsset, type Project } from '../core/project';
import { studio } from '../core/store';
import { createMannequin } from './mannequin';
import type { ForearmWorkerReply, ForearmWorkerRequest } from './forearmTracker';

const jobs = new Map<string, AbortController>();
export function cancelVideoMotion(projectId: string, nodeId: string) { jobs.get(`${projectId}:${nodeId}`)?.abort(); }

function check(signal: AbortSignal) { if (signal.aborted) throw new Error('Motion extraction cancelled.'); }

/** Cancelling must release the job even when a shared rig download is stalled. */
export function loadMotionRig(assetId: string | undefined, signal: AbortSignal) {
  check(signal);
  return new Promise<Awaited<ReturnType<typeof createMannequin>>>((resolve, reject) => {
    let settled = false;
    const aborted = () => finish(new Error('Motion extraction cancelled.'));
    const timer = setTimeout(() => finish(new Error('The humanoid could not load. Check the connection and retry.')), 30_000);
    function finish(error?: Error, model?: Awaited<ReturnType<typeof createMannequin>>) {
      if (settled) { model?.dispose(); return; }
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', aborted);
      error ? reject(error) : resolve(model!);
    }
    signal.addEventListener('abort', aborted, { once: true });
    createMannequin(assetId).then(model => finish(undefined, model), error => finish(error));
  });
}

/** Offline frame requests must wait for each result; live tracking deliberately drops busy frames. */
function poseReader(signal: AbortSignal) {
  const worker = new Worker(new URL('./forearmTracking.worker.ts', import.meta.url), { type: 'module' });
  let id = 0, receive: ((reply: ForearmWorkerReply) => void) | undefined, reject: ((error: Error) => void) | undefined;
  const fail = (message: string) => reject?.(new Error(message));
  worker.onmessage = event => receive?.(event.data);
  worker.onerror = () => fail('MediaPipe could not load. Check the connection and retry.');
  worker.onmessageerror = () => fail('MediaPipe returned an unreadable result.');
  const abort = () => fail('Motion extraction cancelled.');
  signal.addEventListener('abort', abort);
  function wait<T>(read: (reply: ForearmWorkerReply) => { value: T } | undefined, timeout: number) {
    return new Promise<T>((resolve, decline) => {
      const timer = setTimeout(() => finish(new Error('MediaPipe processing timed out. Retry the clip.')), timeout);
      function finish(error?: Error, result?: T) { clearTimeout(timer); receive = undefined; reject = undefined; error ? decline(error) : resolve(result!); }
      reject = error => finish(error);
      receive = reply => {
        if (reply.type === 'error') finish(new Error(reply.message));
        else { const result = read(reply); if (result) finish(undefined, result.value); }
      };
      if (signal.aborted) abort();
    });
  }
  const ready = wait(reply => reply.type === 'ready' ? { value: true } : undefined, 30_000);
  return {
    ready,
    async frame(video: HTMLVideoElement, time: number): Promise<BodyPoseObservation | undefined> {
      check(signal);
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      const bitmap = await createImageBitmap(video, { resizeWidth: Math.max(1, Math.round(video.videoWidth * scale)), resizeHeight: Math.max(1, Math.round(video.videoHeight * scale)) });
      const requestId = ++id;
      try {
        check(signal);
        const result = wait(reply => reply.type === 'result' && reply.id === requestId ? { value: reply.observation.body } : undefined, 15_000);
        const message: ForearmWorkerRequest = { id: requestId, image: bitmap, key: `video-${requestId}`, time, timestamp: time * 1000 + 1 };
        try { worker.postMessage(message, [bitmap]); } catch { fail('The video frame could not be sent to MediaPipe.'); }
        const observation = await result;
        return validBodyPoseObservation(observation) ? observation : undefined;
      } finally { bitmap.close(); }
    },
    dispose() { signal.removeEventListener('abort', abort); worker.terminate(); },
  };
}

function videoEvent(video: HTMLVideoElement, event: string, signal: AbortSignal, action: () => void) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('The reference video could not be decoded. Try an MP4 clip.')), 15_000);
    const complete = () => finish(), failed = () => finish(new Error('The reference video could not be decoded. Try an MP4 clip.'));
    const aborted = () => finish(new Error('Motion extraction cancelled.'));
    function finish(error?: Error) {
      clearTimeout(timer); video.removeEventListener(event, complete); video.removeEventListener('error', failed); signal.removeEventListener('abort', aborted);
      error ? reject(error) : resolve();
    }
    video.addEventListener(event, complete, { once: true }); video.addEventListener('error', failed, { once: true }); signal.addEventListener('abort', aborted, { once: true });
    try { check(signal); action(); } catch (error) { finish(error as Error); }
  });
}

/** Reuses the desktop Pose worker and canonical rig; no scene mutation until a complete take exists. */
export async function extractVideoMotion(project: Project, nodeId: string, videoAssetId: string, objectId: string): Promise<AnimationAsset> {
  const key = `${project.id}:${nodeId}`, controller = new AbortController(), { signal } = controller;
  if (jobs.has(key)) throw new Error('This video is already being processed.');
  jobs.set(key, controller);
  const unsubscribe = studio.subscribe(() => { if (studio.get().project.id !== project.id) controller.abort(); });
  const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.preload = 'auto';
  let reader: ReturnType<typeof poseReader> | undefined, model: Awaited<ReturnType<typeof createMannequin>> | undefined;
  try {
    const object = project.objects.find(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden);
    if (!object) throw new Error('Choose an available humanoid before extracting motion.');
    await videoEvent(video, 'loadeddata', signal, () => { video.src = assetUrl(videoAssetId); video.load(); });
    const duration = Math.round(video.duration * 30) / 30;
    if (!Number.isFinite(duration) || duration < .5 || duration > 10) throw new Error('Choose a reference video between 0.5 and 10 seconds long.');
    model = await loadMotionRig(object.modelAssetId, signal); check(signal);
    reader = poseReader(signal); await reader.ready;
    const baseline = sampleHumanoidPose(project, 0, objectId), filters = new Map<string, ReturnType<typeof createOneEuroQuaternionFilter>>();
    const samples: BodyPoseSample[] = [], frames = Math.ceil(duration * 15);
    let last = baseline, detected = 0, lastDetection = -Infinity, longestGap = 0;
    for (let frame = 0; frame <= frames; frame++) {
      check(signal);
      const time = frame / frames * duration, sourceTime = Math.min(time, video.duration - .001);
      if (Math.abs(video.currentTime - sourceTime) > .0001) await videoEvent(video, 'seeked', signal, () => { video.currentTime = sourceTime; });
      const observation = await reader.frame(video, time);
      check(signal);
      for (const [id, rotation] of Object.entries(last)) model.setJointPose(id, rotation);
      const joints = observation && model.retargetBody(observation, { allowUpperBody: true });
      if (joints && ['neck', 'head', 'arm.L', 'arm.R', 'forearm.L', 'forearm.R', 'thigh.L', 'thigh.R'].some(id => id in joints)) {
        longestGap = Math.max(longestGap, lastDetection === -Infinity ? time : time - lastDetection);
        lastDetection = time; detected++;
        last = { ...last };
        for (const [id, rotation] of Object.entries(joints)) {
          let filter = filters.get(id);
          if (!filter) { filter = createOneEuroQuaternionFilter({ minCutoff: 1.6, beta: .035 }); filters.set(id, filter); }
          const value = filter.filter(toQuaternion(rotation).toArray(), time);
          if (value) last[id] = fromQuaternion(new Quaternion(...value));
        }
      }
      samples.push({ time, joints: { ...last } });
      studio.patch({ status: `Extracting body motion · ${Math.round(frame / frames * 100)}%` });
    }
    if (detected / samples.length < .65 || Math.max(longestGap, duration - lastDetection) > .6) throw new Error('The body was hidden for too much of this clip. Keep one person’s shoulders and moving head or arms visible, with a stationary camera.');
    const animation = bodyPoseTake(samples, HUMANOID_ID, duration);
    check(signal);
    return { ...animation, name: 'Reference video motion' };
  } finally {
    unsubscribe(); reader?.dispose(); model?.dispose(); video.pause(); video.removeAttribute('src'); video.load(); jobs.delete(key);
  }
}
