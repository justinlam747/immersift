import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { boneName } from '../src/core/characterRig';
import { FINGERS, FINGER_JOINTS } from '../src/core/fingerRig';
import type { HandArticulation } from '../src/core/handPose';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import { alignPhonePov } from '../src/core/phonePov';
import { createHandPredictor, measuredHandDistance, type HandSnapshot, type PhoneHands } from '../src/core/phoneHands';
import { createHandWorldMapper } from '../src/core/handWorld';
import { buildMannequin } from '../src/scene/mannequin';
import { applyHandIk, anatomicalElbowPole, continuousElbowPole } from '../src/scene/handIk';

async function model() {
  const bytes = await readFile('public/models/humanoid.glb');
  return buildMannequin((await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene);
}
const articulation = (angles: Vec3 = [0, 0, 0]): HandArticulation => ({ curls: Object.fromEntries(FINGERS.map(finger => [finger, [...angles]])) as HandArticulation['curls'] });

function handPacket(seq: number, rotation: Quaternion, screens: [number, number][], position: Vec3 = [0, 0, 0]): PhoneHands {
  return { type: 'hands', version: 1, seq, time: seq / 30, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: position, cameraQuaternion: rotation.toArray(),
    hands: (['Left', 'Right'] as const).map((side, index) => ({ side, confidence: .95,
      landmarks: Array.from({ length: 21 }, () => [screens[index][0], screens[index][1], 0] as Vec3) })) };
}

function armPerformance() {
  const origin = { type: 'pose' as const, version: 1 as const, seq: 0, time: 0, tracking: 'normal' as const,
    position: [0, 0, 0] as Vec3, quaternion: [0, 0, 0, 1] as [number, number, number, number] };
  return { ...alignPhonePov(origin, { position: [0, 0, 0], rotation: [0, 0, 0] })(origin)!,
    scale: [1, 1, 1] as Vec3, joints: Object.fromEntries(BONES.map(bone => [bone.id, bone.rest])) };
}

function expectWristReaches(rig: Awaited<ReturnType<typeof model>>, target: HandSnapshot) {
  const side = target.side === 'Left' ? 'L' : 'R';
  const shoulder = rig.bones.get(`arm.${side}`)!.getWorldPosition(new Vector3());
  const elbow = rig.bones.get(`forearm.${side}`)!.getWorldPosition(new Vector3());
  const wrist = rig.bones.get(`hand.${side}`)!.getWorldPosition(new Vector3());
  const desired = new Vector3(...target.target).sub(shoulder), actual = wrist.clone().sub(shoulder);
  const upper = shoulder.distanceTo(elbow), lower = elbow.distanceTo(wrist);
  expect(actual.angleTo(desired)).toBeLessThan(.001);
  expect(actual.length()).toBeLessThanOrEqual(upper + lower + .00001);
  if (desired.length() < upper + lower - .01 && desired.length() > Math.abs(upper - lower) + .01) {
    expect(wrist.distanceTo(new Vector3(...target.target))).toBeLessThan(.001);
  } else if (desired.length() > upper + lower) {
    expect(actual.length()).toBeGreaterThan(upper + lower - .002);
  }
  return wrist;
}

it('raises and lowers both real rig wrists with matching camera and eye pitch while preserving the body', async () => {
  const rig = await model();
  try {
    const initial = handPacket(1, new Quaternion(), [[.15, .5], [.85, .5]]);
    const view = { time: 0, position: [0, 1.7, 0] as Vec3, quaternion: [0, 1, 0, 0] as [number, number, number, number] };
    const mapper = createHandWorldMapper(initial, view, 1), predictor = createHandPredictor();
    const performance = armPerformance(); performance.joints.neck = [.12, .08, 0];
    let seq = 0;
    const follow = (pitch: number) => {
      let targets: HandSnapshot[] = [];
      for (let frame = 0; frame < 24; frame++) {
        const packet = handPacket(++seq, new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch), [[.15, .5], [.85, .5]]);
        predictor.ingest(packet, packet.time);
        const currentView = { ...view, quaternion: new Quaternion(...view.quaternion).multiply(new Quaternion(...packet.cameraQuaternion)).toArray() };
        targets = mapper(predictor.sample(packet.time + .01).map(target => ({ ...target, weight: 1 })), packet, currentView);
        const joints = applyHandIk(rig, { ...performance, time: packet.time }, targets);
        for (const id of ['hips', 'spine', 'chest', 'neck', 'head']) {
          expect(joints[id]).toEqual(performance.joints[id]);
          expect(toQuaternion(rig.readJointPose(id)).angleTo(toQuaternion(performance.joints[id]))).toBeLessThan(.00001);
        }
        expect(rig.root.position.toArray()).toEqual(performance.position);
        expect(rig.root.quaternion.toArray()).toEqual(performance.quaternion);
      }
      return targets.map(target => expectWristReaches(rig, target));
    };
    const level = follow(0), lowered = follow(-.75), raised = follow(.75);
    for (let hand = 0; hand < 2; hand++) {
      expect(lowered[hand].y).toBeLessThan(level[hand].y - .2);
      expect(raised[hand].y).toBeGreaterThan(lowered[hand].y + .4);
    }
    expect(raised[0].x).toBeGreaterThan(0); expect(raised[1].x).toBeLessThan(0);
  } finally { rig.dispose(); }
});

