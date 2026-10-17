import { Bone, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { validBodyPoseObservation, visibleBodyLandmark, type BodyPoseObservation } from '../core/bodyPose';

interface JointFrame { bone: Bone; orientation: Quaternion; direction?: Vector3 }
const children: Record<string, string> = {
  neck: 'head', 'arm.L': 'forearm.L', 'forearm.L': 'hand.L', 'arm.R': 'forearm.R', 'forearm.R': 'hand.R',
  'thigh.L': 'shin.L', 'shin.L': 'foot.L', 'thigh.R': 'shin.R', 'shin.R': 'foot.R',
};
const MIN_DIRECTION_LENGTH = 1e-5;

function unit(value: Vector3): Vector3 | undefined {
  const length = value.length();
  return Number.isFinite(length) && length > MIN_DIRECTION_LENGTH ? value.divideScalar(length) : undefined;
}

function bodyFrame(side: Vector3, up: Vector3): Quaternion | undefined {
  const y = unit(up.clone());
  if (!y) return;
  const x = unit(side.clone().addScaledVector(y, -side.dot(y)));
  if (!x) return;
  const z = new Vector3().crossVectors(x, y).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z)).normalize();
}

/** Cache imported bind axes in model coordinates before authored or tracked poses are applied.
 * World landmarks supply relative orientation, never a measured scene position or body scale.
 */
