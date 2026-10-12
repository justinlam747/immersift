import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { boneName } from '../src/core/characterRig';
import { FINGERS, FINGER_JOINTS } from '../src/core/fingerRig';
import type { HandArticulation } from '../src/core/handPose';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import { alignPhonePov } from '../src/core/phonePov';
import type { HandSnapshot } from '../src/core/phoneHands';
import { buildMannequin } from '../src/scene/mannequin';
import { applyHandIk, continuousElbowPole } from '../src/scene/handIk';

async function model() {
  const bytes = await readFile('public/models/humanoid.glb');
  return buildMannequin((await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene);
}
const articulation = (angles: Vec3 = [0, 0, 0]): HandArticulation => ({ curls: Object.fromEntries(FINGERS.map(finger => [finger, [...angles]])) as HandArticulation['curls'] });
it('keeps the elbow bend continuous as the hand passes the preferred elbow axis', () => {
  const preferred = new Vector3(.6, -1, -.15);
  let previous: Vector3 | undefined;
  for (let frame = 0; frame < 120; frame++) {
    const direction = preferred.clone().add(new Vector3((frame - 60) * .001, 0, 0)).normalize();
    const pole = continuousElbowPole(direction, preferred, previous, 1 / 60);
    expect(pole.toArray().every(Number.isFinite)).toBe(true);
    expect(pole.length()).toBeCloseTo(1);
    expect(Math.abs(pole.dot(direction))).toBeLessThan(.00001);
    if (previous) expect(previous.angleTo(pole)).toBeLessThan(.08);
    previous = pole;
  }
});
function palmFrame(rig: Awaited<ReturnType<typeof model>>, side: 'L' | 'R') {
  const wrist = rig.bones.get(`hand.${side}`)!.getWorldPosition(new Vector3());
  const x = rig.bones.get(`finger.index.1.${side}`)!.getWorldPosition(new Vector3()).sub(rig.bones.get(`finger.pinky.1.${side}`)!.getWorldPosition(new Vector3())).normalize();
  const y = rig.bones.get(`finger.middle.1.${side}`)!.getWorldPosition(new Vector3()).sub(wrist); y.addScaledVector(x, -y.dot(x)).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, new Vector3().crossVectors(x, y)));
}
it.each(['L', 'R'] as const)('straightens open fingers and bends each %s finger toward its palm', async side => {
  const rig = await model();
  try {
    rig.handRetarget.apply(side, articulation());
    const base = rig.bones.get(`finger.index.1.${side}`)!, middle = rig.bones.get(`finger.index.2.${side}`)!, distal = rig.bones.get(`finger.index.3.${side}`)!;
    const a = middle.getWorldPosition(new Vector3()).sub(base.getWorldPosition(new Vector3())).normalize();
    const b = distal.getWorldPosition(new Vector3()).sub(middle.getWorldPosition(new Vector3())).normalize();
    expect(a.angleTo(b)).toBeLessThan(.00001);
    const open = distal.getWorldPosition(new Vector3());
    const openTips = new Map(FINGERS.map(finger => [finger, rig.bones.get(`finger.${finger}.3.${side}`)!.getWorldPosition(new Vector3())]));
    const palm = new Vector3(0, 0, side === 'L' ? -1 : 1).applyQuaternion(palmFrame(rig, side));
    const opposite = rig.bones.get(`finger.index.2.${side === 'L' ? 'R' : 'L'}`)!.quaternion.clone();
    rig.handRetarget.apply(side, articulation([.6, .9, .5]));
    for (const finger of FINGERS) {
      expect(rig.bones.get(`finger.${finger}.3.${side}`)!.getWorldPosition(new Vector3()).sub(openTips.get(finger)!).dot(palm)).toBeGreaterThan(.005);
    }
    expect(rig.bones.get(`finger.index.2.${side === 'L' ? 'R' : 'L'}`)!.quaternion.toArray()).toEqual(opposite.toArray());
    rig.handRetarget.apply(side, articulation());
    expect(distal.getWorldPosition(new Vector3()).distanceTo(open)).toBeLessThan(.00001);
  } finally { rig.dispose(); }
});
it('maps palm orientation through the rig frame and records adapter rotations that replay the same bone pose', async () => {
  const rig = await model();
  try {
    const baseline = Object.fromEntries([...BONES, ...FINGER_JOINTS].map(bone => [bone.id, [0, 0, 0] as Vec3]));
    const packet = { type: 'pose' as const, version: 1 as const, seq: 1, time: 0, tracking: 'normal' as const, position: [0, 0, 0] as Vec3, quaternion: [0, 0, 0, 1] as [number, number, number, number] };
    const performance = { ...alignPhonePov(packet, { position: [0, 0, 0], rotation: [0, 0, 0] })(packet)!, scale: [1, 1, 1] as Vec3, joints: baseline };
    const orientation = new Quaternion().setFromEuler(new Euler(.3, -.5, .8));
    const pose = { ...articulation([.6, .9, .5]), palmQuaternion: orientation.toArray() };
    const target: HandSnapshot = { side: 'Left', phase: 'visible', weight: 1, target: [.3, 1.5, .3], screen: [.5, .5], velocity: [0, 0], landmarks: [], confidence: .95, articulation: pose };
    const joints = applyHandIk(rig, performance, [target]);
    expect(palmFrame(rig, 'L').angleTo(orientation)).toBeLessThan(.00001);
    const saved = new Map([...rig.bones].map(([id, bone]) => [id, bone.quaternion.clone()]));
    const serialized = JSON.parse(JSON.stringify(joints)) as Record<string, Vec3>;
    for (const [id, rotation] of Object.entries(serialized)) rig.setJointPose(id, rotation);
    for (const id of ['hand.L', ...FINGER_JOINTS.filter(joint => joint.side === 'L').map(joint => joint.id)]) {
      expect(rig.bones.get(id)!.quaternion.angleTo(saved.get(id)!.normalize())).toBeLessThan(.00001);
      expect(joints[id].every(Number.isFinite)).toBe(true);
    }
    expect(joints['finger.index.2.R']).toEqual([0, 0, 0]);
    const noTracking = applyHandIk(rig, performance, []);
    expect(noTracking['finger.index.2.L']).toEqual([0, 0, 0]);
    expect(toQuaternion(rig.readJointPose('finger.index.2.L')).angleTo(toQuaternion([0, 0, 0]))).toBeLessThan(.00001);
  } finally { rig.dispose(); }
});
it.each([false, true])('keeps complete finger chains moving with a partial finger rig, single chain: %s', async singleChain => {
  const bytes = await readFile('public/models/humanoid.glb');
  const asset = (await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene;
  asset.traverse(object => {
    const joint = FINGER_JOINTS.find(joint => boneName(joint.aliases[0]) === boneName(object.name));
    if (joint?.side === 'L' && (singleChain ? joint.finger !== 'middle' : joint.finger === 'pinky')) object.name = `unmapped-${object.name}`;
  });
  const rig = buildMannequin(asset);
  try {
    rig.handRetarget.apply('L', articulation());
    const before = rig.bones.get('finger.middle.2.L')!.quaternion.clone();
    const changed = rig.handRetarget.apply('L', articulation([.6, .9, .5]));
    expect(changed).toContain('finger.middle.2.L');
    expect(changed.some(id => id.startsWith('finger.pinky.'))).toBe(false);
    expect(rig.bones.get('finger.middle.2.L')!.quaternion.angleTo(before)).toBeGreaterThan(.5);
  } finally { rig.dispose(); }
});
