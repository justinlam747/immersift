import { Quaternion, Vector3 } from 'three';
import type { BodyPoseObservation } from '../../src/core/bodyPose';
import type { Vec3 } from '../../src/core/project';

/** Asymmetric arm reach, a bent left knee and distinct foot directions in model coordinates. */
export function bodyPoseFixture(rotation = new Quaternion()): BodyPoseObservation {
  const points: Vec3[] = Array.from({ length: 33 }, () => [0, .88, .06]);
  const set = (index: number, value: Vec3) => { points[index] = value; };
  set(0, [0, .86, .13]); set(2, [.04, .90, .08]); set(5, [-.04, .90, .08]);
  set(7, [.085, .875, .025]); set(8, [-.085, .875, .025]);
  set(9, [.028, .825, .09]); set(10, [-.028, .825, .09]);
  set(11, [.23, .55, 0]); set(12, [-.23, .55, 0]);
  set(13, [.55, .65, .05]); set(15, [.72, .98, .20]);
  set(17, [.73, 1.05, .24]); set(19, [.76, 1.07, .22]); set(21, [.79, 1.01, .22]);
  set(14, [-.38, .24, .15]); set(16, [-.10, .10, .40]);
  set(18, [-.07, .08, .48]); set(20, [-.04, .10, .48]); set(22, [-.02, .14, .45]);
  set(23, [.12, 0, 0]); set(24, [-.12, 0, 0]);
  set(25, [.13, -.40, .20]); set(27, [.13, -.62, -.08]);
  set(26, [-.12, -.43, 0]); set(28, [-.12, -.87, 0]);
  set(29, [.13, -.69, -.14]); set(31, [.13, -.60, .16]);
  set(30, [-.12, -.88, -.08]); set(32, [-.12, -.88, .18]);
  const transformed = points.map(point => new Vector3(...point).applyQuaternion(rotation));
  return { key: 'body-1', time: 1, inferenceMs: 12,
    worldLandmarks: transformed.map(point => ({ x: point.x, y: -point.y, z: -point.z, visibility: .95 })),
    landmarks: transformed.map(point => ({ x: .5 + point.x * .30, y: .4 - point.y * .30, z: -point.z, visibility: .95 })) };
}
