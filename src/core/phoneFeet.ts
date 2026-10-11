import { Bone, Object3D, Quaternion, Vector3 } from 'three';
import { BONES, fromQuaternion, toQuaternion, type Vec3 } from './project';
import type { MotionSample } from './phoneMotion';

export type FootSide = 'L' | 'R';
export interface FootPose { position: Vec3; quaternion: [number, number, number, number] }
export interface PovLegRig {
  feet(sample: MotionSample, joints: Record<string, Vec3>, scale: Vec3): Record<FootSide, FootPose>;
  solve(sample: MotionSample, joints: Record<string, Vec3>, scale: Vec3, targets: Record<FootSide, FootPose>): Record<string, Vec3>;
}
interface JointControl { apply(value: Vec3): void; read(): Vec3 }

// Operates on an independent transform hierarchy, so pose evaluation never
// mutates the visible character or its recorded calibration.
export function createPovLegRig(root: Object3D, bones: Map<string, Bone>, controls: Map<string, JointControl>): PovLegRig {
  function apply(sample: MotionSample, joints: Record<string, Vec3>, scale: Vec3) {
    root.position.fromArray(sample.position); root.quaternion.fromArray(sample.quaternion).normalize(); root.scale.fromArray(scale);
    for (const [id, control] of controls) if (joints[id]) control.apply(joints[id]);
    root.updateMatrixWorld(true);
  }
  // Matrix decomposition includes shear when a scaled model bends its joints.
  // Compose rotations directly so foot heading remains independent of scale.
  function worldRotation(object: Object3D) {
    const rotation = object.quaternion.clone();
    for (let parent = object.parent; parent; parent = parent.parent) rotation.premultiply(parent.quaternion);
    return rotation.normalize();
  }
  function rotateWorld(bone: Bone, rotation: Quaternion) {
    const parent = worldRotation(bone.parent!);
    bone.quaternion.copy(parent.invert().multiply(rotation)).normalize(); bone.updateMatrixWorld(true);
  }
  return {
    feet(sample, joints, scale) {
      apply(sample, joints, scale);
      return Object.fromEntries((['L', 'R'] as const).map(side => {
        const foot = bones.get(`foot.${side}`)!;
        return [side, { position: foot.getWorldPosition(new Vector3()).toArray(), quaternion: worldRotation(foot).toArray() }];
      })) as Record<FootSide, FootPose>;
    },
    solve(sample, joints, scale, targets) {
      apply(sample, joints, scale);
      // Solve before the model's scale: rotations preserve bone lengths here,
      // including characters stretched independently on each world axis.
      const inverseRoot = root.matrixWorld.clone().invert(), inverseRotation = worldRotation(root).invert();
      const localTargets = Object.fromEntries((['L', 'R'] as const).map(side => [side, {
        position: new Vector3(...targets[side].position).applyMatrix4(inverseRoot),
        quaternion: inverseRotation.clone().multiply(new Quaternion(...targets[side].quaternion)).normalize(),
      }])) as Record<FootSide, { position: Vector3; quaternion: Quaternion }>;
      root.position.set(0, 0, 0); root.quaternion.identity(); root.scale.set(1, 1, 1); root.updateMatrixWorld(true);
      const result = { ...joints };
      for (const side of ['L', 'R'] as const) {
        const thigh = bones.get(`thigh.${side}`)!, shin = bones.get(`shin.${side}`)!, foot = bones.get(`foot.${side}`)!;
        const hip = thigh.getWorldPosition(new Vector3()), knee = shin.getWorldPosition(new Vector3()), ankle = foot.getWorldPosition(new Vector3());
        const upper = hip.distanceTo(knee), lower = knee.distanceTo(ankle);
        if (upper < 1e-8 || lower < 1e-8) continue;
        const direction = localTargets[side].position.clone().sub(hip);
        const epsilon = Math.min(upper, lower) * 1e-6;
        const distance = Math.max(Math.abs(upper - lower) + epsilon, Math.min(direction.length(), upper + lower - epsilon));
        if (direction.lengthSq() < 1e-12) direction.copy(ankle).sub(hip);
        if (direction.lengthSq() < 1e-12) direction.set(0, -1, 0);
        direction.normalize();
        // Knees bend toward the character's forward axis, including backward
        // and sideways steps. Project onto the leg's bending plane.
        const pole = new Vector3(0, 0, 1);
        pole.addScaledVector(direction, -pole.dot(direction));
        if (pole.lengthSq() < 1e-8) pole.set(1, 0, 0).addScaledVector(direction, -direction.x);
        pole.normalize();
        const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
        const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
        const nextKnee = hip.clone().addScaledVector(direction, along).addScaledVector(pole, bend);
        const nextAnkle = hip.clone().addScaledVector(direction, distance);
        const upperDelta = new Quaternion().setFromUnitVectors(knee.clone().sub(hip).normalize(), nextKnee.clone().sub(hip).normalize());
        rotateWorld(thigh, upperDelta.multiply(worldRotation(thigh)));
        const currentKnee = shin.getWorldPosition(new Vector3()), currentAnkle = foot.getWorldPosition(new Vector3());
        const lowerDelta = new Quaternion().setFromUnitVectors(currentAnkle.sub(currentKnee).normalize(), nextAnkle.sub(currentKnee).normalize());
        rotateWorld(shin, lowerDelta.multiply(worldRotation(shin)));
        rotateWorld(foot, localTargets[side].quaternion);
        for (const id of [`thigh.${side}`, `shin.${side}`, `foot.${side}`]) result[id] = controls.get(id)!.read();
      }
      return result;
    },
  };
}

