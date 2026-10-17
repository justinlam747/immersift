import { Quaternion, Vector3 } from 'three';
import type { MotionSample } from '../core/phoneMotion';

// Tracking arrives at <=30 Hz. Ease the displayed camera toward each pose on
// every render, with a short, frame-rate-independent 35 ms response time.
// Recorded samples remain untouched.
export function createLiveCameraSmoothing() {
  const position = new Vector3(), quaternion = new Quaternion();
  const targetPosition = new Vector3(), targetQuaternion = new Quaternion();
  let initialized = false;
  return {
    update(pose: MotionSample, deltaSeconds: number, snap = false): MotionSample {
      targetPosition.fromArray(pose.position); targetQuaternion.fromArray(pose.quaternion);
      const alpha = !initialized || snap ? 1 : -Math.expm1(-Math.max(0, deltaSeconds) / .035);
      position.lerp(targetPosition, alpha); quaternion.slerp(targetQuaternion, alpha);
      initialized = true;
      return { time: pose.time, position: position.toArray(), quaternion: quaternion.toArray() };
    },
  };
}
