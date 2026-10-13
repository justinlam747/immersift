import { Quaternion, Vector3 } from 'three';
import { toQuaternion, fromQuaternion, type Vec3 } from '../core/project';
import type { HandSnapshot } from '../core/phoneHands';
import type { Mannequin } from './mannequin';
import type { PovSample } from '../core/phonePov';

const armHistory = new WeakMap<Mannequin, { time: number; poles: Map<string, Vector3> }>();

/** Preserve the bend plane through a nearly straight arm or a target crossing the preferred pole. */
export function continuousElbowPole(direction: Vector3, preferred: Vector3, previous?: Vector3, dt = 1 / 30) {
  const axis = direction.clone().normalize();
  const desired = preferred.clone().addScaledVector(axis, -preferred.dot(axis));
  const before = previous?.clone().addScaledVector(axis, -previous.dot(axis));
  if (!before || before.lengthSq() < 1e-6) return desired.lengthSq() > 1e-6 ? desired.normalize() : new Vector3(0, 0, 1);
  before.normalize();
  if (desired.lengthSq() < .04 * preferred.lengthSq()) return before;
  desired.normalize();
  // A bounded angular step avoids the 180-degree flip produced by a linear blend through zero.
  const turn = new Quaternion().setFromUnitVectors(before, desired);
  const angle = new Quaternion().angleTo(turn), step = Math.min(1, Math.max(0, dt) * 4 / Math.max(1e-6, angle));
  return before.applyQuaternion(new Quaternion().slerp(turn, step)).normalize();
}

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
  let history = armHistory.get(model);
  if (!history || performance.time < history.time || performance.time - history.time > .35) {
    history = { time: performance.time, poles: new Map() }; armHistory.set(model, history);
  }
  const dt = Math.max(0, Math.min(.1, performance.time - history.time)); history.time = performance.time;
  const joints = { ...performance.joints! };
  model.root.position.fromArray(performance.position); model.root.quaternion.fromArray(performance.quaternion); model.root.scale.fromArray(performance.scale);
  for (const [id, rotation] of Object.entries(joints)) model.setJointPose(id, rotation);
  model.setHipsOffset(performance.hipsOffset ?? [0, 0, 0]); model.root.updateMatrixWorld(true);
  for (const target of targets) {
    if (target.weight < .001) continue;
    const side = target.side === 'Left' ? 'L' : 'R';
    const upper = model.bones.get(`arm.${side}`)!, lower = model.bones.get(`forearm.${side}`)!, hand = model.bones.get(`hand.${side}`)!;
    const shoulder = upper.getWorldPosition(new Vector3()), elbow = lower.getWorldPosition(new Vector3()), wrist = hand.getWorldPosition(new Vector3());
    const preferred = new Vector3(side === 'L' ? .6 : -.6, -1, -.15).applyQuaternion(model.root.quaternion);
    // A visible elbow supplies only an image-plane bend cue; it does not measure hidden forearm depth.
    if (target.forearm) preferred.normalize().lerp(new Vector3(...target.forearm.direction), Math.min(.45, target.forearm.confidence * .45));
    const previous = history.poles.get(side)?.clone().applyQuaternion(model.root.quaternion);
    const pole = continuousElbowPole(new Vector3(...target.target).sub(shoulder), preferred, previous, dt);
    history.poles.set(side, pole.clone().applyQuaternion(model.root.quaternion.clone().invert()));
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
