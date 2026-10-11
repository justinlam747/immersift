import { Quaternion, Vector3 } from 'three';
import { validateAnimation } from './clips';
import { cameraTake, defaultCameraRecording, interpolateMotionSample, type CameraRecording, type MotionSample } from './phoneMotion';
import { translationScaleSchema, type PhonePose } from './phoneProtocol';
import { BONES, HUMANOID_ID, fromQuaternion, toQuaternion, uid, type AnimationAsset, type Vec3 } from './project';

export interface PovAnchor {
  position: Vec3;
  rotation: Vec3;
  headRotation?: Vec3;
  /** Composed hips/spine/chest/neck rotation, relative to the model root. */
  parentRotation?: Vec3;
  /** Eye location in model-local coordinates. Use the loaded rig for exact placement. */
  eyeOffset?: Vec3;
  scale?: Vec3;
  /** Preserve the calibrated torso-to-gaze heading offset when rebasing (radians). */
  bodyHeadingOffset?: number;
  /** Continuous world-up gaze heading, preserved through rebases (radians). */
  viewHeading?: number;
  /** Raw phone yaw/tilt continuity across a pause or sensitivity rebase (radians). */
  phoneAngles?: GazeAngles;
}

export interface PovSample extends MotionSample {
  /** Head rotation in the editor's joint coordinates, independent of travel direction. */
  headQuaternion: [number, number, number, number];
  headRotation: Vec3;
  bodyHeadingOffset: number;
  viewHeading: number;
  phoneAngles: GazeAngles;
  /** Physical travel direction, independent of the torso's delayed turn. */
  travelDirection: 1 | -1;
  view: MotionSample;
  /** Calibrated body pose with the travel-driven walk blended into its limbs. */
  joints?: Record<string, Vec3>;
  /** Additive pelvis translation in normalized model coordinates. */
  hipsOffset?: Vec3;
}

export function interpolatePovSample(a: PovSample, b: PovSample, time: number): PovSample {
  const root = interpolateMotionSample(a, b, time);
  const head = interpolateMotionSample({ ...a, quaternion: a.headQuaternion }, { ...b, quaternion: b.headQuaternion }, time);
  const alpha = Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time)));
  const joints = a.joints && b.joints ? Object.fromEntries(Object.entries(b.joints).map(([id, rotation]) => [id,
    fromQuaternion(toQuaternion(a.joints![id] ?? rotation).slerp(toQuaternion(rotation), alpha)),
  ])) : b.joints ?? a.joints;
  const hipsOffset = b.hipsOffset?.map((value, axis) => (a.hipsOffset?.[axis] ?? 0) + (value - (a.hipsOffset?.[axis] ?? 0)) * alpha) as Vec3 | undefined;
  return { ...b, ...root, headQuaternion: head.quaternion, headRotation: fromQuaternion(new Quaternion(...head.quaternion)), joints, hipsOffset,
    view: interpolateMotionSample({ ...a.view, time: a.time }, { ...b.view, time: b.time }, time) };
}

// The humanoid faces +Z; ARKit and Three.js cameras look along -Z.
const cameraBasis = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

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
  const position = new Vector3(...anchor.position);
  const previousPhonePosition = new Vector3(...origin.position);
  const eye = new Vector3(...(anchor.eyeOffset ?? [0, 1.72, .08])).multiply(new Vector3(...(anchor.scale ?? [1, 1, 1])));
  const initialBodyHeading = gazeAngles(body).heading;
  if (anchor.phoneAngles && !Object.values(anchor.phoneAngles).every(Number.isFinite)) throw new Error('Invalid POV phone heading calibration.');
  let previousPhoneAngles = gazeAngles(phone, anchor.phoneAngles);
  if (anchor.viewHeading !== undefined && !Number.isFinite(anchor.viewHeading)) throw new Error('Invalid POV gaze heading calibration.');
  let previousViewAngles = gazeAngles(initialView, undefined, anchor.viewHeading);
  const bodyHeadingOffset = anchor.bodyHeadingOffset ?? initialBodyHeading - previousViewAngles.heading;
  if (!Number.isFinite(bodyHeadingOffset)) throw new Error('Invalid POV body heading calibration.');
  let bodyYaw = 0, previousTime = origin.time;

  return pose => {
    if (pose.tracking !== 'normal') return null;
    const phoneRotation = new Quaternion(...pose.quaternion).normalize();
    const phoneAngles = gazeAngles(phoneRotation, previousPhoneAngles);
    const viewQuaternion = gazeAlignment.clone().multiply(phoneRotation).normalize();
    const viewAngles = gazeAngles(viewQuaternion, previousViewAngles), viewHeading = viewAngles.heading;
    const dt = pose.time - previousTime;
    let travelDirection: 1 | -1 = 1;
    if (dt > 0 && dt <= .35) {
      const travel = new Vector3(...pose.position).sub(previousPhonePosition); travel.y = 0;
      const distance = travel.length(), moving = distance / dt > .08;
      if (moving) {
        // Distance drives the walk; gaze steers it. Only clear physical backward
        // movement reverses travel, so sideways noise cannot flip its direction.
        const physicalForward = new Vector3(-Math.sin(phoneAngles.heading), 0, -Math.cos(phoneAngles.heading));
        const backward = travel.dot(physicalForward) < -.25 * distance;
        travelDirection = backward ? -1 : 1;
        const forward = new Vector3(-Math.sin(viewHeading), 0, -Math.cos(viewHeading));
        position.addScaledVector(forward, distance * translationScale * travelDirection);
      }
      // Gaze stays immediate. The torso catches up along the shortest yaw arc,
      // faster during travel, while movement follows the current gaze heading.
      const targetYaw = viewHeading + bodyHeadingOffset - initialBodyHeading;
      const difference = Math.atan2(Math.sin(targetYaw - bodyYaw), Math.cos(targetYaw - bodyYaw));
      bodyYaw += difference * -Math.expm1(-dt / (moving ? .18 : .35));
    }
    if (dt > 0) { previousTime = pose.time; previousPhonePosition.fromArray(pose.position); previousViewAngles = viewAngles; previousPhoneAngles = phoneAngles; }
    const currentBody = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), bodyYaw).multiply(body);
    const headFrameInverse = currentBody.clone().multiply(parent).invert();
    const head = headFrameInverse.clone().multiply(viewQuaternion).multiply(cameraBasis.clone().invert()).normalize();
    return {
      time: pose.time, position: position.toArray() as Vec3, quaternion: currentBody.toArray(),
      headQuaternion: head.toArray(), headRotation: fromQuaternion(head), bodyHeadingOffset, viewHeading, phoneAngles: { ...phoneAngles }, travelDirection,
      view: { time: pose.time, position: position.clone().add(eye.clone().applyQuaternion(currentBody)).toArray() as Vec3, quaternion: viewQuaternion.toArray() },
    };
  };
}

/** Samples must use scene-local root positions (subtract globalPosition before saving). */
export function povTake(samples: PovSample[], options: CameraRecording = defaultCameraRecording): AnimationAsset {
  // Reuse the camera recorder's gap validation, frame sampling and captured rotation arcs.
  const body = cameraTake(samples, options);
  const pelvis = samples.some(sample => sample.hipsOffset) ? cameraTake(samples.map(sample => ({ time: sample.time, position: sample.hipsOffset ?? [0, 0, 0], quaternion: [0, 0, 0, 1] })), options) : undefined;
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
      ...(pelvis ? [{ ...pelvis.tracks.find(track => track.channel === 'position')!, objectId: HUMANOID_ID, target: 'hips' }] : []),
    ],
  });
}
