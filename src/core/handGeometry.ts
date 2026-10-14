import { Vector3 } from 'three';
import type { Vec3 } from './project';

/** MediaPipe coordinates are right/down, with negative z toward the camera. */
export function handGeometry(landmarks: Vec3[], intrinsics: readonly [number, number, number, number], worldLandmarks?: Vec3[]) {
  return worldLandmarks?.length === 21
    ? worldLandmarks.map(([x, y, z]) => new Vector3(x, -y, -z))
    : landmarks.map(([x, y, z]) => new Vector3(x / intrinsics[0], -y / intrinsics[1], -z / intrinsics[0]));
}

/** Palm width divided by wrist range, with a geometry-fit quality independent of handedness certainty. */
export function palmProjection(landmarks: Vec3[], intrinsics: readonly [number, number, number, number], worldLandmarks?: Vec3[]): { span: number; quality: number; width?: number } | undefined {
  const wrist = landmarks[0], [fx, fy, cx, cy] = intrinsics;
  if (!wrist || !intrinsics.every(Number.isFinite) || fx <= 0 || fy <= 0) return;
  if (worldLandmarks?.length === 21) {
    const anchors = [5, 9, 13, 17], origin = worldLandmarks[0];
    if ([0, ...anchors].some(index => !worldLandmarks[index]?.every(Number.isFinite) || !landmarks[index]?.every(Number.isFinite))) return;
    const width = new Vector3(...worldLandmarks[5]).distanceTo(new Vector3(...worldLandmarks[17]));
    if (width < .025 || width > .2) return;
    const rayX = (wrist[0] - cx) / fx, rayY = (wrist[1] - cy) / fy;
    let numerator = 0, denominator = 0, geometryEnergy = 0;
    const equations = anchors.map(index => {
      const point = worldLandmarks[index], image = landmarks[index];
      const x = (image[0] - cx) / fx, y = (image[1] - cy) / fy;
      const dx = point[0] - origin[0], dy = point[1] - origin[1], dz = point[2] - origin[2];
      // Perspective: D * (imageRay - wristRay) = relativeXY - imageRay * relativeZ.
      // Using all palm bases retains a useful long axis when the width turns edge-on.
      const a = [x - rayX, y - rayY], b = [dx - x * dz, dy - y * dz];
      numerator += a[0] * b[0] + a[1] * b[1]; denominator += a[0] ** 2 + a[1] ** 2;
      geometryEnergy += dx ** 2 + dy ** 2 + dz ** 2;
      return { a, b };
    });
    if (denominator < .005 ** 2) return;
    const depth = numerator / denominator;
    if (!Number.isFinite(depth) || depth <= 0 || denominator * depth ** 2 < geometryEnergy * .04) return;
    const residual = Math.sqrt(equations.reduce((sum, { a, b }) => sum + (b[0] - depth * a[0]) ** 2 + (b[1] - depth * a[1]) ** 2, 0) / Math.max(1e-12, geometryEnergy));
    // An inconsistent 2D/3D palm cannot correct reach. Keep the prior range until geometry returns.
    if (residual > .2) return;
    return { span: width / (depth * Math.hypot(rayX, rayY, 1)), quality: .95 * (1 - residual), width };
  }
  // Legacy image-only observations have no metric relative geometry for a perspective fit.
  const span = imagePalmSpan(landmarks, intrinsics);
  return span === undefined ? undefined : { span, quality: .8 };
}

/** Correct palm size for perspective and foreshortening; return no depth evidence for a degenerate fit. */
export function palmSpan(landmarks: Vec3[], intrinsics: readonly [number, number, number, number], worldLandmarks?: Vec3[]): number | undefined {
  return palmProjection(landmarks, intrinsics, worldLandmarks)?.span;
}

function imagePalmSpan(landmarks: Vec3[], intrinsics: readonly [number, number, number, number]): number | undefined {
  const a = landmarks[5], b = landmarks[17], [fx, fy, cx, cy] = intrinsics;
  if (!a || !b) return;
  const width = new Vector3((a[0] - b[0]) / fx, (b[1] - a[1]) / fy, (b[2] - a[2]) / fx);
  const projection = Math.hypot(width.x, width.y), length = width.length();
  if (length < 1e-6 || projection / length < .35) return;
  const span = Math.hypot((a[0] - b[0]) / fx, (a[1] - b[1]) / fy);
  const wrist = landmarks[0];
  // Width measures axial depth; calibration distances and the normalized wrist ray use radial range.
  const rayLength = Math.hypot((wrist[0] - cx) / fx, (wrist[1] - cy) / fy, 1);
  return span >= .005 ? span * length / projection / rayLength : undefined;
}