export function createBodyRetargeter(root: Object3D, bones: ReadonlyMap<string, Bone>) {
  root.updateMatrixWorld(true);
  const position = (bone: Bone) => root.worldToLocal(bone.getWorldPosition(new Vector3()));
  // Matrix decomposition adds shear to world quaternions under nonuniform root scale.
  // Compose only the rotations below the model root so placement and scale cannot alter a portable pose.
  const orientationInModel = (object: Object3D) => {
    const orientation = new Quaternion();
    for (let current: Object3D | null = object; current && current !== root; current = current.parent) orientation.premultiply(current.quaternion);
    return orientation.normalize();
  };
  const frames = new Map<string, JointFrame>();
  for (const [id, bone] of bones) {
    if (id.startsWith('finger.')) continue;
    const child = bones.get(children[id])
      ?? (id.startsWith('hand.') ? bones.get(`finger.middle.1.${id.at(-1)}`) : undefined)
      ?? (id.startsWith('foot.') || id.startsWith('hand.') ? bone.children.find(value => value instanceof Bone) as Bone | undefined : undefined);
    frames.set(id, { bone, orientation: orientationInModel(bone),
      direction: child ? unit(position(child).sub(position(bone))) : undefined });
  }
  const hips = bones.get('hips'), neck = bones.get('neck');
  const leftHip = bones.get('thigh.L'), rightHip = bones.get('thigh.R');
  const leftArm = bones.get('arm.L'), rightArm = bones.get('arm.R');
  const neutralUp = hips && neck ? position(neck).sub(position(hips)) : undefined;
  const neutralHipSide = leftHip && rightHip ? position(leftHip).sub(position(rightHip)) : undefined;
  const neutralShoulderSide = leftArm && rightArm ? position(leftArm).sub(position(rightArm)) : undefined;
  const pelvisBasis = neutralUp && neutralHipSide ? bodyFrame(neutralHipSide, neutralUp) : undefined;
  const chestBasis = neutralUp && neutralShoulderSide ? bodyFrame(neutralShoulderSide, neutralUp) : undefined;
  const neutralHeading = neutralHipSide ? Math.atan2(-neutralHipSide.z, neutralHipSide.x) : 0;

  return {
    apply(observation: BodyPoseObservation, options: { allowUpperBody?: boolean } = {}): string[] | undefined {
      if (!validBodyPoseObservation(observation) || !pelvisBasis || !chestBasis
        || ![11, 12].every(index => visibleBodyLandmark(observation, index))) return;
      const observed = (...indices: number[]) => indices.every(index => visibleBodyLandmark(observation, index));
      // MediaPipe uses right/down with negative z toward the camera; the scene uses up and +z forward.
      const points = observation.worldLandmarks.map(point => new Vector3(point.x, -point.y, -point.z));
      const midpoint = (a: number, b: number) => points[a].clone().add(points[b]).multiplyScalar(.5);
      const shoulderSide = points[11].clone().sub(points[12]);
      let chest: Quaternion | undefined, hipsDelta: Quaternion | undefined;
      if (observed(23, 24)) {
        const torsoUp = midpoint(11, 12).sub(midpoint(23, 24)), hipSide = points[23].clone().sub(points[24]);
        const pelvis = bodyFrame(hipSide, torsoUp); chest = bodyFrame(shoulderSide, torsoUp);
        if (!pelvis || !chest || hipSide.x * hipSide.x + hipSide.z * hipSide.z < MIN_DIRECTION_LENGTH ** 2) return;
        const pelvisDelta = pelvis.multiply(pelvisBasis.clone().invert());
        const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.atan2(-hipSide.z, hipSide.x) - neutralHeading);
        // Pelvis follows the observed heading; distribute torso lean between the pelvis and chest.
        const lean = pelvisDelta.clone().multiply(yaw.clone().invert());
        hipsDelta = new Quaternion().slerp(lean, .4).multiply(yaw);
      } else if (options.allowUpperBody) {
        // Cropped hips cannot supply lean or leg geometry. Use upright shoulder heading only.
        chest = bodyFrame(shoulderSide, neutralUp!);
      }
      if (!chest) return;
      const chestDelta = chest.multiply(chestBasis.clone().invert());
      const changed: string[] = [];
      const orient = (id: string, orientation: Quaternion) => {
        const frame = frames.get(id);
        if (!frame?.bone.parent) return;
        frame.bone.quaternion.copy(orientationInModel(frame.bone.parent).invert().multiply(orientation)).normalize();
        changed.push(id);
      };
      const aim = (id: string, start: Vector3, end: Vector3, delta: Quaternion) => {
        const frame = frames.get(id), desired = unit(end.clone().sub(start));
        if (!frame?.direction || !desired) return;
        const neutral = frame.direction.clone().applyQuaternion(delta);
        const swing = new Quaternion().setFromUnitVectors(neutral, desired);
        orient(id, swing.multiply(delta).multiply(frame.orientation));
      };
      if (hipsDelta) orient('hips', hipsDelta.clone().multiply(frames.get('hips')!.orientation));
      orient('chest', chestDelta.clone().multiply(frames.get('chest')!.orientation));
      if (observed(7, 8)) aim('neck', midpoint(11, 12), midpoint(7, 8), chestDelta);
      if (observed(2, 5, 7, 8, 9, 10)) {
        const face = bodyFrame(points[7].clone().sub(points[8]), midpoint(2, 5).sub(midpoint(9, 10)));
        if (face) orient('head', face.multiply(chestBasis.clone().invert()).multiply(frames.get('head')!.orientation));
      }
      for (const [side, shoulder, elbow, wrist, pinky, index, hip, knee, ankle, toe] of [
        ['L', 11, 13, 15, 17, 19, 23, 25, 27, 31],
        ['R', 12, 14, 16, 18, 20, 24, 26, 28, 32],
      ] as const) {
        if (observed(shoulder, elbow)) aim(`arm.${side}`, points[shoulder], points[elbow], chestDelta);
        if (observed(elbow, wrist)) aim(`forearm.${side}`, points[elbow], points[wrist], chestDelta);
        if (observed(wrist, pinky, index)) aim(`hand.${side}`, points[wrist], midpoint(pinky, index), chestDelta);
        if (hipsDelta && observed(hip, knee)) aim(`thigh.${side}`, points[hip], points[knee], hipsDelta);
        if (hipsDelta && observed(knee, ankle)) aim(`shin.${side}`, points[knee], points[ankle], hipsDelta);
        if (hipsDelta && observed(ankle, toe)) aim(`foot.${side}`, points[ankle], points[toe], hipsDelta);
      }
      root.updateMatrixWorld(true);
      return changed;
    },
  };
}
