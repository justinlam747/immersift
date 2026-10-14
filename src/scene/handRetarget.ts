import { Bone, Matrix4, Quaternion, Vector3 } from 'three';
import { FINGERS, type FingerName } from '../core/fingerRig';
import type { HandArticulation } from '../core/handPose';
import { constrainWristSwing } from '../core/handConstraints';

interface FingerFrame { finger: FingerName; id: string; bone: Bone; open: Quaternion; hinge: Vector3; axis: Vector3; index: number }
interface HandFrame { hand: Bone; neutral: Quaternion; inverseBasis?: Quaternion; fingers: FingerFrame[] }

/** Cache geometry in the neutral rig before authored poses or live tracking change its bones. */
export function createHandRetargeter(bones: ReadonlyMap<string, Bone>) {
  const frames = new Map<'L' | 'R', HandFrame>();
  for (const side of ['L', 'R'] as const) {
    const hand = bones.get(`hand.${side}`);
    if (!hand) continue;
    const wrist = hand.getWorldPosition(new Vector3());
    const roots = ['index', 'middle', 'ring', 'pinky'].map(finger => bones.get(`finger.${finger}.1.${side}`)).filter((bone): bone is Bone => !!bone);
    let inverseBasis: Quaternion | undefined, palmNormal: Vector3 | undefined;
    if (roots.length >= 2) {
      const across = roots[0].getWorldPosition(new Vector3()).sub(roots.at(-1)!.getWorldPosition(new Vector3()));
      const forward = (bones.get(`finger.middle.1.${side}`) ?? roots[0]).getWorldPosition(new Vector3()).sub(wrist);
      if (across.lengthSq() >= 1e-10 && forward.lengthSq() >= 1e-10) {
        across.normalize(); forward.addScaledVector(across, -forward.dot(across));
        if (forward.lengthSq() >= 1e-10) {
          forward.normalize();
          const normal = new Vector3().crossVectors(across, forward).normalize();
          const basis = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(across, forward, normal));
          inverseBasis = hand.getWorldQuaternion(new Quaternion()).invert().multiply(basis).invert();
          palmNormal = normal.multiplyScalar(side === 'L' ? -1 : 1);
        }
      }
    }
    const fingers: FingerFrame[] = [];
    for (const finger of FINGERS) {
      const chain = [1, 2, 3].map(segment => bones.get(`finger.${finger}.${segment}.${side}`));
      if (chain.some(bone => !bone)) continue;
      const ray = chain[0]!.getWorldPosition(new Vector3()).sub(wrist);
      if (ray.lengthSq() < 1e-10) continue;
      ray.normalize();
      // A single available chain can retain curl even when a reliable palm frame is unavailable.
      const reference = palmNormal ?? chain[1]!.getWorldPosition(new Vector3()).sub(chain[0]!.getWorldPosition(new Vector3()));
      const hinge = new Vector3().crossVectors(ray, reference);
      if (hinge.lengthSq() < 1e-10) {
        const fallback = new Vector3(0, 0, side === 'L' ? -1 : 1).applyQuaternion(hand.getWorldQuaternion(new Quaternion()));
        hinge.crossVectors(ray, fallback);
        if (hinge.lengthSq() < 1e-10) hinge.crossVectors(ray, new Vector3(1, 0, 0));
      }
      if (hinge.lengthSq() < 1e-10) continue;
      hinge.normalize();
      const originals = chain.map(bone => bone!.quaternion.clone());
      const cached: FingerFrame[] = [];
      for (let segment = 0; segment < chain.length; segment++) {
        const bone = chain[segment]!;
        // Terminal joints have no tip bone; retain the chain's native longitudinal axis.
        const world = bone.getWorldQuaternion(new Quaternion());
        const child = chain[segment + 1];
        const axis = child ? child.getWorldPosition(new Vector3()).sub(bone.getWorldPosition(new Vector3())).applyQuaternion(world.clone().invert()) : bone.position.clone();
        if (axis.lengthSq() < 1e-10 || !bone.parent) break;
        axis.normalize();
        const direction = axis.clone().applyQuaternion(world);
        world.premultiply(new Quaternion().setFromUnitVectors(direction, ray));
        const open = bone.parent.getWorldQuaternion(new Quaternion()).invert().multiply(world);
        bone.quaternion.copy(open); bone.updateMatrixWorld(true);
        cached.push({ finger, id: `finger.${finger}.${segment + 1}.${side}`, bone, open,
          hinge: hinge.clone().applyQuaternion(world.clone().invert()), axis, index: segment });
      }
      chain.forEach((bone, segment) => bone!.quaternion.copy(originals[segment]));
      chain[0]!.updateMatrixWorld(true);
      if (cached.length === 3) fingers.push(...cached);
    }
    frames.set(side, { hand, neutral: hand.quaternion.clone(), inverseBasis, fingers });
  }
  return {
    apply(side: 'L' | 'R', pose: HandArticulation, constrainWrist = false): string[] {
      const frame = frames.get(side);
      if (!frame) return [];
      const changed: string[] = [];
      if (pose.palmQuaternion && frame.inverseBasis && frame.hand.parent) {
        const world = new Quaternion(...pose.palmQuaternion).multiply(frame.inverseBasis);
        frame.hand.quaternion.copy(frame.hand.parent.getWorldQuaternion(new Quaternion()).invert().multiply(world));
        if (constrainWrist) {
          const axis = new Vector3(0, 1, 0).applyQuaternion(frame.inverseBasis.clone().invert()).normalize();
          frame.hand.quaternion.copy(frame.neutral.clone().multiply(constrainWristSwing(frame.neutral.clone().invert().multiply(frame.hand.quaternion), axis)));
        }
        changed.push(`hand.${side}`);
      }
      const palm = frame.inverseBasis && frame.hand.getWorldQuaternion(new Quaternion()).multiply(frame.inverseBasis.clone().invert());
      const thumbDirection = pose.thumbDirection && palm ? new Vector3(...pose.thumbDirection).applyQuaternion(palm).normalize() : undefined;
      const thumbHinge = thumbDirection && palm ? new Vector3().crossVectors(thumbDirection,
        new Vector3(0, 0, side === 'L' ? -1 : 1).applyQuaternion(palm)).normalize() : undefined;
      for (const joint of frame.fingers) {
        if (pose.trackedFingers && !pose.trackedFingers.includes(joint.finger)) continue;
        joint.bone.quaternion.copy(joint.open);
        if (joint.finger === 'thumb' && thumbDirection && thumbHinge && thumbHinge.lengthSq() > .5) {
          joint.bone.updateWorldMatrix(true, false);
          const world = joint.bone.getWorldQuaternion(new Quaternion());
          if (joint.index === 0 && joint.bone.parent) {
            world.premultiply(new Quaternion().setFromUnitVectors(joint.axis.clone().applyQuaternion(world).normalize(), thumbDirection));
            joint.bone.quaternion.copy(joint.bone.parent.getWorldQuaternion(new Quaternion()).invert().multiply(world));
          } else {
            const hinge = thumbHinge.clone().applyQuaternion(world.invert());
            joint.bone.quaternion.multiply(new Quaternion().setFromAxisAngle(hinge, pose.curls.thumb[joint.index]));
          }
          joint.bone.updateMatrixWorld(true);
        } else joint.bone.quaternion.multiply(new Quaternion().setFromAxisAngle(joint.hinge, pose.curls[joint.finger][joint.index]));
        changed.push(joint.id);
      }
      if (changed.length) frame.hand.updateMatrixWorld(true);
      return changed;
    },
  };
}
