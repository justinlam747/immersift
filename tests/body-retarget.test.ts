import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { Bone, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BONES, toQuaternion } from '../src/core/project';
import { validBodyPoseObservation, type BodyPoseObservation } from '../src/core/bodyPose';
import { buildMannequin, type Mannequin } from '../src/scene/mannequin';
import { characterFixture } from './fixtures/character';
import { bodyPoseFixture } from './fixtures/bodyPose';

async function rig(imported = false) {
  const loader = new GLTFLoader(), bytes = await readFile('public/models/humanoid.glb');
  const parse = (data: Buffer) => loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const { scene: reference } = await parse(bytes);
  if (!imported) return buildMannequin(reference);
  const { scene: asset } = await parse(await characterFixture());
  asset.rotation.y = .8;
  return buildMannequin(asset, { assetId: 'imported-body-test', reference });
}
const modelPoint = (model: Mannequin, bone: Bone) => model.root.worldToLocal(bone.getWorldPosition(new Vector3()));
function direction(model: Mannequin, parent: string, child: string | Bone) {
  return modelPoint(model, typeof child === 'string' ? model.bones.get(child)! : child)
    .sub(modelPoint(model, model.bones.get(parent)!)).normalize();
}
const posePoint = (pose: BodyPoseObservation, index: number) => {
  const value = pose.worldLandmarks[index]; return new Vector3(value.x, -value.y, -value.z);
};
const poseDirection = (pose: BodyPoseObservation, start: number, end: number) => posePoint(pose, end).sub(posePoint(pose, start)).normalize();
const localPose = (model: Mannequin) => new Map([...model.bones].map(([id, bone]) => [id, bone.quaternion.clone().normalize()]));