// Headless callers use the canonical rig; the viewport supplies the loaded
// character's actual bones and adapters, including imported bind axes.
export function createDefaultPovLegRig(): PovLegRig {
  const root = new Object3D(), bones = new Map<string, Bone>(), controls = new Map<string, JointControl>();
  for (const definition of BONES) {
    const bone = new Bone(); bone.position.fromArray(definition.offset);
    (definition.parent ? bones.get(definition.parent)! : root).add(bone);
    bones.set(definition.id, bone);
    controls.set(definition.id, { apply: value => bone.quaternion.copy(toQuaternion(value)), read: () => fromQuaternion(bone.quaternion) });
  }
  return createPovLegRig(root, bones, controls);
}

const cloneFeet = (feet: Record<FootSide, FootPose>): Record<FootSide, FootPose> => structuredClone(feet);
const flatDistance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export function createFootPlanting(baseline: Record<string, Vec3>, scale: Vec3, rig: PovLegRig) {
  const height = Math.max(.1, Math.abs(scale[1]));
  let feet: Record<FootSide, FootPose> | undefined, previous: MotionSample | undefined;
  let floor: Record<FootSide, number> | undefined;
  let swing: { side: FootSide; from: FootPose; to: FootPose; elapsed: number; duration: number } | undefined;
  let active = false;
  let lastSide: FootSide = 'R';
  const status = {
    get active() { return active; },
    get swing() { return swing?.side ?? null; },
    get progress() { return swing ? swing.elapsed / swing.duration : 1; },
  };
  function rebase(sample: MotionSample) {
    if (previous && feet) {
      const rotation = new Quaternion(...sample.quaternion).multiply(new Quaternion(...previous.quaternion).invert());
      const transform = (foot: FootPose) => {
        foot.position = new Vector3(...foot.position).sub(new Vector3(...previous!.position)).applyQuaternion(rotation).add(new Vector3(...sample.position)).toArray();
        foot.quaternion = rotation.clone().multiply(new Quaternion(...foot.quaternion)).toArray();
      };
      if (floor) {
        for (const side of ['L', 'R'] as const) {
          const point = { position: [feet[side].position[0], floor[side], feet[side].position[2]] as Vec3, quaternion: feet[side].quaternion };
          transform(point); floor[side] = point.position[1];
        }
      }
      for (const side of ['L', 'R'] as const) transform(feet[side]);
      if (swing) { transform(swing.from); transform(swing.to); }
    }
    previous = structuredClone(sample);
  }
  return {
    rebase,
    status: () => feet ? status : undefined,
    get: () => feet ? { feet: cloneFeet(feet), ...status } : undefined,
    update(sample: MotionSample, dt: number, worldVelocity: Vector3): Record<string, Vec3> {
      const desired = rig.feet(sample, baseline, scale);
      if (!feet) { feet = cloneFeet(desired); floor = { L: feet.L.position[1], R: feet.R.position[1] }; previous = structuredClone(sample); return structuredClone(baseline); }
      const compressed = Math.abs(desired.L.position[1] - floor!.L) > 1e-5 || Math.abs(desired.R.position[1] - floor!.R) > 1e-5;
      for (const side of ['L', 'R'] as const) desired[side].position[1] = floor![side];
      const speed = worldVelocity.length(), moving = speed > .06 * height;
      if (swing) {
        swing.elapsed = Math.min(swing.duration, swing.elapsed + dt);
        if (swing.duration - swing.elapsed < 1e-7) swing.elapsed = swing.duration;
        const progress = swing.elapsed / swing.duration, smooth = progress * progress * (3 - 2 * progress);
        feet[swing.side] = {
          position: new Vector3(...swing.from.position).lerp(new Vector3(...swing.to.position), smooth).add(new Vector3(0, 16 * progress * progress * (1 - progress) * (1 - progress) * .06 * height, 0)).toArray(),
          quaternion: new Quaternion(...swing.from.quaternion).slerp(new Quaternion(...swing.to.quaternion), smooth).toArray(),
        };
        if (progress === 1) { feet[swing.side] = structuredClone(swing.to); swing = undefined; }
      }
      if (!swing) {
        const errors = (['L', 'R'] as const).map(side => ({ side, distance: flatDistance(feet![side].position, desired[side].position),
          angle: new Quaternion(...feet![side].quaternion).angleTo(new Quaternion(...desired[side].quaternion)) }));
        const candidate = errors.sort((a, b) => {
          const difference = (b.distance + b.angle * .1 * height) - (a.distance + a.angle * .1 * height);
          return Math.abs(difference) > 1e-7 * height ? difference : a.side === lastSide ? 1 : -1;
        })[0];
        const threshold = moving ? .08 * height : active ? .008 * height : .06 * height;
        const turnThreshold = active && !moving ? .025 : .25;
        if (candidate.distance > threshold || candidate.angle > turnThreshold) {
          active = true;
          lastSide = candidate.side;
          const to = structuredClone(desired[candidate.side]);
          // Plan a short landing ahead of travel; the other foot stays fixed.
          const lead = worldVelocity.clone().multiplyScalar(.16).clampLength(0, .18 * height);
          if (moving) { to.position[0] += lead.x; to.position[2] += lead.z; }
          to.position[1] = floor![candidate.side];
          swing = { side: candidate.side, from: structuredClone(feet[candidate.side]), to, elapsed: 0, duration: moving ? Math.max(.1, Math.min(.28, .18 * height / speed)) : .22 };
        } else if (!moving && errors.every(error => error.distance <= .008 * height && error.angle <= .025)) {
          // Finish placement before returning to the exact calibrated idle.
          feet = cloneFeet(desired); active = false;
        }
      }
      if (moving) active = true;
      previous = structuredClone(sample);
      return active || compressed ? rig.solve(sample, baseline, scale, feet) : structuredClone(baseline);
    },
  };
}
