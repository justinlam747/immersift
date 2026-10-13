import { Quaternion, Vector3 } from 'three';
import { decodeSensorDepth, type PhoneSensorFrame, type PhoneSensorVideoFrame } from './phoneSensors';
import type { Vec3 } from './project';

export interface HandSceneCapture {
  seq: number;
  time: number;
  /** Independent RGB and landmark channels share AR capture time, not sequence counters. */
  source?: 'video' | 'hands';
  camera: NonNullable<PhoneSensorVideoFrame['camera']>;
  depth?: PhoneSensorFrame['depth'];
}
export interface HandSceneSnapshot {
  points: Vec3[];
  path: Vec3[];
  camera?: { position: Vec3; forward: Vec3 };
}
export const HAND_SCENE_MAX_POINTS = 6000;
export const HAND_SCENE_MAX_PATH = 256;

/** AR metres, observed surfaces only. No hidden geometry or fused scene mesh is inferred. */
export function createHandSceneMap() {
  let points: Vec3[] = [], path: Vec3[] = [], camera: HandSceneSnapshot['camera'];
  const sequences = new Map<string, number>();
  let previousTime = -1;
  const point = new Vector3();
  return {
    observe(capture: HandSceneCapture): boolean {
      const { seq, time, depth } = capture, { intrinsics, cameraPosition, cameraQuaternion } = capture.camera;
      if (!Number.isSafeInteger(seq) || seq < 0 || seq <= (sequences.get(capture.source ?? 'hands') ?? -1) || !Number.isFinite(time) || time <= previousTime
        || ![...intrinsics, ...cameraPosition, ...cameraQuaternion].every(Number.isFinite) || intrinsics[0] <= 0 || intrinsics[1] <= 0) return false;
      const rotation = new Quaternion(...cameraQuaternion);
      if (rotation.lengthSq() < .5) return false;
      let decoded: ReturnType<typeof decodeSensorDepth> | undefined;
      try { decoded = depth ? decodeSensorDepth(depth) : undefined; } catch { return false; }
      rotation.normalize(); sequences.set(capture.source ?? 'hands', seq); previousTime = time;
      camera = { position: [...cameraPosition], forward: new Vector3(0, 0, -1).applyQuaternion(rotation).toArray() as Vec3 };
      const last = path.at(-1);
      if (!last || Math.hypot(...cameraPosition.map((value, axis) => value - last[axis])) >= .003) {
        path.push([...cameraPosition]);
        if (path.length > HAND_SCENE_MAX_PATH) path.splice(0, path.length - HAND_SCENE_MAX_PATH);
      }
      if (depth && decoded) {
        // Uniformly sample the image to keep per-capture work bounded at about 800 rays.
        const stride = Math.max(1, Math.ceil(Math.sqrt(depth.width * depth.height / 800)));
        const [fx, fy, cx, cy] = intrinsics, origin = new Vector3(...cameraPosition);
        for (let y = 0; y < depth.height; y += stride) for (let x = 0; x < depth.width; x += stride) {
          const index = y * depth.width + x, range = decoded.metres[index];
          if (decoded.confidence[index] !== 2 || !Number.isFinite(range) || range < .15 || range > 6) continue;
          point.set(((x + .5) / depth.width - cx) * range / fx,
            -((y + .5) / depth.height - cy) * range / fy, -range).applyQuaternion(rotation).add(origin);
          points.push(point.toArray() as Vec3);
        }
        if (points.length > HAND_SCENE_MAX_POINTS) points.splice(0, points.length - HAND_SCENE_MAX_POINTS);
      }
      return true;
    },
    snapshot(): HandSceneSnapshot { return { points: [...points], path: [...path], camera }; },
    reset() { points = []; path = []; camera = undefined; sequences.clear(); previousTime = -1; },
  };
}
