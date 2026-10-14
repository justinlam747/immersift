import { Quaternion, Vector3 } from 'three';
import { FINGERS } from './fingerRig';
import { FINGER_FLEXION_LIMITS, type HandArticulation } from './handPose';

/** Reject discontinuous flips before adaptive filtering mistakes them for deliberate speed. */
export function createHandPoseConstraints() {
  let previous: HandArticulation | undefined, time = -Infinity, pending: Quaternion | undefined, pendingThumb: Vector3 | undefined;
  return {
    reset() { previous = undefined; time = -Infinity; pending = undefined; pendingThumb = undefined; },
    constrain(input: HandArticulation, next: number): HandArticulation {
      const dt = Math.max(0, Math.min(.1, next - time));
      const result: HandArticulation = { ...input, curls: {} as HandArticulation['curls'] };
      for (const finger of FINGERS) result.curls[finger] = input.curls[finger].map((value, joint) => {
        const bounded = Math.max(0, Math.min(FINGER_FLEXION_LIMITS[finger][joint], value));
        const before = previous?.curls[finger][joint];
        return before === undefined ? bounded : before + Math.max(-8 * dt, Math.min(8 * dt, bounded - before));
      }) as [number, number, number];
      if (input.palmQuaternion) {
        const target = new Quaternion(...input.palmQuaternion).normalize();
        if (previous?.palmQuaternion) {
          const before = new Quaternion(...previous.palmQuaternion), angle = before.angleTo(target);
          const abrupt = next - time <= .12 && angle > Math.PI / 2;
          const confirmed = pending && pending.angleTo(target) < Math.PI / 6;
          pending = abrupt ? target.clone() : undefined;
          result.palmQuaternion = abrupt && !confirmed ? before.toArray()
            : before.slerp(target, angle > 1e-9 ? Math.min(1, 8 * dt / angle) : 1).normalize().toArray();
        } else result.palmQuaternion = target.toArray();
      }
      if (input.thumbDirection && previous?.thumbDirection) {
        const before = new Vector3(...previous.thumbDirection).normalize(), target = new Vector3(...input.thumbDirection).normalize();
        const angle = before.angleTo(target), abrupt = next - time <= .12 && angle > Math.PI / 2;
        const confirmed = pendingThumb && pendingThumb.angleTo(target) < Math.PI / 6;
        pendingThumb = abrupt ? target.clone() : undefined;
        const turn = new Quaternion().setFromUnitVectors(before, target);
        const amount = abrupt && !confirmed ? 0 : angle > 1e-9 ? Math.min(1, 8 * dt / angle) : 1;
        result.thumbDirection = before.applyQuaternion(new Quaternion().slerp(turn, amount)).normalize().toArray();
      } else pendingThumb = undefined;
      previous = result; time = next; return result;
    },
  };
}

/** Limit wrist bending about the neutral hand axis while retaining forearm-axis palm roll. */
export function constrainWristSwing(relative: Quaternion, axis: Vector3, maximum = Math.PI * 5 / 12): Quaternion {
  const projection = new Vector3(relative.x, relative.y, relative.z).dot(axis);
  const twist = new Quaternion(axis.x * projection, axis.y * projection, axis.z * projection, relative.w);
  if (twist.lengthSq() < 1e-10) twist.identity(); else twist.normalize();
  const swing = relative.clone().multiply(twist.clone().invert()).normalize();
  const angle = new Quaternion().angleTo(swing);
  if (angle > maximum) swing.copy(new Quaternion().slerp(swing, maximum / angle));
  return swing.multiply(twist).normalize();
}
