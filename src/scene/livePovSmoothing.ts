import { Quaternion, Vector3 } from 'three';
import type { HandObjectAttachment, HandObjectPose } from '../core/handGrab';
import type { HandSide } from '../core/phoneHands';
import { interpolateMotionSample, type MotionSample } from '../core/phoneMotion';
import { interpolatePovSample, type PovSample } from '../core/phonePov';
import type { Mannequin } from './mannequin';

const displayResponseSeconds = .035;
const displayAlpha = (dt: number) => dt === 0 ? 1 : -Math.expm1(-Math.max(0, dt) / displayResponseSeconds);

/** Smooth the entire performance together at display rate, leaving recorded packets untouched. */
export function createLivePovSmoothing() {
  let previous: PovSample | undefined;
  return {
    update<T extends PovSample>(target: T, dt: number, options: { paused?: boolean } = {}): T {
      const alpha = !previous || options.paused ? 1 : displayAlpha(dt);
      const blended = previous && alpha < 1 ? interpolatePovSample({ ...previous, time: 0 }, { ...target, time: 1 }, alpha) : target;
      previous = { ...blended, time: target.time };
      return { ...target, ...previous };
    },
  };
}

/** The same palm anchor is used by capture contact tests and the displayed attachment. */
export function readPovHandFrame(model: Mannequin, side: HandSide, time: number): MotionSample | undefined {
  const suffix = side === 'Left' ? 'L' : 'R';
  const wrist = model.bones.get(`hand.${suffix}`), middle = model.bones.get(`finger.middle.1.${suffix}`);
  if (!wrist) return;
  model.root.updateMatrixWorld(true);
  const position = wrist.getWorldPosition(new Vector3());
  if (middle) position.lerp(middle.getWorldPosition(new Vector3()), .65);
  return { time, position: position.toArray(), quaternion: wrist.getWorldQuaternion(new Quaternion()).normalize().toArray() };
}

/** Preserve contact continuity, then settle visual attachments and releases to captured world poses. */
export function createLiveHandObjects() {
  const displayed = new Map<string, { pose: HandObjectPose; attachment?: HandObjectAttachment }>();
  return {
    update(poses: readonly HandObjectPose[], frame: (side: HandSide) => MotionSample | undefined, dt: number): HandObjectPose[] {
      const alpha = displayAlpha(dt);
      const ids = new Set(poses.map(pose => pose.objectId));
      for (const id of displayed.keys()) if (!ids.has(id)) displayed.delete(id);
      return poses.map(raw => {
        const previous = displayed.get(raw.objectId), palm = raw.attachment && frame(raw.attachment.side);
        let pose = raw, attachment = raw.attachment && previous?.attachment;
        if (raw.attachment && palm) {
          const rotation = new Quaternion(...palm.quaternion);
          if (!attachment || attachment.side !== raw.attachment.side) {
            // Contact was solved from a newer packet. Rebase the visual offset once,
            // so attaching or regrabbing cannot jump a cup ahead of the displayed arm.
            const current = previous?.pose ?? raw, inverse = rotation.clone().invert();
            attachment = { side: raw.attachment.side,
              position: new Vector3(...current.position).sub(new Vector3(...palm.position)).applyQuaternion(inverse).toArray(),
              quaternion: inverse.multiply(new Quaternion(...current.quaternion)).normalize().toArray() };
          } else {
            attachment = { side: raw.attachment.side,
              position: new Vector3(...attachment.position).lerp(new Vector3(...raw.attachment.position), alpha).toArray(),
              quaternion: new Quaternion(...attachment.quaternion).slerp(new Quaternion(...raw.attachment.quaternion), alpha).normalize().toArray() };
          }
          pose = { ...raw, position: new Vector3(...attachment.position).applyQuaternion(rotation).add(new Vector3(...palm.position)).toArray(),
            quaternion: rotation.multiply(new Quaternion(...attachment.quaternion)).normalize().toArray() };
        } else if (previous) {
          const blended = previous.attachment ? previous.pose
            : interpolateMotionSample({ ...previous.pose, time: 0 }, { ...raw, time: 1 }, alpha);
          pose = { ...raw, position: blended.position, quaternion: blended.quaternion };
        }
        displayed.set(raw.objectId, { pose, attachment });
        return pose;
      });
    },
  };
}
