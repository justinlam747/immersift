import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Bone, Object3D, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BONES, fromQuaternion, toQuaternion, type Vec3 } from '../src/core/project';
import { createDefaultPovLegRig, createPovLegRig } from '../src/core/phoneFeet';
import { buildMannequin } from '../src/scene/mannequin';
import type { MotionSample } from '../src/core/phoneMotion';

const baseline = Object.fromEntries(BONES.map(bone => [bone.id, [...bone.rest] as Vec3]));
const identity: MotionSample = { time: 0, position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
function worldRotation(object: Object3D) {
  const rotation = object.quaternion.clone();
  for (let parent = object.parent; parent; parent = parent.parent) rotation.premultiply(parent.quaternion);
  return rotation.normalize();
}

describe('POV leg IK on the loaded character', () => {
  let model: ReturnType<typeof buildMannequin>;
  beforeAll(async () => {
    const bytes = await readFile('public/models/humanoid.glb');
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    model = buildMannequin(gltf.scene);
  });
  afterAll(() => model.dispose());

  it.each<Vec3>([[1, 1, 1], [1, 2, 1], [2, 1, 1], [.5, 2, 3]])('plants reachable feet through imported bind axes with scale %j', (...values) => {
    const scale = values as Vec3, rig = model.createPovLegRig();
    const originalRoot = model.root.matrixWorld.clone(), originalJoints = Object.fromEntries(BONES.map(bone => [bone.id, model.readJointPose(bone.id)]));
    const start: MotionSample = { time: 0, position: [3, .5, -4], quaternion: toQuaternion([0, 43, 0]).toArray() };
    const targets = rig.feet(start, baseline, scale), savedTargets = structuredClone(targets);
    const displacement = new Vector3(0, -.075, .12).multiply(new Vector3(...scale)).applyQuaternion(new Quaternion(...start.quaternion));
    const moved: MotionSample = { ...start, position: new Vector3(...start.position).add(displacement).toArray() };
    const joints = rig.solve(moved, baseline, scale, targets);
    expect(targets).toEqual(savedTargets);
    expect(model.root.matrixWorld.elements).toEqual(originalRoot.elements);
    for (const bone of BONES) expect(model.readJointPose(bone.id)).toEqual(originalJoints[bone.id]);

    // Verify the actual visible skeleton after applying returned editor values.
    model.root.position.fromArray(moved.position); model.root.quaternion.fromArray(moved.quaternion); model.root.scale.fromArray(scale);
    for (const bone of BONES) model.setJointPose(bone.id, joints[bone.id]);
    model.root.updateMatrixWorld(true);
    for (const side of ['L', 'R'] as const) {
      const foot = model.bones.get(`foot.${side}`)!;
      expect(foot.getWorldPosition(new Vector3()).distanceTo(new Vector3(...targets[side].position))).toBeLessThan(1e-5);
      expect(worldRotation(foot).angleTo(new Quaternion(...targets[side].quaternion))).toBeLessThan(1e-5);
    }
  });
});

describe('POV leg IK reach limits', () => {
  it('keeps coincident and unreachable ankle targets finite without stretching the leg', () => {
    const rig = createDefaultPovLegRig(), targets = rig.feet(identity, baseline, [1, 1, 1]);
    targets.L.position = [.12, .98, 0];
    targets.R.position = [100, 100, -100];
    const joints = rig.solve(identity, baseline, [1, 1, 1], targets), actual = rig.feet(identity, joints, [1, 1, 1]);
    expect(Object.values(joints).flat().every(Number.isFinite)).toBe(true);
    expect(new Vector3(...actual.L.position).distanceTo(new Vector3(...targets.L.position))).toBeLessThan(1e-5);
    const rightHip = new Vector3(-.12, .98, 0);
    expect(new Vector3(...actual.R.position).distanceTo(rightHip)).toBeCloseTo(.86, 5);
    const reached = new Vector3(...actual.R.position).sub(rightHip).normalize();
    const requested = new Vector3(...targets.R.position).sub(rightHip).normalize();
    expect(reached.distanceTo(requested)).toBeLessThan(1e-5);
  });

  it('retains a finite calibrated pose when a malformed rig has a zero-length segment', () => {
    const root = new Object3D(), bones = new Map<string, Bone>();
    const controls = new Map<string, { apply(value: Vec3): void; read(): Vec3 }>();
    for (const definition of BONES) {
      const bone = new Bone(); bone.position.fromArray(definition.offset);
      if (definition.id === 'shin.L') bone.position.set(0, 0, 0);
      (definition.parent ? bones.get(definition.parent)! : root).add(bone); bones.set(definition.id, bone);
      controls.set(definition.id, { apply: value => bone.quaternion.copy(toQuaternion(value)), read: () => fromQuaternion(bone.quaternion) });
    }
    const rig = createPovLegRig(root, bones, controls), targets = rig.feet(identity, baseline, [1, 1, 1]);
    targets.L.position = [5, -5, 5];
    const joints = rig.solve(identity, baseline, [1, 1, 1], targets);
    expect(Object.values(joints).flat().every(Number.isFinite)).toBe(true);
    for (const part of ['thigh', 'shin', 'foot']) expect(joints[`${part}.L`]).toEqual(baseline[`${part}.L`]);
  });
});
