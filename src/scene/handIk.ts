import { Quaternion, Vector3 } from 'three';
import { toQuaternion, fromQuaternion, type Vec3 } from '../core/project';
import type { HandSnapshot } from '../core/phoneHands';
import type { Mannequin } from './mannequin';
import type { PovSample } from '../core/phonePov';

export function elbowTarget(shoulder: Vector3, target: Vector3, upper: number, lower: number, pole: Vector3) {
  const direction = target.clone().sub(shoulder);
  const distance = Math.max(Math.abs(upper - lower) + .001, Math.min(upper + lower - .001, direction.length()));
  if (direction.lengthSq() < 1e-8) direction.set(0, -1, 0); else direction.normalize();
  const along = (upper * upper + distance * distance - lower * lower) / (2 * distance);
  const bend = pole.clone().addScaledVector(direction, -pole.dot(direction));
  if (bend.lengthSq() < 1e-6) bend.set(0, 0, 1).addScaledVector(direction, -direction.z);
  if (bend.lengthSq() < 1e-6) bend.set(1, 0, 0);
  bend.normalize();
  return { elbow: shoulder.clone().addScaledVector(direction, along).addScaledVector(bend, Math.sqrt(Math.max(0, upper * upper - along * along))),
    wrist: shoulder.clone().addScaledVector(direction, distance) };
}
/** Solve against the loaded rig, then read back through its editor joint adapters. */
export function applyHandIk(model: Mannequin, performance: PovSample & { scale: Vec3 }, targets: HandSnapshot[]) {
  const joints = { ...performance.joints! };
  model.root.position.fromArray(performance.position); model.root.quaternion.fromArray(performance.quaternion); model.root.scale.fromArray(performance.scale);
  for (const [id, rotation] of Object.entries(joints)) model.setJointPose(id, rotation);
  model.setHipsOffset(performance.hipsOffset ?? [0, 0, 0]); model.root.updateMatrixWorld(true);
  for (const target of targets) {
    if (target.weight < .001) continue;
    const side = target.side === 'Left' ? 'L' : 'R';
    const upper = model.bones.get(`arm.${side}`)!, lower = model.bones.get(`forearm.${side}`)!, hand = model.bones.get(`hand.${side}`)!;
    const shoulder = upper.getWorldPosition(new Vector3()), elbow = lower.getWorldPosition(new Vector3()), wrist = hand.getWorldPosition(new Vector3());
    const pole = new Vector3(side === 'L' ? .6 : -.6, -1, -.15).applyQuaternion(model.root.quaternion);
    const reach = elbowTarget(shoulder, new Vector3(...target.target), shoulder.distanceTo(elbow), elbow.distanceTo(wrist), pole);
    const aim = (bone: typeof upper, child: typeof lower, goal: Vector3) => {
      const origin = bone.getWorldPosition(new Vector3());
      const current = child.getWorldPosition(new Vector3()).sub(origin).normalize();
      const desired = goal.clone().sub(origin).normalize();
      const world = new Quaternion().setFromUnitVectors(current, desired).multiply(bone.getWorldQuaternion(new Quaternion()));
      bone.quaternion.copy(bone.parent!.getWorldQuaternion(new Quaternion()).invert().multiply(world)); bone.updateMatrixWorld(true);
    };
    aim(upper, lower, reach.elbow); aim(lower, hand, reach.wrist);
    for (const id of [`arm.${side}`, `forearm.${side}`]) {
      joints[id] = fromQuaternion(toQuaternion(joints[id]).slerp(toQuaternion(model.readJointPose(id)), target.weight));
      model.setJointPose(id, joints[id]);
    }
    model.root.updateMatrixWorld(true);
    if (target.articulation) {
      const changed = model.handRetarget.apply(side, target.articulation);
      const solved = changed.map(id => [id, model.readJointPose(id)] as const);
      for (const [id, rotation] of solved) {
        joints[id] = fromQuaternion(toQuaternion(joints[id] ?? [0, 0, 0]).slerp(toQuaternion(rotation), target.weight));
        model.setJointPose(id, joints[id]);
      }
      model.root.updateMatrixWorld(true);
    }
  }
  return joints;
}
