import { Matrix4, Quaternion, Vector3 } from 'three';
import { FINGERS, type FingerName } from './fingerRig';
import type { Vec3 } from './project';
import { handGeometry } from './handGeometry';

export interface HandArticulation {
  curls: Record<FingerName, [number, number, number]>;
  palmQuaternion?: [number, number, number, number];
}

export const FINGER_FLEXION_LIMITS: Record<FingerName, readonly [number, number, number]> = {
  thumb: [Math.PI * .4, Math.PI / 2, Math.PI / 2],
  index: [Math.PI / 2, Math.PI * .75, Math.PI / 2],
  middle: [Math.PI / 2, Math.PI * .75, Math.PI / 2],
  ring: [Math.PI / 2, Math.PI * .75, Math.PI / 2],
  pinky: [Math.PI / 2, Math.PI * .75, Math.PI / 2],
};
const CHAINS: Record<FingerName, readonly number[]> = {
  thumb: [0, 1, 2, 3, 4], index: [0, 5, 6, 7, 8], middle: [0, 9, 10, 11, 12],
  ring: [0, 13, 14, 15, 16], pinky: [0, 17, 18, 19, 20],
};

/** Relative landmark geometry gives joint flexion, never metric hand depth. The palm frame is camera-local. */
export function handArticulation(landmarks: Vec3[], intrinsics: readonly [number, number, number, number], side: 'Left' | 'Right' = 'Left', worldLandmarks?: Vec3[]): HandArticulation | undefined {
  const [fx, fy] = intrinsics;
  if (landmarks.length !== 21 || !Number.isFinite(fx) || !Number.isFinite(fy) || fx <= 0 || fy <= 0
    || landmarks.some(point => point.length !== 3 || point.some(value => !Number.isFinite(value)))
    || worldLandmarks && (worldLandmarks.length !== 21 || worldLandmarks.some(point => point.length !== 3 || point.some(value => !Number.isFinite(value))))) return undefined;
  const points = handGeometry(landmarks, intrinsics, worldLandmarks);
  if (points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z))) return undefined;
  const x = points[5].clone().sub(points[17]);
  if (!Number.isFinite(x.lengthSq()) || x.lengthSq() < 1e-12) return undefined;
  x.normalize();
  const y = points[9].clone().sub(points[0]); y.addScaledVector(x, -y.dot(x));
  if (!Number.isFinite(y.lengthSq()) || y.lengthSq() < 1e-12) return undefined;
  y.normalize();
  const z = new Vector3().crossVectors(x, y).normalize();
  const palmNormal = z.clone().multiplyScalar(side === 'Left' ? -1 : 1);
  const curls = {} as HandArticulation['curls'];
  for (const finger of FINGERS) {
    const chain = CHAINS[finger], segments = chain.slice(1).map((index, segment) => points[index].clone().sub(points[chain[segment]]));
    if (segments.some(segment => !Number.isFinite(segment.lengthSq()) || segment.lengthSq() < 1e-12)) return undefined;
    const ray = segments[0].clone().addScaledVector(palmNormal, -segments[0].dot(palmNormal));
    if (ray.lengthSq() < 1e-12) return undefined;
    ray.normalize();
    // Project into the finger's bend plane so spreading and backward extension do not close a grip.
    const angles = segments.map(segment => Math.atan2(segment.dot(palmNormal), segment.dot(ray)));
    curls[finger] = [0, 1, 2].map(joint => {
      const delta = angles[joint + 1] - angles[joint];
      return Math.max(0, Math.min(FINGER_FLEXION_LIMITS[finger][joint], Math.atan2(Math.sin(delta), Math.cos(delta))));
    }) as [number, number, number];
  }
  const palmQuaternion = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z)).normalize().toArray() as HandArticulation['palmQuaternion'];
  return { curls, palmQuaternion };
}
