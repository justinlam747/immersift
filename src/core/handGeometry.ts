import { Vector3 } from 'three';
import type { Vec3 } from './project';

/** MediaPipe coordinates are right/down, with negative z toward the camera. */
export function handGeometry(landmarks: Vec3[], intrinsics: readonly [number, number, number, number], worldLandmarks?: Vec3[]) {
  return worldLandmarks?.length === 21
    ? worldLandmarks.map(([x, y, z]) => new Vector3(x, -y, -z))
    : landmarks.map(([x, y, z]) => new Vector3(x / intrinsics[0], -y / intrinsics[1], -z / intrinsics[0]));
}

/** Correct apparent palm width for foreshortening; edge-on palms cannot give reliable depth. */
export function palmSpan(landmarks: Vec3[], intrinsics: readonly [number, number, number, number], worldLandmarks?: Vec3[]): number | undefined {
  const a = landmarks[5], b = landmarks[17], [fx, fy, cx, cy] = intrinsics;
  const wa = worldLandmarks?.[5], wb = worldLandmarks?.[17];
  const width = wa && wb ? new Vector3(wa[0] - wb[0], wb[1] - wa[1], wb[2] - wa[2])
    : new Vector3((a[0] - b[0]) / fx, (b[1] - a[1]) / fy, (b[2] - a[2]) / fx);
  const projection = Math.hypot(width.x, width.y), length = width.length();
  if (length < 1e-6 || projection / length < .35) return;
  const span = Math.hypot((a[0] - b[0]) / fx, (a[1] - b[1]) / fy);
  const wrist = landmarks[0];
  // Width measures axial depth; calibration distances and the normalized wrist ray use radial range.
  const rayLength = Math.hypot((wrist[0] - cx) / fx, (wrist[1] - cy) / fy, 1);
  return span >= .005 ? span * length / projection / rayLength : undefined;
}
