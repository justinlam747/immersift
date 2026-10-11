import { Quaternion, Vector3 } from 'three';
import { validateAnimation } from './clips';
import { cameraTake, defaultCameraRecording, interpolateMotionSample, type CameraRecording, type MotionSample } from './phoneMotion';
import { translationScaleSchema, type PhonePose } from './phoneProtocol';
import { BONES, HUMANOID_ID, fromQuaternion, toQuaternion, uid, type AnimationAsset, type Vec3 } from './project';
import type { PovLegRig } from './phoneFeet';

export interface PovAnchor {
  position: Vec3;
  rotation: Vec3;
  headRotation?: Vec3;
  /** Composed hips/spine/chest/neck rotation, relative to the model root. */
  parentRotation?: Vec3;
  /** Eye location in model-local coordinates. Use the loaded rig for exact placement. */
  eyeOffset?: Vec3;
  scale?: Vec3;
  /** Preserve the original gravity-aligned movement mapping when rebasing (radians). */
  movementYaw?: number;
  /** Preserve the calibrated torso-to-gaze heading offset when rebasing (radians). */
  bodyHeadingOffset?: number;
  /** Continuous world-up gaze heading, preserved through rebases (radians). */
  viewHeading?: number;
  legRig?: PovLegRig;
}

export interface PovSample extends MotionSample {
  /** Head rotation in the editor's joint coordinates, independent of travel direction. */
  headQuaternion: [number, number, number, number];
  headRotation: Vec3;
  movementYaw: number;
  bodyHeadingOffset: number;
  viewHeading: number;
  view: MotionSample;
  /** Calibrated body pose with the travel-driven walk blended into its limbs. */
  joints?: Record<string, Vec3>;
}

export function interpolatePovSample(a: PovSample, b: PovSample, time: number): PovSample {
  const root = interpolateMotionSample(a, b, time);
  const head = interpolateMotionSample({ ...a, quaternion: a.headQuaternion }, { ...b, quaternion: b.headQuaternion }, time);
  const alpha = Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time)));
  const joints = a.joints && b.joints ? Object.fromEntries(Object.entries(b.joints).map(([id, rotation]) => [id,
    fromQuaternion(toQuaternion(a.joints![id] ?? rotation).slerp(toQuaternion(rotation), alpha)),
  ])) : b.joints ?? a.joints;
  return { ...b, ...root, headQuaternion: head.quaternion, headRotation: fromQuaternion(new Quaternion(...head.quaternion)), joints,
    view: interpolateMotionSample({ ...a.view, time: a.time }, { ...b.view, time: b.time }, time) };
}

// The humanoid faces +Z; ARKit and Three.js cameras look along -Z.
const cameraBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

function heading(rotation: Quaternion): number {
  const forward = new Vector3(0, 0, -1).applyQuaternion(rotation);
  forward.y = 0;
  if (forward.lengthSq() < 1e-8) {
    // Looking straight up/down still has a usable heading from the camera's right axis.
    const right = new Vector3(1, 0, 0).applyQuaternion(rotation);
    right.y = 0;
    forward.crossVectors(new Vector3(0, 1, 0), right);
  }
  return Math.atan2(-forward.x, -forward.z);
}

interface GazeAngles { heading: number; pitch: number; roll: number }
function angleDifference(value: number, reference: number): number {
  return Math.atan2(Math.sin(value - reference), Math.cos(value - reference));
}
function gazeAngles(rotation: Quaternion, previous?: GazeAngles, preservedHeading?: number): GazeAngles {
  const forward = new Vector3(0, 0, -1).applyQuaternion(rotation);
  const horizontal = Math.hypot(forward.x, forward.z), pitch = Math.atan2(forward.y, horizontal);
  const yaw = horizontal < 1e-6 ? previous?.heading ?? preservedHeading ?? 0 : Math.atan2(-forward.x, -forward.z);
  const remainder = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -pitch)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -yaw)).multiply(rotation);
  const roll = Math.atan2(2 * remainder.z * remainder.w, remainder.w * remainder.w - remainder.z * remainder.z);
  let selected: GazeAngles = { heading: yaw, pitch, roll };
  if (horizontal >= 1e-6) {
    // Equivalent YXZ angles distinguish looking past vertical from turning.
    // Pitch/roll continuity chooses the hemisphere without suppressing real yaw.
    const alternate: GazeAngles = { heading: yaw + Math.PI, pitch: Math.PI - pitch, roll: roll + Math.PI };
    if (previous) {
      const score = (angles: GazeAngles) => angleDifference(angles.pitch, previous.pitch) ** 2 + angleDifference(angles.roll, previous.roll) ** 2;
      const primaryScore = score(selected), alternateScore = score(alternate);
      if (alternateScore < primaryScore - 1e-10 || (Math.abs(alternateScore - primaryScore) < 1e-10
        && Math.abs(angleDifference(alternate.heading, previous.heading)) < Math.abs(angleDifference(selected.heading, previous.heading)))) selected = alternate;
    } else if (preservedHeading !== undefined
      && Math.abs(angleDifference(alternate.heading, preservedHeading)) < Math.abs(angleDifference(selected.heading, preservedHeading))) selected = alternate;
  }
  const referenceHeading = previous?.heading ?? preservedHeading;
  return {
    heading: referenceHeading === undefined ? selected.heading : referenceHeading + angleDifference(selected.heading, referenceHeading),
    pitch: previous ? previous.pitch + angleDifference(selected.pitch, previous.pitch) : selected.pitch,
    roll: previous ? previous.roll + angleDifference(selected.roll, previous.roll) : selected.roll,
  };
}

