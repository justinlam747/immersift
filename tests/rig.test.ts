import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { Bone, Box3, Group, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BONES, defaultValue, makeProject, sample, toQuaternion, type Vec3 } from '../src/core/project';
import { createJointAdapter } from '../src/scene/rigAdapter';
import { buildMannequin } from '../src/scene/mannequin';
import { gizmoSizeForPart } from '../src/scene/gizmoSize';
import { FINGER_JOINTS } from '../src/core/fingerRig';

describe('imported humanoid', () => {
  it('applies additive pelvis offsets in model coordinates and restores the neutral rig', async () => {
    const bytes = await readFile('public/models/humanoid.glb');
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    const model = buildMannequin(gltf.scene);
    model.root.position.set(2, 0, -3); model.root.quaternion.copy(toQuaternion([0, 80, 0])); model.root.scale.set(2, 2, 2);
    model.setJointPose('hips', [10, 15, 5]); model.root.updateMatrixWorld(true);
    const original = model.bones.get('hips')!.getWorldPosition(new Vector3());
    model.setHipsOffset([.04, .03, -.02]); model.root.updateMatrixWorld(true);
    const difference = model.bones.get('hips')!.getWorldPosition(new Vector3()).sub(original);
    const expected = new Vector3(.04, .03, -.02).multiplyScalar(2).applyQuaternion(model.root.quaternion);
    expect(difference.distanceTo(expected)).toBeLessThan(1e-7);
    model.setHipsOffset([0, 0, 0]); model.root.updateMatrixWorld(true);
    expect(model.bones.get('hips')!.getWorldPosition(new Vector3()).distanceTo(original)).toBeLessThan(1e-7);
    model.dispose();
  });
  it('preserves the skinned asset and maps the existing editor controls', async () => {
    const bytes = await readFile('public/models/humanoid.glb');
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    expect(gltf.animations).toHaveLength(0);
    const model = buildMannequin(gltf.scene);
    expect(model.bones.size).toBe(BONES.length + FINGER_JOINTS.length);
    expect(model.markers.size).toBe(BONES.length);
    for (const joint of FINGER_JOINTS) {
      expect(model.bones.has(joint.id)).toBe(true);
      expect(toQuaternion(model.readJointPose(joint.id)).angleTo(new Quaternion())).toBeLessThan(.00001);
      const neutral = model.bones.get(joint.id)!.quaternion.clone().normalize();
      model.setJointPose(joint.id, [25, -15, 10]);
      expect(toQuaternion(model.readJointPose(joint.id)).angleTo(toQuaternion([25, -15, 10]))).toBeLessThan(.00001);
      model.setJointPose(joint.id, [0, 0, 0]);
      expect(model.bones.get(joint.id)!.quaternion.angleTo(neutral)).toBeLessThan(.00001);
    }
    expect(model.meshes.length).toBeGreaterThan(0);
    expect(model.meshes[0].skeleton.bones.length).toBeGreaterThan(BONES.length);
    model.highlightJoint('head');
    const selectedHead = model.meshes.map(mesh => Array.from(mesh.geometry.getAttribute('compositionPartWeight').array));
    const highlightedVertices = selectedHead.flat().filter(weight => weight > .5).length;
    expect(highlightedVertices).toBeGreaterThan(0);
    expect(highlightedVertices).toBeLessThan(selectedHead.flat().length / 2);
    model.highlightJoint('hand.L');
    const selectedHand = model.meshes.flatMap(mesh => Array.from(mesh.geometry.getAttribute('compositionPartWeight').array));
    expect(selectedHand.some(weight => weight > .5)).toBe(true);
    expect(selectedHand).not.toEqual(selectedHead.flat());
    model.highlightJoint(null);
    expect(model.meshes.every(mesh => Array.from(mesh.geometry.getAttribute('compositionPartWeight').array).every(weight => weight === 0))).toBe(true);
    model.root.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(model.root);
    expect(bounds.min.y).toBeCloseTo(0, 2);
    expect(bounds.max.y).toBeCloseTo(1.9, 2);
    const headSize = model.getPartBounds('head').getSize(new Vector3());
    const chestSize = model.getPartBounds('chest').getSize(new Vector3());
    expect(Math.max(headSize.x, headSize.y, headSize.z)).toBeLessThan(Math.max(chestSize.x, chestSize.y, chestSize.z));
    model.root.scale.setScalar(2);
    const scaledHead = model.getPartBounds('head').getSize(new Vector3());
    expect(scaledHead.y).toBeCloseTo(headSize.y * 2, 4);
    model.root.scale.setScalar(1); model.root.updateMatrixWorld(true);
    const hand = model.bones.get('hand.L')!;
    const start = hand.getWorldPosition(new Vector3());
    const original = model.bones.get('forearm.L')!.quaternion.clone().normalize();
    model.setJointPose('forearm.L', [-65, 0, 0]);
    model.root.updateMatrixWorld(true);
    expect(hand.getWorldPosition(new Vector3()).distanceTo(start)).toBeGreaterThan(.1);
    expect(toQuaternion(model.readJointPose('forearm.L')).angleTo(toQuaternion([-65, 0, 0]))).toBeLessThan(.00001);
    model.setJointPose('forearm.L', defaultValue('forearm.L', 'rotation'));
    expect(model.bones.get('forearm.L')!.quaternion.angleTo(original)).toBeLessThan(.00001);
    model.dispose();
  });

  it('round-trips rotations through nontrivial imported bind axes', () => {
    const group = new Group(); group.rotation.set(.4, .8, -.2);
    const bone = new Bone(); bone.rotation.set(-.7, .5, 1.1); group.add(bone); group.updateMatrixWorld(true);
    const original = bone.quaternion.clone();
    const adapter = createJointAdapter(bone, [0, 0, 12]);
    adapter.apply([0, 0, 12]);
    expect(bone.quaternion.angleTo(original)).toBeLessThan(.00001);
    adapter.apply([25, -35, 60]);
    expect(toQuaternion(adapter.read()).angleTo(toQuaternion([25, -35, 60]))).toBeLessThan(.00001);
    // A gizmo edits the source bone directly. Reading then applying must not jump.
    bone.quaternion.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .3));
    const edited = bone.quaternion.clone();
    adapter.apply(adapter.read());
    expect(bone.quaternion.angleTo(edited)).toBeLessThan(.00001);
  });

  it('keeps reused pose conversions isolated across adapters, inputs and repeated reads', () => {
    const group = new Group(); group.rotation.set(.4, -.3, .8);
    const first = new Bone(), second = new Bone(); first.rotation.set(-.5, .4, .2); second.rotation.set(.7, -.2, -.9);
    group.add(first, second); group.updateMatrixWorld(true);
    const a = createJointAdapter(first, [5, 10, 15]), b = createJointAdapter(second, [-10, 20, -30]);
    const values: Vec3[] = [[35, -45, 90], [-720, 95, 540], [0, -90, 180], [15, 30, -60]];
    const inputs = structuredClone(values);
    for (const value of values) {
      a.apply(value); const pose = first.quaternion.clone(), read = a.read();
      b.apply([-value[0], value[1] / 2, value[2] + 10]);
      a.apply(a.read());
      expect(first.quaternion.angleTo(pose)).toBeLessThan(.00001);
      expect(toQuaternion(read).angleTo(toQuaternion(value))).toBeLessThan(.00001);
      expect(toQuaternion(b.read()).angleTo(toQuaternion([-value[0], value[1] / 2, value[2] + 10]))).toBeLessThan(.00001);
      read[0] = 999;
      expect(toQuaternion(a.read()).angleTo(toQuaternion(value))).toBeLessThan(.00001);
    }
    expect(values).toEqual(inputs);
  });

  it('sizes gizmos to body parts and retains a usable touch minimum', () => {
    const head = gizmoSizeForPart(.3, 4, 38, 1, 900);
    const chest = gizmoSizeForPart(.6, 4, 38, 1, 900);
    expect(head).toBeCloseTo(chest / 2, 4);
    expect(gizmoSizeForPart(.3, 8, 38, 1, 900)).toBeCloseTo(head / 2, 4);
    expect(gizmoSizeForPart(.01, 4, 38, 1, 900, true)).toBeGreaterThan(gizmoSizeForPart(.01, 4, 38, 1, 900, false));
  });
});