describe('full body landmark retargeting', () => {
  it.each([false, true])('maps asymmetric arms, bent knees and feet through the %s imported rig axes', async imported => {
    const model = await rig(imported), observation = bodyPoseFixture();
    try {
      model.root.position.set(4, -.2, -3); model.root.rotation.set(.2, 1.1, -.1); model.root.scale.setScalar(1.8);
      const originalRoot = { position: model.root.position.clone(), quaternion: model.root.quaternion.clone(), scale: model.root.scale.clone() };
      model.setJointPose('finger.index.1.L', [20, -10, 35]);
      model.setJointPose('spine', [5, 12, -8]);
      const finger = model.bones.get('finger.index.1.L')!.quaternion.clone(), spine = model.bones.get('spine')!.quaternion.clone();
      const result = model.retargetBody(observation)!; model.root.updateMatrixWorld(true);
      for (const [parent, child, start, end] of [
        ['arm.L', 'forearm.L', 11, 13], ['forearm.L', 'hand.L', 13, 15],
        ['arm.R', 'forearm.R', 12, 14], ['forearm.R', 'hand.R', 14, 16],
        ['thigh.L', 'shin.L', 23, 25], ['shin.L', 'foot.L', 25, 27],
        ['thigh.R', 'shin.R', 24, 26], ['shin.R', 'foot.R', 26, 28],
      ] as const) expect(direction(model, parent, child).distanceTo(poseDirection(observation, start, end))).toBeLessThan(1e-5);
      for (const [side, ankle, toe] of [['L', 27, 31], ['R', 28, 32]] as const) {
        const foot = model.bones.get(`foot.${side}`)!, child = foot.children.find(value => value instanceof Bone) as Bone;
        expect(direction(model, `foot.${side}`, child).distanceTo(poseDirection(observation, ankle, toe))).toBeLessThan(1e-5);
      }
      expect(Object.keys(result)).toHaveLength(16);
      expect(Object.values(result).every(value => value.every(Number.isFinite))).toBe(true);
      expect(toQuaternion(result['thigh.L']).angleTo(toQuaternion(result['thigh.R']))).toBeGreaterThan(.1);
      expect(model.bones.get('finger.index.1.L')!.quaternion.angleTo(finger)).toBeLessThan(1e-7);
      expect(model.bones.get('spine')!.quaternion.angleTo(spine)).toBeLessThan(1e-7);
      expect(model.root.position.equals(originalRoot.position)).toBe(true);
      expect(model.root.quaternion.angleTo(originalRoot.quaternion)).toBeLessThan(1e-7);
      expect(model.root.scale.equals(originalRoot.scale)).toBe(true);
    } finally { model.dispose(); }
  });

  it.each([false, true])('captures portable rotations and replays them without drift on the %s imported rig', async imported => {
    const model = await rig(imported);
    try {
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .5)
        .premultiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.3));
      const result = model.retargetBody(bodyPoseFixture(rotation))!;
      const solved = localPose(model);
      model.root.updateMatrixWorld(true);
      const shoulderAxis = modelPoint(model, model.bones.get('arm.L')!).sub(modelPoint(model, model.bones.get('arm.R')!)).normalize();
      const observedShoulderAxis = posePoint(bodyPoseFixture(rotation), 11).sub(posePoint(bodyPoseFixture(rotation), 12)).normalize();
      expect(shoulderAxis.dot(observedShoulderAxis)).toBeGreaterThan(.99);
      expect(toQuaternion(result.hips).angleTo(new Quaternion())).toBeGreaterThan(.2);
      expect(toQuaternion(result.chest).angleTo(new Quaternion())).toBeGreaterThan(.1);
      for (const bone of BONES) model.setJointPose(bone.id, bone.rest);
      for (const [id, pose] of Object.entries(result)) model.setJointPose(id, pose);
      for (const [id, quaternion] of solved) expect(model.bones.get(id)!.quaternion.clone().normalize().angleTo(quaternion)).toBeLessThan(1e-6);
      const again = model.retargetBody(bodyPoseFixture(rotation))!;
      for (const id of Object.keys(result)) expect(toQuaternion(again[id]).angleTo(toQuaternion(result[id]))).toBeLessThan(1e-6);
    } finally { model.dispose(); }
  });

  it.each([false, true])('produces the same portable pose under uniform and nonuniform root scale on the %s imported rig', async imported => {
    const model = await rig(imported), observation = bodyPoseFixture();
    try {
      const first = model.retargetBody(observation)!;
      for (const scale of [[2.4, 2.4, 2.4], [2, .5, 1], [.5, 3, 2]] as const) {
        for (const bone of BONES) model.setJointPose(bone.id, bone.rest);
        model.root.position.set(-8, 4, 11); model.root.rotation.set(.3, -1.7, .2); model.root.scale.set(scale[0], scale[1], scale[2]);
        model.root.updateMatrixWorld(true);
        const before = { position: model.root.position.clone(), quaternion: model.root.quaternion.clone(),
          scale: model.root.scale.clone(), matrix: model.root.matrixWorld.clone() };
        const transformed = model.retargetBody(observation)!;
        for (const id of Object.keys(first)) expect(toQuaternion(transformed[id]).angleTo(toQuaternion(first[id]))).toBeLessThan(1e-6);
        expect(model.root.position.equals(before.position)).toBe(true);
        expect(model.root.quaternion.equals(before.quaternion)).toBe(true);
        expect(model.root.scale.equals(before.scale)).toBe(true);
        expect(model.root.matrixWorld.equals(before.matrix)).toBe(true);
      }
    } finally { model.dispose(); }
  });

  it('maps a confident head turn and preserves the authored head when facial geometry becomes hidden', async () => {
    const model = await rig(), observation = bodyPoseFixture();
    try {
      model.retargetBody(observation);
      const original = model.bones.get('head')!.getWorldQuaternion(new Quaternion()).normalize();
      const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .5)
        .premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), .2));
      const center = posePoint(observation, 7).add(posePoint(observation, 8)).multiplyScalar(.5);
      for (let index = 0; index <= 10; index++) {
        const point = posePoint(observation, index).sub(center).applyQuaternion(turn).add(center);
        observation.worldLandmarks[index] = { x: point.x, y: -point.y, z: -point.z, visibility: .95 };
      }
      expect(model.retargetBody(observation)!.head).toBeDefined();
      expect(model.bones.get('head')!.getWorldQuaternion(new Quaternion()).normalize().angleTo(turn.multiply(original))).toBeLessThan(1e-6);
      model.setJointPose('head', [20, 30, 10]);
      const authored = model.bones.get('head')!.quaternion.clone();
      observation.landmarks[9].visibility = .2;
      expect(model.retargetBody(observation)!.head).toBeUndefined();
      expect(model.bones.get('head')!.quaternion.angleTo(authored)).toBeLessThan(1e-7);
    } finally { model.dispose(); }
  });

  it('keeps unobserved limb and finger poses while confidently visible limbs continue to map', async () => {
    const model = await rig(), observation = bodyPoseFixture();
    try {
      for (const id of ['arm.L', 'forearm.L', 'hand.L', 'foot.R', 'finger.index.1.R']) model.setJointPose(id, [15, -20, 40]);
      const before = localPose(model);
      for (const index of [13, 15, 17, 19]) observation.landmarks[index].visibility = .2;
      observation.worldLandmarks[32].visibility = .2;
      const result = model.retargetBody(observation)!;
      for (const id of ['arm.L', 'forearm.L', 'hand.L', 'foot.R', 'finger.index.1.R']) {
        expect(result[id]).toBeUndefined(); expect(model.bones.get(id)!.quaternion.angleTo(before.get(id)!)).toBeLessThan(1e-7);
      }
      expect(result['arm.R']).toBeDefined(); expect(result['thigh.L']).toBeDefined();
      observation.landmarks[27].x = 1.1;
      expect(model.retargetBody(observation)!['shin.L']).toBeUndefined();
    } finally { model.dispose(); }
  });

  it.each([false, true])('maps cropped upper-body motion on the %s imported rig without moving hidden hips or legs', async imported => {
    const model = await rig(imported), observation = bodyPoseFixture(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .4));
    try {
      const hidden = ['hips', 'thigh.L', 'shin.L', 'foot.L', 'thigh.R', 'shin.R', 'foot.R', 'finger.index.1.L'];
      for (const id of hidden) model.setJointPose(id, [15, -20, 25]);
      const before = localPose(model);
      for (let index = 23; index < 33; index++) {
        // A detector may confidently hallucinate geometry beyond the crop.
        observation.landmarks[index].y = 1.2;
        observation.worldLandmarks[index] = { x: 9, y: 9, z: 9, visibility: .95 };
      }
      expect(model.retargetBody(observation)).toBeUndefined();
      const result = model.retargetBody(observation, { allowUpperBody: true })!;
      expect(Object.keys(result).length).toBeLessThan(12);
      expect(result.chest).toBeDefined(); expect(result.head).toBeDefined();
      for (const [parent, child, start, end] of [
        ['arm.L', 'forearm.L', 11, 13], ['forearm.L', 'hand.L', 13, 15],
        ['arm.R', 'forearm.R', 12, 14], ['forearm.R', 'hand.R', 14, 16],
      ] as const) expect(direction(model, parent, child).distanceTo(poseDirection(observation, start, end))).toBeLessThan(1e-5);
      for (const id of hidden) {
        expect(result[id]).toBeUndefined();
        expect(model.bones.get(id)!.quaternion.clone().normalize().angleTo(before.get(id)!)).toBeLessThan(1e-7);
      }
      const shoulder = modelPoint(model, model.bones.get('arm.L')!).sub(modelPoint(model, model.bones.get('arm.R')!)).normalize();
      expect(shoulder.dot(poseDirection(observation, 12, 11))).toBeGreaterThan(.99);
    } finally { model.dispose(); }
  });

  it('keeps partial capture gated by visible noncollapsed shoulders', async () => {
    const model = await rig(), observation = bodyPoseFixture();
    try {
      observation.landmarks[23].visibility = .1;
      expect(model.retargetBody(observation, { allowUpperBody: true })!['arm.L']).toBeDefined();
      const before = localPose(model);
      observation.landmarks[11].visibility = .1;
      expect(model.retargetBody(observation, { allowUpperBody: true })).toBeUndefined();
      observation.landmarks[11].visibility = .95;
      observation.worldLandmarks[11] = { ...observation.worldLandmarks[12] };
      expect(model.retargetBody(observation, { allowUpperBody: true })).toBeUndefined();
      for (const [id, quaternion] of before) expect(model.bones.get(id)!.quaternion.clone().normalize().angleTo(quaternion)).toBeLessThan(1e-7);
    } finally { model.dispose(); }
  });

  it.each([
    (pose: BodyPoseObservation) => { pose.worldLandmarks = []; },
    (pose: BodyPoseObservation) => { pose.worldLandmarks[15].z = NaN; },
    (pose: BodyPoseObservation) => { pose.landmarks[24].visibility = .1; },
    (pose: BodyPoseObservation) => { pose.worldLandmarks = pose.worldLandmarks.map(point => ({ ...point, x: 0, y: 0, z: 0 })); },
    (pose: BodyPoseObservation) => { pose.time = Infinity; },
  ])('rejects malformed or absent torso observations before changing the loaded rig', async invalidate => {
    const model = await rig(), observation = bodyPoseFixture();
    try {
      model.root.position.set(4, -1, -3); model.root.rotation.set(.2, .6, -.1); model.root.scale.set(2, .5, 1);
      model.root.updateMatrixWorld(true);
      const rootBefore = { position: model.root.position.clone(), quaternion: model.root.quaternion.clone(),
        scale: model.root.scale.clone(), matrix: model.root.matrixWorld.clone() };
      model.setJointPose('arm.L', [30, -25, 10]); const before = localPose(model);
      invalidate(observation);
      expect(model.retargetBody(observation)).toBeUndefined();
      for (const [id, quaternion] of before) expect(model.bones.get(id)!.quaternion.clone().normalize().angleTo(quaternion)).toBeLessThan(1e-7);
      expect(model.root.position.equals(rootBefore.position)).toBe(true);
      expect(model.root.quaternion.equals(rootBefore.quaternion)).toBe(true);
      expect(model.root.scale.equals(rootBefore.scale)).toBe(true);
      expect(model.root.matrixWorld.equals(rootBefore.matrix)).toBe(true);
    } finally { model.dispose(); }
  });

  it('rejects collapsed limb directions without inventing a rotation', async () => {
    const model = await rig(), observation = bodyPoseFixture();
    try {
      model.setJointPose('forearm.R', [-45, 10, -15]);
      const before = model.bones.get('forearm.R')!.quaternion.clone();
      observation.worldLandmarks[16] = { ...observation.worldLandmarks[14] };
      const result = model.retargetBody(observation)!;
      expect(result['forearm.R']).toBeUndefined();
      expect(model.bones.get('forearm.R')!.quaternion.angleTo(before)).toBeLessThan(1e-7);
    } finally { model.dispose(); }
  });

  it('validates paired image/world captures and finite per-point visibility', () => {
    expect(validBodyPoseObservation(bodyPoseFixture())).toBe(true);
    expect(validBodyPoseObservation(undefined)).toBe(false);
    const invalid = bodyPoseFixture(); invalid.landmarks[0].visibility = 2;
    expect(validBodyPoseObservation(invalid)).toBe(false);
    invalid.landmarks[0].visibility = .95; invalid.worldLandmarks[0].x = Infinity;
    expect(validBodyPoseObservation(invalid)).toBe(false);
  });
});
