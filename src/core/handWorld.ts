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

/** A fixed AR-world basis preserves hand motion when the floor-locked POV camera omits phone height. */
export function createHandWorldMapper(camera: CameraPose, view: MotionSample, scale: number, options: HandWorldOptions = {}) {
  const tripod = options.mount === 'tripod';
  const physicalOrigin = new Vector3(...camera.cameraPosition), virtualOrigin = new Vector3(...view.position);
  const viewHeading = tripod && options.bodyQuaternion ? gazeAngles(new Quaternion(...options.bodyQuaternion)).heading + Math.PI : gazeAngles(new Quaternion(...view.quaternion)).heading;
  const positionBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0),
    viewHeading - gazeAngles(new Quaternion(...camera.cameraQuaternion)).heading + (tripod ? options.cameraYaw ?? 0 : 0));
  const basis = tripod ? positionBasis : new Quaternion(...view.quaternion).multiply(new Quaternion(...camera.cameraQuaternion).invert()).normalize();
  if (tripod) {
    const [right, up, forward] = options.cameraOffset ?? [0, 0, 0];
    virtualOrigin.add(new Vector3(right, up, -forward).applyAxisAngle(new Vector3(0, 1, 0), viewHeading).multiplyScalar(scale));
  }
  const offsets = new Map<HandSnapshot['side'], Vector3>();
  return (targets: HandSnapshot[], currentCamera: CameraPose, currentView: MotionSample): HandSnapshot[] => {
    // Horizontal travel remains head-steered and uses the movement-speed slider. Hand reach uses body scale.
    const travel = new Vector3();
    if (!tripod) {
      const cameraInWorld = new Vector3(...currentCamera.cameraPosition).sub(physicalOrigin).applyQuaternion(positionBasis).multiplyScalar(scale).add(virtualOrigin);
      travel.copy(new Vector3(...currentView.position).sub(cameraInWorld)); travel.y = 0;
    }
    return targets.map(target => {
      let offset = offsets.get(target.side);
      if (!offset) {
        // Align the first observed reach to the virtual gaze while keeping subsequent world motion gravity-aligned.
        const reach = new Vector3(...target.target).sub(new Vector3(...currentCamera.cameraPosition));
        offset = tripod ? new Vector3() : reach.clone().applyQuaternion(basis).sub(reach.applyQuaternion(positionBasis)).multiplyScalar(scale);
        offsets.set(target.side, offset);
      }
      return { ...target,
        target: new Vector3(...target.target).sub(physicalOrigin).applyQuaternion(positionBasis).multiplyScalar(scale).add(virtualOrigin).add(travel).add(offset).toArray() as Vec3,
        ...(target.forearm ? { forearm: { ...target.forearm, direction: new Vector3(...target.forearm.direction).applyQuaternion(positionBasis).toArray() as Vec3 } } : {}),
        ...(target.articulation ? { articulation: { ...target.articulation,
          ...(target.articulation.palmQuaternion ? { palmQuaternion: basis.clone().multiply(new Quaternion(...target.articulation.palmQuaternion)).normalize().toArray() } : {}),
        } } : {}),
      };
    });
  };
}
