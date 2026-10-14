import { Quaternion, Vector3 } from 'three';
import { cameraTake, type CameraRecording, type MotionSample } from './phoneMotion';
import { FINGER_FLEXION_LIMITS } from './handPose';
import { makeObject, sample, toQuaternion, uid, type AnimationAsset, type Project, type SceneObject, type Vec3 } from './project';
import type { HandSnapshot } from './phoneHands';
import { isHandCaptureFresh } from './handTrackingPolicy';

export interface HandObjectAttachment {
  side: HandSnapshot['side'];
  /** Prop transform relative to the solved palm at the contact point. */
  position: Vec3;
  quaternion: MotionSample['quaternion'];
}
export interface HandObjectPose extends MotionSample { objectId: string; attachment?: HandObjectAttachment }
export interface GrabObject { id: string; position: Vec3; quaternion: MotionSample['quaternion']; dimensions: Vec3; scale: Vec3 }
// A wrapping grip need not reach the anatomical limits of a tightly closed fist.
export const GRAB_CLOSE_AMOUNT = .4;
export interface HandGrabDiagnostics {
  status: 'no-object' | 'tracking' | 'low-confidence' | 'incomplete-grip' | 'no-palm' | 'open-hand' | 'too-large' | 'too-far' | 'ready' | 'closing' | 'holding' | 'releasing';
  grip?: number;
  /** Distance from the solved palm to the selected object's bounds, in meters. */
  distance?: number;
}
export function gripAmount(hand: HandSnapshot): number | undefined {
  if (!hand.articulation) return;
  const fingers = ['index', 'middle', 'ring'] as const;
  if (hand.articulation.trackedFingers && fingers.some(finger => !hand.articulation!.trackedFingers!.includes(finger))) return;
  return fingers.reduce((sum, finger) => sum + hand.articulation!.curls[finger].reduce((value, angle, joint) =>
    value + Math.max(0, Math.min(1, angle / FINGER_FLEXION_LIMITS[finger][joint])), 0) / 3, 0) / 3;
}
function contactDistance(frame: MotionSample, object: GrabObject) {
  const point = new Vector3(...frame.position).sub(new Vector3(...object.position)).applyQuaternion(new Quaternion(...object.quaternion).invert());
  const size = object.dimensions.map((value, axis) => value * object.scale[axis]);
  const closest = point.clone().clamp(new Vector3(-size[0] / 2, 0, -size[2] / 2), new Vector3(size[0] / 2, size[1], size[2] / 2));
  return point.distanceTo(closest);
}
/** A deliberate close near one prop latches its current transform; no snapping or remote grabbing. */
export function createHandGrab() {
  let armed = false, closingAt: number | undefined, openingAt: number | undefined, lastSeen = -Infinity, lastTime = -Infinity;
  let held: { id: string; side: HandSnapshot['side']; position: Vector3; rotation: Quaternion } | undefined;
  let diagnostics: HandGrabDiagnostics = { status: 'no-object' };
  const poses = new Map<string, HandObjectPose>();
  return {
    reset() { armed = false; closingAt = openingAt = undefined; lastSeen = lastTime = -Infinity; held = undefined; poses.clear(); diagnostics = { status: 'no-object' }; },
    release() { held = undefined; armed = false; closingAt = openingAt = undefined; diagnostics = { status: 'open-hand' }; },
    held: () => held?.id,
    diagnostics: (): HandGrabDiagnostics => ({ ...diagnostics }),
    poses: () => [...poses.values()].map(pose => ({ ...structuredClone(pose), ...(held?.id === pose.objectId ? {
      attachment: { side: held.side, position: held.position.toArray(), quaternion: held.rotation.toArray() },
    } : {}) })),
    update(time: number, hand: HandSnapshot | undefined, frame: MotionSample | undefined, object?: GrabObject) {
      if (!Number.isFinite(time) || time <= lastTime) return;
      lastTime = time;
      const visible = !!hand && hand.phase === 'visible' && hand.confidence >= .6 && hand.weight >= .6 && isHandCaptureFresh(hand.captureAge ?? 0);
      const amount = visible ? gripAmount(hand) : undefined;
      if (amount !== undefined) lastSeen = time;
      if (!object || held && held.id !== object.id || time - lastSeen > .5) {
        held = undefined; armed = false; closingAt = openingAt = undefined;
      }
      if (held && frame) {
        const rotation = new Quaternion(...frame.quaternion);
        poses.set(held.id, { objectId: held.id, time, position: held.position.clone().applyQuaternion(rotation).add(new Vector3(...frame.position)).toArray(),
          quaternion: rotation.multiply(held.rotation).normalize().toArray() });
      }
      const current = object && (poses.get(object.id) ?? { position: object.position, quaternion: object.quaternion });
      const distance = frame && object && current ? contactDistance(frame, { ...object, ...current }) : undefined;
      const trackingStatus = hand?.phase === 'visible' && hand.confidence < .6 ? 'low-confidence' : 'tracking';
      diagnostics = { status: !object ? 'no-object' : !visible ? trackingStatus : amount === undefined ? 'incomplete-grip' : 'no-palm',
        ...(amount !== undefined ? { grip: amount } : {}), ...(distance !== undefined ? { distance } : {}) };
      if (amount === undefined || !frame || !object || !current || distance === undefined) { closingAt = openingAt = undefined; return; }
      const tooLarge = Math.max(...object.dimensions.map((value, axis) => value * object.scale[axis])) > .6;
      const contactStatus = tooLarge ? 'too-large' : distance > .09 ? 'too-far' : 'ready';
      diagnostics.status = held ? 'holding' : !armed && amount > .28 ? 'open-hand' : contactStatus;
      if (amount <= .28) {
        closingAt = undefined;
        if (!held) armed = true;
        else { openingAt ??= time; diagnostics.status = 'releasing'; if (time - openingAt >= .1) { held = undefined; armed = true; diagnostics.status = contactStatus; } }
      } else if (amount >= GRAB_CLOSE_AMOUNT) {
        openingAt = undefined;
        if (held || !armed) return;
        closingAt ??= time;
        diagnostics.status = 'closing';
        if (time - closingAt < .12) return;
        armed = false; closingAt = undefined;
        diagnostics.status = contactStatus;
        if (tooLarge || distance > .09) return;
        const rotation = new Quaternion(...frame.quaternion).invert();
        held = { id: object.id, side: hand!.side, position: new Vector3(...current.position).sub(new Vector3(...frame.position)).applyQuaternion(rotation),
          rotation: rotation.multiply(new Quaternion(...current.quaternion)) };
        poses.set(object.id, { objectId: object.id, time, position: [...current.position], quaternion: [...current.quaternion] });
        diagnostics.status = 'holding';
      } else { closingAt = openingAt = undefined; }
    },
  };
}
export function grabObjectAt(project: Project, objectId: string | null, time: number): GrabObject | undefined {
  const object = project.objects.find(value => value.id === objectId && value.kind === 'box' && !value.hidden);
  return object && { id: object.id, dimensions: object.dimensions, position: sample(project, 'model', 'position', time, object.id),
    quaternion: toQuaternion(sample(project, 'model', 'rotation', time, object.id)).toArray(), scale: sample(project, 'model', 'scale', time, object.id) };
}
export function grabbedObjectTake(objectId: string, samples: MotionSample[], options: CameraRecording): { objectId: string; asset: AnimationAsset } {
  const motion = cameraTake(samples, options);
  return { objectId, asset: { ...motion, kind: 'box', name: 'Cup pickup', tracks: motion.tracks.map(track => ({ ...track, objectId })) } };
}
export function makeReachCup(position: Vec3): SceneObject {
  // Hollow cylinder wall plus a segmented handle, normalized by the existing prop renderer.
  const parts: NonNullable<SceneObject['geometry']>['parts'] = [{ shape: 'cylinder', position: [0, .04, 0], size: [.68, .08, .68], rotation: [0, 0, 0], color: '#eee9df' }];
  for (let index = 0; index < 16; index++) {
    const angle = index * Math.PI / 8;
    parts.push({ shape: 'box', position: [Math.sin(angle) * .32, .5, Math.cos(angle) * .32], size: [.15, 1, .07], rotation: [0, angle * 180 / Math.PI, 0], color: '#eee9df' });
  }
  for (let index = 0; index < 8; index++) {
    const angle = (index / 7 - .5) * Math.PI;
    parts.push({ shape: 'sphere', position: [.31 + Math.cos(angle) * .24, .5 + Math.sin(angle) * .27, 0], size: [.1, .14, .12], rotation: [0, 0, 0], color: '#eee9df' });
  }
  return { ...makeObject('box'), id: uid(), name: 'Reach test cup', dimensions: [.15, .12, .1], position, geometry: { parts } };
}
