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
  /** Preserve the original gravity-aligned movement mapping when rebasing (radians). */
  movementYaw?: number;
}

export interface PovSample extends MotionSample {
  /** Head rotation in the editor's joint coordinates, independent of travel direction. */
  headQuaternion: [number, number, number, number];
  headRotation: Vec3;
  movementYaw: number;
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

export function alignPhonePov(origin: PhonePose, anchor: PovAnchor, translationScale = 1): (pose: PhonePose) => PovSample | null {
  if (origin.tracking !== 'normal') throw new Error('Wait for normal tracking before aligning POV.');
  if (!translationScaleSchema.safeParse(translationScale).success) throw new Error('Movement sensitivity must be between 1× and 10×.');
  const body = toQuaternion(anchor.rotation);
  const parent = toQuaternion(anchor.parentRotation ?? [0, 0, 0]);
  const initialView = body.clone().multiply(parent).multiply(toQuaternion(anchor.headRotation ?? [0, 0, 0])).multiply(cameraBasis);
  const phone = new Quaternion(...origin.quaternion).normalize();
  const gazeAlignment = initialView.clone().multiply(phone.clone().invert());
  // Translation uses gravity-aligned yaw only, so tilting the phone never tilts the floor.
  const movementYaw = anchor.movementYaw ?? heading(initialView) - heading(phone);
  if (!Number.isFinite(movementYaw)) throw new Error('Invalid POV movement calibration.');
  const movementAlignment = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), movementYaw);
  const headFrameInverse = body.clone().multiply(parent).invert();
  const start = new Vector3(...origin.position), base = new Vector3(...anchor.position);
  const eye = new Vector3(...(anchor.eyeOffset ?? [0, 1.72, .08])).multiply(new Vector3(...(anchor.scale ?? [1, 1, 1]))).applyQuaternion(body);

  return pose => {
    if (pose.tracking !== 'normal') return null;
    const displacement = new Vector3(...pose.position).sub(start);
    displacement.y = 0;
    const position = displacement.multiplyScalar(translationScale).applyQuaternion(movementAlignment).add(base);
    const viewQuaternion = gazeAlignment.clone().multiply(new Quaternion(...pose.quaternion).normalize()).normalize();
    const head = headFrameInverse.clone().multiply(viewQuaternion).multiply(cameraBasis.clone().invert()).normalize();
    return {
      time: pose.time, position: position.toArray() as Vec3, quaternion: body.toArray(),
      headQuaternion: head.toArray(), headRotation: fromQuaternion(head), movementYaw,
      view: { time: pose.time, position: position.clone().add(eye).toArray() as Vec3, quaternion: viewQuaternion.toArray() },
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
