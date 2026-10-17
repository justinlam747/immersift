import { Quaternion, Vector3 } from 'three';
import type { MotionSample } from './phoneMotion';
import type { PhoneHands, HandSnapshot } from './phoneHands';
import type { Vec3 } from './project';
import { gazeAngles } from './phoneLook';

type CameraPose = Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion'>;
export interface HandWorldOptions {
  mount?: 'head' | 'tripod';
  /** Camera position along the performer's right/up/forward axes from the eye reference, in meters. */
  cameraOffset?: Vec3;
  /** Initial camera heading relative to the body; π faces the performer. */
  cameraYaw?: number;
  bodyQuaternion?: [number, number, number, number];
}

/** Share one camera-to-eye frame for wrist position, palm orientation, and forearm direction. */
export function createHandWorldMapper(camera: CameraPose, view: MotionSample, scale: number, options: HandWorldOptions = {}) {
  const tripod = options.mount === 'tripod';
  const physicalOrigin = new Vector3(...camera.cameraPosition), virtualOrigin = new Vector3(...view.position);
  const viewHeading = tripod && options.bodyQuaternion ? gazeAngles(new Quaternion(...options.bodyQuaternion)).heading + Math.PI : gazeAngles(new Quaternion(...view.quaternion)).heading;
  const headingBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0),
    viewHeading - gazeAngles(new Quaternion(...camera.cameraQuaternion)).heading + (tripod ? options.cameraYaw ?? 0 : 0));
  const referenceBasis = tripod ? headingBasis : new Quaternion(...view.quaternion).multiply(new Quaternion(...camera.cameraQuaternion).invert()).normalize();
  if (tripod) {
    const [right, up, forward] = options.cameraOffset ?? [0, 0, 0];
    virtualOrigin.add(new Vector3(right, up, -forward).applyAxisAngle(new Vector3(0, 1, 0), viewHeading).multiplyScalar(scale));
  }
  return (targets: HandSnapshot[], currentCamera: CameraPose, currentView: MotionSample): HandSnapshot[] => {
    // World reconstruction stays in AR space. Correct it into the current eye frame only at retargeting,
    // so reduced head response cannot change which side of a palm the humanoid sees.
    const basis = tripod ? referenceBasis : new Quaternion(...currentView.quaternion)
      .multiply(new Quaternion(...currentCamera.cameraQuaternion).invert()).normalize();
    const sourceOrigin = tripod ? physicalOrigin : new Vector3(...currentCamera.cameraPosition);
    const mappedOrigin = virtualOrigin.clone();
    const travel = new Vector3();
    if (!tripod) {
      const cameraInWorld = new Vector3(...currentCamera.cameraPosition).sub(physicalOrigin).applyQuaternion(referenceBasis).multiplyScalar(scale).add(virtualOrigin);
      travel.copy(new Vector3(...currentView.position).sub(cameraInWorld)); travel.y = 0;
      // The character's floor-locked eye omits phone height; retain that measured height in the reach.
      // Horizontal travel remains head-steered and uses the movement-speed slider; reach uses body scale.
      mappedOrigin.copy(cameraInWorld).add(travel);
      mappedOrigin.y += currentView.position[1] - virtualOrigin.y;
    }
    return targets.map(target => {
      return { ...target,
        target: new Vector3(...target.target).sub(sourceOrigin).applyQuaternion(basis).multiplyScalar(scale).add(mappedOrigin).toArray() as Vec3,
        ...(target.forearm ? { forearm: { ...target.forearm, direction: new Vector3(...target.forearm.direction).applyQuaternion(basis).toArray() as Vec3 } } : {}),
        ...(target.articulation ? { articulation: { ...target.articulation,
          ...(target.articulation.palmQuaternion ? { palmQuaternion: basis.clone().multiply(new Quaternion(...target.articulation.palmQuaternion)).normalize().toArray() } : {}),
        } } : {}),
      };
    });
  };
}