export function alignPhonePov(origin: PhonePose, anchor: PovAnchor, translationScale = 1): (pose: PhonePose) => PovSample | null {
  if (origin.tracking !== 'normal') throw new Error('Wait for normal tracking before aligning POV.');
  if (!translationScaleSchema.safeParse(translationScale).success) throw new Error('Movement sensitivity must be between 0.5× and 10×.');
  const body = toQuaternion(anchor.rotation);
  const parent = toQuaternion(anchor.parentRotation ?? [0, 0, 0]);
  const initialView = body.clone().multiply(parent).multiply(toQuaternion(anchor.headRotation ?? [0, 0, 0])).multiply(cameraBasis);
  const phone = new Quaternion(...origin.quaternion).normalize();
  const gazeAlignment = initialView.clone().multiply(phone.clone().invert());
  // Translation uses gravity-aligned yaw only, so tilting the phone never tilts the floor.
  const movementYaw = anchor.movementYaw ?? heading(initialView) - heading(phone);
  if (!Number.isFinite(movementYaw)) throw new Error('Invalid POV movement calibration.');
  const movementAlignment = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), movementYaw);
  const start = new Vector3(...origin.position), base = new Vector3(...anchor.position);
  const eye = new Vector3(...(anchor.eyeOffset ?? [0, 1.72, .08])).multiply(new Vector3(...(anchor.scale ?? [1, 1, 1])));
  const initialBodyHeading = gazeAngles(body).heading;
  if (anchor.viewHeading !== undefined && !Number.isFinite(anchor.viewHeading)) throw new Error('Invalid POV gaze heading calibration.');
  let previousViewAngles = gazeAngles(initialView, undefined, anchor.viewHeading);
  const bodyHeadingOffset = anchor.bodyHeadingOffset ?? initialBodyHeading - previousViewAngles.heading;
  if (!Number.isFinite(bodyHeadingOffset)) throw new Error('Invalid POV body heading calibration.');
  let bodyYaw = 0, previousTime = origin.time, previousPosition = base.clone();

  return pose => {
    if (pose.tracking !== 'normal') return null;
    const displacement = new Vector3(...pose.position).sub(start);
    displacement.y = 0;
    const position = displacement.multiplyScalar(translationScale).applyQuaternion(movementAlignment).add(base);
    const viewQuaternion = gazeAlignment.clone().multiply(new Quaternion(...pose.quaternion).normalize()).normalize();
    const viewAngles = gazeAngles(viewQuaternion, previousViewAngles), viewHeading = viewAngles.heading;
    const dt = pose.time - previousTime;
    if (dt > 0 && dt <= .35) {
      // Gaze stays immediate. The torso catches up along the shortest yaw arc,
      // faster during travel, without rotating the world-space movement axes.
      const targetYaw = viewHeading + bodyHeadingOffset - initialBodyHeading;
      const difference = Math.atan2(Math.sin(targetYaw - bodyYaw), Math.cos(targetYaw - bodyYaw));
      const moving = position.distanceTo(previousPosition) / dt > .06;
      bodyYaw += difference * -Math.expm1(-dt / (moving ? .18 : .35));
    }
    if (dt >= 0) { previousTime = pose.time; previousPosition.copy(position); previousViewAngles = viewAngles; }
    const currentBody = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), bodyYaw).multiply(body);
    const headFrameInverse = currentBody.clone().multiply(parent).invert();
    const head = headFrameInverse.clone().multiply(viewQuaternion).multiply(cameraBasis.clone().invert()).normalize();
    return {
      time: pose.time, position: position.toArray() as Vec3, quaternion: currentBody.toArray(),
      headQuaternion: head.toArray(), headRotation: fromQuaternion(head), movementYaw, bodyHeadingOffset, viewHeading,
      view: { time: pose.time, position: position.clone().add(eye.clone().applyQuaternion(currentBody)).toArray() as Vec3, quaternion: viewQuaternion.toArray() },
    };
  };
}

/** Samples must use scene-local root positions (subtract globalPosition before saving). */
export function povTake(samples: PovSample[], options: CameraRecording = defaultCameraRecording): AnimationAsset {
  // Reuse the camera recorder's gap validation, frame sampling and captured rotation arcs.
  const body = cameraTake(samples, options);
  const head = cameraTake(samples.map(sample => ({ time: sample.time, position: [0, 0, 0], quaternion: sample.headQuaternion })), options);
  const joints = BONES.filter(bone => bone.id !== 'head' && samples.some(sample => sample.joints?.[bone.id])).map(bone => {
    const rotations = samples.map(sample => sample.joints?.[bone.id]);
    if (rotations.some(rotation => !rotation)) throw new Error('Incomplete POV joint samples. Start a new take.');
    const first = rotations[0]!;
    if (rotations.every(rotation => rotation!.every((value, axis) => Math.abs(value - first[axis]) < 1e-7))) {
      return { objectId: HUMANOID_ID, target: bone.id, channel: 'rotation' as const,
        keys: [0, body.duration].map(time => ({ id: uid(), time, value: [...first] as Vec3, ease: options.ease })) };
    }
    const joint = cameraTake(samples.map((sample, index) => ({ time: sample.time, position: [0, 0, 0], quaternion: toQuaternion(rotations[index]!).toArray() })), options);
    return { ...joint.tracks.find(track => track.channel === 'rotation')!, objectId: HUMANOID_ID, target: bone.id };
  });
  return validateAnimation({ ...body, name: 'Phone POV take', kind: 'humanoid',
    tracks: [
      ...body.tracks.map(track => ({ ...track, objectId: HUMANOID_ID })),
      { ...head.tracks.find(track => track.channel === 'rotation')!, objectId: HUMANOID_ID, target: 'head' },
      ...joints,
    ],
  });
}
