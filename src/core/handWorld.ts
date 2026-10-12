import { Quaternion, Vector3 } from 'three';
import type { MotionSample } from './phoneMotion';
import type { PhoneHands, HandSnapshot } from './phoneHands';
import type { Vec3 } from './project';
import { gazeAngles } from './phoneLook';

type CameraPose = Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion'>;

/** A fixed AR-world basis preserves hand motion when the floor-locked POV camera omits phone height. */
export function createHandWorldMapper(camera: CameraPose, view: MotionSample, scale: number) {
  const physicalOrigin = new Vector3(...camera.cameraPosition), virtualOrigin = new Vector3(...view.position);
  const basis = new Quaternion(...view.quaternion).multiply(new Quaternion(...camera.cameraQuaternion).invert()).normalize();
  const positionBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0),
    gazeAngles(new Quaternion(...view.quaternion)).heading - gazeAngles(new Quaternion(...camera.cameraQuaternion)).heading);
  const offsets = new Map<HandSnapshot['side'], Vector3>();
  return (targets: HandSnapshot[], currentCamera: CameraPose, currentView: MotionSample): HandSnapshot[] => {
    const cameraInWorld = new Vector3(...currentCamera.cameraPosition).sub(physicalOrigin).applyQuaternion(positionBasis).multiplyScalar(scale).add(virtualOrigin);
    // Horizontal travel remains head-steered and uses the movement-speed slider. Hand reach uses body scale.
    const travel = new Vector3(...currentView.position).sub(cameraInWorld); travel.y = 0;
    return targets.map(target => {
      let offset = offsets.get(target.side);
      if (!offset) {
        // Align the first observed reach to the virtual gaze while keeping subsequent world motion gravity-aligned.
        const reach = new Vector3(...target.target).sub(new Vector3(...currentCamera.cameraPosition));
        offset = reach.clone().applyQuaternion(basis).sub(reach.applyQuaternion(positionBasis)).multiplyScalar(scale);
        offsets.set(target.side, offset);
      }
      return { ...target,
        target: new Vector3(...target.target).sub(physicalOrigin).applyQuaternion(positionBasis).multiplyScalar(scale).add(virtualOrigin).add(travel).add(offset).toArray() as Vec3,
        ...(target.articulation ? { articulation: { ...target.articulation,
          ...(target.articulation.palmQuaternion ? { palmQuaternion: basis.clone().multiply(new Quaternion(...target.articulation.palmQuaternion)).normalize().toArray() } : {}),
        } } : {}),
      };
    });
  };
}
