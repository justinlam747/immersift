import { PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { BODY_POSE_LANDMARK_COUNT } from '../core/bodyPose';
import type { ForearmObservation } from './forearmOverlay';
import type { ForearmWorkerReply, ForearmWorkerRequest } from './forearmTracker';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ForearmWorkerRequest>) => void) | null;
  postMessage: (reply: ForearmWorkerReply) => void;
  ModuleFactory?: unknown;
};
let landmarker: PoseLandmarker | undefined;

function visible(point: NormalizedLandmark | undefined): point is NormalizedLandmark {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.visibility)
    && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 && point.visibility >= 0.65;
}

async function start() {
  // The module loader is bundled locally. Restore its exported factory before each
  // initialization because Tasks Vision clears the global after consuming it.
  const loader = await import(/* @vite-ignore */ wasmLoaderUrl);
  const create = (delegate: 'GPU' | 'CPU') => {
    scope.ModuleFactory = loader.default;
    return PoseLandmarker.createFromOptions({ wasmLoaderPath: '', wasmBinaryPath: wasmBinaryUrl }, {
      baseOptions: { modelAssetPath: new URL('models/pose_landmarker_lite.task', new URL(import.meta.env.BASE_URL, self.location.origin)).href, delegate },
      runningMode: 'VIDEO', numPoses: 1, outputSegmentationMasks: false,
      minPoseDetectionConfidence: 0.65, minPosePresenceConfidence: 0.65, minTrackingConfidence: 0.65,
    });
  };
  let delegate: 'GPU' | 'CPU' = 'GPU';
  try { landmarker = await create(delegate); }
  catch { delegate = 'CPU'; landmarker = await create(delegate); }
  scope.postMessage({ type: 'ready', delegate });
}

scope.onmessage = event => {
  const frame = event.data;
  try {
    if (!landmarker) throw new Error('Pose model is not ready');
    const started = performance.now(), result = landmarker.detectForVideo(frame.image, frame.timestamp);
    try {
      const points = result.landmarks[0], world = result.worldLandmarks[0], arms: ForearmObservation['arms'] = [];
      for (const [elbowIndex, wristIndex] of [[13, 15], [14, 16]]) {
        const elbow = points?.[elbowIndex], wrist = points?.[wristIndex];
        if (visible(elbow) && visible(wrist)) arms.push({ elbow: [elbow.x, elbow.y], wrist: [wrist.x, wrist.y], confidence: Math.min(elbow.visibility, wrist.visibility) });
      }
      const inferenceMs = performance.now() - started;
      // Retain every landmark index, including hidden limbs. Confidence gating
      // belongs to the retargeter; removing points would change anatomical IDs.
      const copy = (point: NormalizedLandmark) => ({ x: point.x, y: point.y, z: point.z,
        visibility: Math.min(point.visibility, point.presence ?? 1) });
      const body = points?.length === BODY_POSE_LANDMARK_COUNT && world?.length === BODY_POSE_LANDMARK_COUNT ? {
        key: frame.key, time: frame.time, landmarks: points.map(copy),
        worldLandmarks: world.map((point, index) => copy({ ...point, visibility: point.visibility ?? points[index].visibility })), inferenceMs,
      } : undefined;
      scope.postMessage({ type: 'result', id: frame.id,
        observation: { key: frame.key, time: frame.time, arms, inferenceMs, ...(body ? { body } : {}) } });
    } finally { result.close(); }
  } catch {
    landmarker?.close(); landmarker = undefined;
    scope.postMessage({ type: 'error', message: 'MediaPipe Pose could not process the frame' });
  } finally { frame.image.close(); }
};

void start().catch(() => {
  landmarker?.close(); landmarker = undefined;
  scope.postMessage({ type: 'error', message: 'MediaPipe Pose model could not load' });
});
