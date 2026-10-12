import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FINGER_JOINTS, mapFingerBones } from '../src/core/fingerRig';
import { BONES, toQuaternion } from '../src/core/project';
import { buildMannequin } from '../src/scene/mannequin';
import { characterFixture } from './fixtures/character';

const parse = (buffer: Buffer) => new GLTFLoader().parseAsync(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), '');

it('maps all finger joints with default and namespaced Mixamo aliases', () => {
  for (const alias of [0, 1]) {
    const source = FINGER_JOINTS.map(joint => ({ name: alias ? `mixamorig:${joint.aliases[alias]}` : joint.aliases[alias], value: joint.id }));
    const mapped = mapFingerBones(source);
    expect(mapped.size).toBe(30);
    for (const joint of FINGER_JOINTS) expect(mapped.get(joint.id)).toBe(joint.id);
  }
});

it('keeps incomplete and ambiguous finger chains optional', () => {
  const source = FINGER_JOINTS.map(joint => ({ name: joint.aliases[0], value: joint.id }));
  expect(mapFingerBones([]).size).toBe(0);
  const partial = source.filter(bone => bone.value !== 'finger.index.3.L');
  const mapped = mapFingerBones(partial);
  expect(mapped.size).toBe(27);
  expect([...mapped.keys()].some(id => id.startsWith('finger.index.') && id.endsWith('.L'))).toBe(false);
  const duplicateAlias = { name: 'mixamorig:RightHandThumb2', value: 'duplicate-thumb' };
  const ambiguous = mapFingerBones([...source, duplicateAlias]);
  expect(ambiguous.size).toBe(27);
  expect(ambiguous.has('finger.thumb.1.R')).toBe(false);
  const duplicateValue = source.map(bone => bone.value.startsWith('finger.ring.') && bone.value.endsWith('.R') ? { ...bone, value: 'shared-bone' } : bone);
  expect(mapFingerBones(duplicateValue).size).toBe(27);
});

it('adapts Mixamo finger rotations and leaves their editor selection on the major hand', async () => {
  const source = await readFile('public/models/humanoid.glb');
  const bytes = await characterFixture(document => {
    for (const node of document.nodes) {
      const joint = FINGER_JOINTS.find(joint => joint.aliases[0] === node.name);
      if (joint) node.name = `mixamorig:${joint.aliases[1]}`;
    }
  });
  const [{ scene: reference }, { scene: asset }] = await Promise.all([parse(source), parse(bytes)]);
  const model = buildMannequin(asset, { assetId: 'mixamo-fingers', reference });
  try {
    expect(model.bones.size).toBe(BONES.length + 30);
    expect([...model.markers.keys()]).toEqual(BONES.map(bone => bone.id));
    for (const joint of FINGER_JOINTS) {
      const value: [number, number, number] = [20, -35, 15];
      const neutral = model.bones.get(joint.id)!.quaternion.clone().normalize();
      model.setJointPose(joint.id, value);
      expect(toQuaternion(model.readJointPose(joint.id)).angleTo(toQuaternion(value))).toBeLessThan(.00001);
      model.setJointPose(joint.id, [0, 0, 0]);
      expect(model.bones.get(joint.id)!.quaternion.angleTo(neutral)).toBeLessThan(.00001);
    }
    model.highlightJoint('hand.L');
    expect(model.meshes.some(mesh => Array.from(mesh.geometry.getAttribute('compositionPartWeight').array).some(weight => weight > .5))).toBe(true);
    expect(model.getPartBounds('hand.L').isEmpty()).toBe(false);
  } finally { model.dispose(); }
});

it('loads a custom character without named fingers and ignores a broken default finger hierarchy', async () => {
  const source = await readFile('public/models/humanoid.glb');
  const bytes = await characterFixture(document => {
    for (const node of document.nodes) if (FINGER_JOINTS.some(joint => joint.aliases[0] === node.name)) node.name = `unmapped-${node.name}`;
  });
  const [{ scene: reference }, { scene: asset }, { scene: broken }] = await Promise.all([parse(source), parse(bytes), parse(source)]);
  const model = buildMannequin(asset, { assetId: 'no-fingers', reference });
  let brokenModel: ReturnType<typeof buildMannequin> | undefined;
  try {
    expect(model.bones.size).toBe(BONES.length);
    expect(() => model.setJointPose('finger.index.1.L', [45, 0, 0])).not.toThrow();
    expect(model.readJointPose('finger.index.1.L')).toEqual([0, 0, 0]);
    const middle = broken.getObjectByName('DEF-f_index02L') ?? broken.getObjectByName('DEF-f_index.02.L');
    const hand = broken.getObjectByName('DEF-handL') ?? broken.getObjectByName('DEF-hand.L');
    expect(middle).toBeDefined(); expect(hand).toBeDefined();
    hand!.attach(middle!);
    brokenModel = buildMannequin(broken);
    expect(brokenModel.bones.size).toBe(BONES.length + 27);
    expect(brokenModel.bones.has('finger.index.1.L')).toBe(false);
    expect(brokenModel.bones.has('finger.middle.1.L')).toBe(true);
  } finally { model.dispose(); brokenModel?.dispose(); }
});