it('applies observed palm rotation without opening fingers that have never been visible', async () => {
  const rig = await model();
  try {
    const performance = armPerformance();
    for (const finger of FINGER_JOINTS.filter(joint => joint.side === 'L')) performance.joints[finger.id] = [.2, .1, -.1];
    const pose = { ...articulation(), palmQuaternion: [0, 0, 0, 1] as [number, number, number, number], trackedFingers: [] };
    const changed = rig.handRetarget.apply('L', pose);
    expect(changed).toEqual(['hand.L']);
    const target: HandSnapshot = { side: 'Left', phase: 'visible', weight: 1, target: [.2, 1.4, .3], screen: [.5, .5], velocity: [0, 0], landmarks: [], confidence: .95, articulation: pose };
    const joints = applyHandIk(rig, performance, [target]);
    for (const finger of FINGER_JOINTS.filter(joint => joint.side === 'L')) {
      expect(joints[finger.id]).toEqual(performance.joints[finger.id]);
      expect(toQuaternion(rig.readJointPose(finger.id)).angleTo(toQuaternion(performance.joints[finger.id]))).toBeLessThan(.00001);
    }
  } finally { rig.dispose(); }
});

it('keeps both real rig wrists stationary when camera motion changes their image positions', async () => {
  const rig = await model();
  try {
    const points = [new Vector3(-.14, -.1, -.38), new Vector3(.15, -.15, -.38)];
    const initial = handPacket(1, new Quaternion(), [[.15, .5], [.85, .5]]);
    const view = { time: 0, position: [0, 1.7, 0] as Vec3, quaternion: [0, 1, 0, 0] as [number, number, number, number] };
    const mapper = createHandWorldMapper(initial, view, 1);
    const predictor = createHandPredictor((packet, side) => points[side === 'Left' ? 0 : 1].distanceTo(new Vector3(...packet.cameraPosition)));
    const performance = armPerformance();
    let first: Vector3[] | undefined;
    let firstScreen: [number, number][] | undefined;
    for (let frame = 0; frame < 36; frame++) {
      const position: Vec3 = [0, frame * .001, 0];
      const rotation = new Quaternion().setFromEuler(new Euler(-frame * .012, frame * .004, 0, 'YXZ'));
      const screens = points.map(point => {
        const local = point.clone().sub(new Vector3(...position)).applyQuaternion(rotation.clone().invert());
        return [.5 + local.x / -local.z, .5 - local.y / -local.z] as [number, number];
      });
      const packet = handPacket(frame + 1, rotation, screens, position);
      predictor.ingest(packet, packet.time);
      const currentView = { ...view, quaternion: new Quaternion(...view.quaternion).multiply(rotation).toArray() };
      const targets = mapper(predictor.sample(packet.time + .01).map(target => ({ ...target, weight: 1 })), packet, currentView);
      applyHandIk(rig, { ...performance, time: packet.time }, targets);
      const wrists = targets.map(target => expectWristReaches(rig, target));
      first ??= wrists; firstScreen ??= screens;
      for (let hand = 0; hand < 2; hand++) expect(wrists[hand].distanceTo(first[hand])).toBeLessThan(.00001);
      if (frame === 35) for (let hand = 0; hand < 2; hand++) expect(Math.hypot(...screens[hand].map((value, axis) => value - firstScreen![hand][axis]))).toBeGreaterThan(.1);
    }
  } finally { rig.dispose(); }
});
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
it.each([-1, 1])('keeps a backward-reaching elbow outward despite inward observations, side %s', side => {
  const outward = new Vector3(side, 0, 0), preferred = new Vector3(side * .6, -1, -.15);
  let previous: Vector3 | undefined;
  for (let frame = 0; frame < 240; frame++) {
    const direction = new Vector3(side * .25, -.3 + Math.sin(frame / 40) * .15, .7 - frame / 150).normalize();
    // A noisy 2D elbow cue can point across the torso; it cannot select the inward half-circle.
    const observation = frame < 90 ? preferred : new Vector3(-side, -.2, .1);
    const pole = anatomicalElbowPole(direction, observation, outward, previous, 1 / 60);
    expect(pole.toArray().every(Number.isFinite)).toBe(true);
    expect(pole.length()).toBeCloseTo(1);
    expect(Math.abs(pole.dot(direction))).toBeLessThan(.00001);
    expect(pole.dot(outward)).toBeGreaterThanOrEqual(-.00001);
    if (previous) expect(pole.angleTo(previous)).toBeLessThan(.09);
    previous = pole;
  }
});
it.each(['Left', 'Right'] as const)('lowers a lost %s arm to its side while preserving an authored opposite arm', async side => {
  const rig = await model();
  try {
    const performance = armPerformance(), selected = side === 'Left' ? 'L' : 'R', other = selected === 'L' ? 'R' : 'L';
    performance.joints[`arm.${selected}`] = [90, 0, 60];
    performance.joints[`forearm.${selected}`] = [40, 0, 0];
    performance.joints[`arm.${other}`] = [25, -10, 35];
    performance.joints[`forearm.${other}`] = [30, 10, -15];
    const target: HandSnapshot = { side, phase: 'visible', weight: 1, target: [selected === 'L' ? .3 : -.3, 1.5, .4], screen: [.5, .5], velocity: [0, 0], landmarks: [], confidence: .95 };
    const heights: number[] = [];
    let previousWrist: Vector3 | undefined;
    for (let frame = 0; frame <= 60; frame++) {
      const weight = 1 - frame / 60;
      const joints = applyHandIk(rig, { ...performance, time: frame / 60 }, [{ ...target, weight, phase: weight ? 'returning' : 'resting' }]);
      const wrist = rig.bones.get(`hand.${selected}`)!.getWorldPosition(new Vector3());
      heights.push(wrist.y);
      if (previousWrist) expect(wrist.distanceTo(previousWrist)).toBeLessThan(.04);
      previousWrist = wrist;
      for (const id of [`arm.${other}`, `forearm.${other}`]) {
        expect(joints[id]).toEqual(performance.joints[id]);
        expect(toQuaternion(rig.readJointPose(id)).angleTo(toQuaternion(performance.joints[id]))).toBeLessThan(.00001);
      }
    }
    expect(heights.at(-1)).toBeLessThan(heights[0] - .3);
    const shoulder = rig.bones.get(`arm.${selected}`)!.getWorldPosition(new Vector3());
    expect(previousWrist!.y).toBeLessThan(shoulder.y - .45);
    expect(Math.abs(previousWrist!.x - shoulder.x)).toBeLessThan(.25);
    const untouched = applyHandIk(rig, performance, [{ ...target, weight: 0, confidence: 0, phase: 'resting' }]);
    expect(untouched[`arm.${selected}`]).toEqual(performance.joints[`arm.${selected}`]);
    const active = applyHandIk(rig, performance, [{ ...target, active: true, weight: 0, confidence: 0, phase: 'resting' }]);
    for (const id of [`arm.${selected}`, `forearm.${selected}`]) {
      expect(toQuaternion(active[id]).angleTo(toQuaternion(BONES.find(bone => bone.id === id)!.rest))).toBeLessThan(.00001);
    }
    expect(active[`arm.${other}`]).toEqual(performance.joints[`arm.${other}`]);
    const restingWrist = rig.bones.get(`hand.${selected}`)!.getWorldPosition(new Vector3());
    expect(restingWrist.y).toBeLessThan(shoulder.y - .45);
  } finally { rig.dispose(); }
});
it.each(['Left', 'Right'] as const)('keeps the real rig %s elbow outside its reach plane in front and behind the torso', async side => {
  const rig = await model();
  try {
    const performance = armPerformance(), selected = side === 'Left' ? 'L' : 'R';
    for (let frame = 0; frame < 90; frame++) {
      const target: HandSnapshot = { side, phase: 'visible', weight: 1, target: [selected === 'L' ? .2 : -.2, 1.2, .4 - frame * .01], screen: [.5, .5], velocity: [0, 0], landmarks: [], confidence: .95,
        forearm: { direction: [selected === 'L' ? -1 : 1, 0, 0], confidence: 1 } };
      applyHandIk(rig, { ...performance, time: frame / 60 }, [target]);
      const shoulder = rig.bones.get(`arm.${selected}`)!.getWorldPosition(new Vector3());
      const elbow = rig.bones.get(`forearm.${selected}`)!.getWorldPosition(new Vector3());
      const wrist = expectWristReaches(rig, target), axis = wrist.clone().sub(shoulder).normalize();
      const bend = elbow.sub(shoulder); bend.addScaledVector(axis, -bend.dot(axis));
      const up = rig.bones.get('neck')!.getWorldPosition(new Vector3()).sub(rig.bones.get('hips')!.getWorldPosition(new Vector3())).normalize();
      const outward = rig.bones.get(`arm.${selected}`)!.getWorldPosition(new Vector3()).sub(rig.bones.get(`arm.${selected === 'L' ? 'R' : 'L'}`)!.getWorldPosition(new Vector3()));
      outward.addScaledVector(up, -outward.dot(up)).normalize();
      expect(bend.dot(outward)).toBeGreaterThanOrEqual(-.00001);
    }
  } finally { rig.dispose(); }
});
function palmFrame(rig: Awaited<ReturnType<typeof model>>, side: 'L' | 'R') {
  const wrist = rig.bones.get(`hand.${side}`)!.getWorldPosition(new Vector3());
  const x = rig.bones.get(`finger.index.1.${side}`)!.getWorldPosition(new Vector3()).sub(rig.bones.get(`finger.pinky.1.${side}`)!.getWorldPosition(new Vector3())).normalize();
  const y = rig.bones.get(`finger.middle.1.${side}`)!.getWorldPosition(new Vector3()).sub(wrist); y.addScaledVector(x, -y.dot(x)).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, new Vector3().crossVectors(x, y)));
}
it('constrains an active tracked wrist against folding backward while preserving a legal forearm-axis palm roll', async () => {
  const rig = await model();
  try {
    const performance = armPerformance();
    for (const side of ['L', 'R'] as const) {
      const target: HandSnapshot = { side: side === 'L' ? 'Left' : 'Right', active: true, phase: 'visible', weight: 1,
        target: [side === 'L' ? .25 : -.25, 1.3, .3], screen: [.5, .5], velocity: [0, 0], landmarks: [], confidence: .95 };
      applyHandIk(rig, performance, [target]);
      const neutralPalm = palmFrame(rig, side), neutralForward = new Vector3(0, 1, 0).applyQuaternion(neutralPalm);
      const bendAxis = new Vector3(1, 0, 0).applyQuaternion(neutralPalm);
      const folded = new Quaternion().setFromAxisAngle(bendAxis, Math.PI).multiply(neutralPalm);
      applyHandIk(rig, performance, [{ ...target, articulation: { ...articulation(), palmQuaternion: folded.toArray() } }]);
      const boundedPalm = palmFrame(rig, side), boundedForward = new Vector3(0, 1, 0).applyQuaternion(boundedPalm);
      expect(boundedForward.angleTo(neutralForward)).toBeLessThanOrEqual(Math.PI * 75 / 180 + .00001);
      expect(boundedPalm.angleTo(folded)).toBeGreaterThan(Math.PI / 2);
      expectWristReaches(rig, target);
      const rolled = new Quaternion().setFromAxisAngle(neutralForward, Math.PI).multiply(neutralPalm);
      applyHandIk(rig, performance, [{ ...target, articulation: { ...articulation(), palmQuaternion: rolled.toArray() } }]);
      expect(palmFrame(rig, side).angleTo(rolled)).toBeLessThan(.00001);
      expect(new Vector3(0, 1, 0).applyQuaternion(palmFrame(rig, side)).angleTo(neutralForward)).toBeLessThan(.00001);
      expectWristReaches(rig, target);
    }
  } finally { rig.dispose(); }
});
it.each([false, true])('matches the physical camera view of both real rig hands, palm facing eyes: %s', async facingEyes => {
  const rig = await model();
  try {
    const initialRaw = new Quaternion().setFromEuler(new Euler(.45, -.3, .2, 'YXZ'));
    const eye = { time: 0, position: [0, 1.7, 0] as Vec3, quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI).toArray() };
    const initial = handPacket(1, initialRaw, [[.15, .5], [.85, .5]]);
    const mapper = createHandWorldMapper(initial, eye, 1);
    const performance = armPerformance();
    const roots: Record<string, Vec3> = { thumb: [.04, .025, 0], index: [.035, .065, 0], middle: [0, .07, 0], ring: [-.025, .06, 0], pinky: [-.04, .05, 0] };
    let sequence = 0;
    for (const angles of [[-.6, .8, -.2], [.5, -.7, .3], [0, .4, 0]]) {
      const predictor = createHandPredictor((packet, side) => measuredHandDistance(packet, side)!);
      const raw = new Quaternion().setFromEuler(new Euler(...angles as [number, number, number], 'YXZ'));
      // A damped virtual head intentionally turns less than the phone. Both wrist and palm must still use its eye frame.
      const view = { ...eye, quaternion: new Quaternion(...eye.quaternion).multiply(new Quaternion().setFromEuler(new Euler(angles[0] * .2, angles[1] * .7, 0, 'YXZ'))).toArray() };
      const localWrists = [new Vector3(-.12, -.17, -.28), new Vector3(.12, -.17, -.28)];
      const palmTurn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), facingEyes ? Math.PI : 0);
      const packet = handPacket(1, raw, [[.15, .5], [.85, .5]]);
      packet.intrinsics = [.7, .7, .5, .5];
      packet.hands.forEach((hand, index) => {
        const relative = [new Vector3()];
        for (const finger of FINGERS) {
          const root = new Vector3(...roots[finger]); if (index === 1) root.x *= -1;
          const direction = root.clone().normalize();
          for (let joint = 0; joint < 4; joint++) relative.push(root.clone().addScaledVector(direction, joint * .018).applyQuaternion(palmTurn));
        }
        hand.worldLandmarks = relative.map(point => [point.x, -point.y, -point.z]);
        hand.landmarks = relative.map(point => {
          const p = point.clone().add(localWrists[index]);
          return [.5 + .7 * p.x / -p.z, .5 - .7 * p.y / -p.z, -point.z];
        });
        hand.depth = -localWrists[index].z;
      });
      let targets: HandSnapshot[] = [];
      for (let frame = 0; frame < 40; frame++) {
        packet.seq = ++sequence; packet.time = sequence / 30;
        predictor.ingest(packet, packet.time);
        targets = mapper(predictor.sample(packet.time + .01).map(target => ({ ...target, weight: 1 })), packet, view);
        applyHandIk(rig, { ...performance, time: packet.time }, targets);
      }
      const inverseEye = new Quaternion(...view.quaternion).invert();
      for (let index = 0; index < targets.length; index++) {
        const side = index === 0 ? 'L' : 'R';
        const wrist = expectWristReaches(rig, targets[index]);
        const wristFromEye = wrist.clone().sub(new Vector3(...view.position)).applyQuaternion(inverseEye);
        expect(wristFromEye.distanceTo(localWrists[index])).toBeLessThan(.001);
        const observedNormal = new Vector3(0, 0, -1).applyQuaternion(palmTurn);
        const avatarNormal = new Vector3(0, 0, side === 'L' ? -1 : 1).applyQuaternion(palmFrame(rig, side)).applyQuaternion(inverseEye);
        expect(avatarNormal.angleTo(observedNormal)).toBeLessThan(.001);
        const visibleSurface = avatarNormal.dot(wristFromEye.clone().negate().normalize());
        expect(facingEyes ? visibleSurface : -visibleSurface).toBeGreaterThan(.8);
      }
    }
  } finally { rig.dispose(); }
});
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
