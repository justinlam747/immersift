// Bake CC0 Quaternius clips into portable editor rotations. Usage: npx tsx scripts/prepare-locomotion.ts <UAL1_Standard.glb>
import { readFileSync, writeFileSync } from 'node:fs';
import { AnimationMixer, Bone, Box3, PropertyBinding, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BONES, toQuaternion } from '../src/core/project';
import { CHARACTER_BONES } from '../src/core/characterRig';
import { createJointAdapter } from '../src/scene/rigAdapter';

const load = async (path: string) => {
  const bytes = readFileSync(path);
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
};
const [source, target] = await Promise.all([load(process.argv[2]), load('public/models/humanoid.glb')]);
const aliases: Record<string, string> = { hips: 'pelvis', spine: 'spine_01', chest: 'spine_03', neck: 'neck_01', head: 'Head' };
for (const side of ['L', 'R']) for (const [id, name] of Object.entries({ arm: 'upperarm', forearm: 'lowerarm', hand: 'hand', thigh: 'thigh', shin: 'calf', foot: 'foot' })) aliases[`${id}.${side}`] = `${name}_${side.toLowerCase()}`;
const sourceBones = new Map<string, Bone>(), targetBones = new Map<string, Bone>();
for (const definition of BONES) {
  const a = source.scene.getObjectByName(aliases[definition.id]), b = target.scene.getObjectByName(PropertyBinding.sanitizeNodeName(CHARACTER_BONES[definition.id][0]));
  if (!(a instanceof Bone) || !(b instanceof Bone)) throw new Error(`Missing ${definition.id}`);
  sourceBones.set(definition.id, a); targetBones.set(definition.id, b);
}
const mixer = new AnimationMixer(source.scene);
const idle = source.animations.find(clip => clip.name === 'Idle_Loop')!;
mixer.clipAction(idle).play(); mixer.setTime(0); source.scene.updateMatrixWorld(true); target.scene.updateMatrixWorld(true);
const neutral = new Map(BONES.map(def => [def.id, { source: sourceBones.get(def.id)!.getWorldQuaternion(new Quaternion()).invert(), target: targetBones.get(def.id)!.getWorldQuaternion(new Quaternion()) }]));
const adapters = new Map(BONES.map(def => [def.id, createJointAdapter(targetBones.get(def.id)!, def.rest)]));
const neutralHips = sourceBones.get('hips')!.getWorldPosition(new Vector3());
const normalization = 1.9 / new Box3().setFromObject(source.scene).getSize(new Vector3()).y;
const names = { idle: 'Idle_Loop', walk: 'Walk_Loop', jog: 'Jog_Fwd_Loop', run: 'Sprint_Loop' };
const clips = Object.fromEntries(Object.entries(names).map(([mode, name]) => {
  const clip = source.animations.find(value => value.name === name);
  if (!clip) throw new Error(`Missing ${name}`);
  mixer.stopAllAction(); mixer.clipAction(clip).play();
  const count = Math.ceil(clip.duration * 60);
  const offsets: number[][] = [];
  const frames = Array.from({ length: count + 1 }, (_, frame) => {
    mixer.setTime(Math.min(frame / count * clip.duration, clip.duration - 1e-6)); source.scene.updateMatrixWorld(true);
    offsets.push(sourceBones.get('hips')!.getWorldPosition(new Vector3()).sub(neutralHips).multiplyScalar(normalization).toArray().map(value => Number(value.toFixed(6))));
    // Parent-first order lets world-space retargeting absorb extra spine/shoulder bones.
    for (const definition of BONES) {
      const bone = targetBones.get(definition.id)!, rest = neutral.get(definition.id)!;
      const world = sourceBones.get(definition.id)!.getWorldQuaternion(new Quaternion()).multiply(rest.source).multiply(rest.target);
      bone.quaternion.copy(bone.parent!.getWorldQuaternion(new Quaternion()).invert().multiply(world)); bone.updateMatrixWorld(true);
    }
    return BONES.map(def => toQuaternion(adapters.get(def.id)!.read()).toArray().map(value => Number(value.toFixed(6))));
  });
  return [mode, { name, duration: clip.duration, frames, offsets }];
}));
writeFileSync('src/core/locomotionClips.json', JSON.stringify({ source: 'Quaternius Universal Animation Library Standard v3, CC0', bones: BONES.map(b => b.id), clips }));
console.log(Object.fromEntries(Object.entries(clips).map(([mode, clip]) => [mode, { name: clip.name, frames: clip.frames.length }])));
