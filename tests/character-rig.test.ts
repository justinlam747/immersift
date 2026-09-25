import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { Bone, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { characterFixture } from './fixtures/character';
import { inspectCharacter } from '../src/core/characterAsset';
import { inspectModel } from '../src/core/modelAsset';
import { mapCharacterBones } from '../src/core/characterRig';
import { buildMannequin } from '../src/scene/mannequin';
import { BONES, toQuaternion } from '../src/core/project';

it.each([0, Math.PI / 2, -Math.PI / 2])('normalizes a Mixamo T-pose facing %s radians and preserves rotations and materials', async yaw => {
  const source = await readFile('public/models/humanoid.glb'), bytes = await characterFixture();
  expect(() => inspectModel(bytes)).toThrow(); expect(() => inspectCharacter(bytes)).not.toThrow();
  const parse = (buffer: Buffer) => new GLTFLoader().parseAsync(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), '');
  const [{ scene: reference }, { scene: asset }] = await Promise.all([parse(source), parse(bytes)]);
  asset.rotation.y = yaw;
  const imported: { name: string; value: Bone }[] = [];
  asset.traverse(object => { if (object instanceof Bone) imported.push({ name: object.name, value: object }); });
  const bones = mapCharacterBones(imported);
  for (const [id, angle] of [['arm.L', -1.2], ['arm.R', 1.2]] as const) bones.get(id)!.quaternion.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle));
  asset.updateMatrixWorld(true);
  const model = buildMannequin(asset, { assetId: 'test-character', reference }), baseline = buildMannequin(reference);
  try {
    const shoulderAxis = (rig: typeof model) => rig.bones.get('arm.L')!.getWorldPosition(new Vector3()).sub(rig.bones.get('arm.R')!.getWorldPosition(new Vector3())).normalize();
    expect(shoulderAxis(model).distanceTo(shoulderAxis(baseline))).toBeLessThan(.00001);
    for (const [parent, child] of [['arm.L', 'forearm.L'], ['arm.R', 'forearm.R'], ['thigh.L', 'shin.L']]) {
      const direction = (rig: typeof model) => rig.bones.get(child)!.getWorldPosition(new Vector3()).sub(rig.bones.get(parent)!.getWorldPosition(new Vector3())).normalize();
      expect(direction(model).distanceTo(direction(baseline))).toBeLessThan(.00001);
    }
    for (const bone of BONES) {
      const pose: [number, number, number] = [25, -15, 45]; model.setJointPose(bone.id, pose);
      expect(toQuaternion(model.readJointPose(bone.id)).angleTo(toQuaternion(pose))).toBeLessThan(.00001);
      model.setJointPose(bone.id, bone.rest);
    }
    await model.appearance.ready();
    const material = model.meshes[0].material as MeshStandardMaterial;
    expect(material.color.r).toBeCloseTo(.75); expect(material.color.g).toBeCloseTo(.025);
  } finally { model.dispose(); baseline.dispose(); }
});
