import { z } from 'zod';
import { Quaternion, Vector3 } from 'three';
import type { Vec3 } from './project';
import { FINGERS } from './fingerRig';
import { handArticulation, type HandArticulation } from './handPose';

export const handSides = ['Left', 'Right'] as const;
export type HandSide = typeof handSides[number];
export const trackedHands = ['Both', ...handSides] as const;
export type TrackedHand = typeof trackedHands[number];
const finite = z.number().finite();
const point = z.tuple([finite.min(-2).max(3), finite.min(-2).max(3), finite.min(-5).max(5)]);
export const phoneHandsSchema = z.object({
  type: z.literal('hands'), version: z.literal(1), seq: finite.int().nonnegative().max(Number.MAX_SAFE_INTEGER), time: finite.nonnegative(),
  status: z.enum(['tracking', 'unavailable']), message: z.string().max(200).optional(),
  // Unmirrored landscape-right image. Intrinsics are normalized by image dimensions.
  intrinsics: z.tuple([finite.min(.05).max(10), finite.min(.05).max(10), finite.min(0).max(1), finite.min(0).max(1)]),
  cameraPosition: z.tuple([finite.min(-1000).max(1000), finite.min(-1000).max(1000), finite.min(-1000).max(1000)]),
  cameraQuaternion: z.tuple([finite, finite, finite, finite]).refine(q => Math.abs(Math.hypot(...q) - 1) < .02),
  hands: z.array(z.object({ side: z.enum(handSides), confidence: finite.min(0).max(1), landmarks: z.array(point).length(21),
    // Optional ARKit camera-plane depth in meters, distinct from radial reach and hand-relative geometry.
    depth: finite.min(.15).max(2).optional(),
    worldLandmarks: z.array(z.tuple([finite.min(-1).max(1), finite.min(-1).max(1), finite.min(-1).max(1)])).length(21).optional(),
  }).strict()).max(2)
    .refine(hands => new Set(hands.map(hand => hand.side)).size === hands.length, 'Duplicate hand identity'),
}).strict().refine(value => value.status !== 'unavailable' || !value.hands.length, 'Unavailable detector cannot report hands');
export type PhoneHands = z.infer<typeof phoneHandsSchema>;
export type HandPhase = 'resting' | 'visible' | 'predicting' | 'holding' | 'returning';
export interface HandSnapshot {
  side: HandSide; phase: HandPhase; weight: number; target: Vec3; screen: [number, number]; velocity: [number, number];
  landmarks: Vec3[]; confidence: number; articulation?: HandArticulation;
}
interface Observation {
  point: Vector3; velocity: Vector3; screenVelocity: [number, number]; packet: PhoneHands;
  landmarks: Vec3[]; confidence: number; seenAt: number; present: boolean; predicts: boolean;
  filtered: Vector3; weight: number; sampledAt: number;
  articulation?: HandArticulation; filteredArticulation?: HandArticulation;
}
export const ASSUMED_HAND_DEPTH = .45;
export function handCameraPoint(screen: [number, number], intrinsics: PhoneHands['intrinsics'], distance = ASSUMED_HAND_DEPTH): Vector3 {
  const [fx, fy, cx, cy] = intrinsics;
  return new Vector3((screen[0] - cx) / fx, -(screen[1] - cy) / fy, -1).normalize().multiplyScalar(distance);
}
export function measuredHandDistance(packet: PhoneHands, side: HandSide): number | undefined {
  const hand = packet.hands.find(hand => hand.side === side);
  if (hand?.depth === undefined) return;
  const wrist = hand.landmarks[0];
  // The sensor measures along camera Z; off-center wrists have a longer radial distance.
  return hand.depth / -handCameraPoint([wrist[0], wrist[1]], packet.intrinsics, 1).z;
}
function projectPoint(point: Vector3, camera: Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion' | 'intrinsics'>): [number, number] {
  const local = point.clone().sub(new Vector3(...camera.cameraPosition)).applyQuaternion(new Quaternion(...camera.cameraQuaternion).invert());
  const [fx, fy, cx, cy] = camera.intrinsics, depth = Math.max(.05, -local.z);
  return [cx + local.x / depth * fx, cy - local.y / depth * fy];
}
function smoothArticulation(target: HandArticulation, previous: HandArticulation | undefined, alpha: number): HandArticulation {
  const curls = {} as HandArticulation['curls'];
  for (const finger of FINGERS) curls[finger] = target.curls[finger].map((value, joint) => {
    const before = previous?.curls[finger][joint] ?? value;
    return before + (value - before) * alpha;
  }) as [number, number, number];
  const palmQuaternion = target.palmQuaternion ? new Quaternion(...(previous?.palmQuaternion ?? target.palmQuaternion))
    .slerp(new Quaternion(...target.palmQuaternion), alpha).normalize().toArray() as HandArticulation['palmQuaternion'] : undefined;
  return { curls, palmQuaternion };
}

/** Prediction is bounded to 250 ms; holds expire even when the detector stops sending. */
export function createHandPredictor(distance?: (packet: PhoneHands, side: HandSide) => number) {
  const observations = new Map<HandSide, Observation>();
  let lastSeq = -1, lastTime = -1;
  return {
    reset() { observations.clear(); lastSeq = -1; lastTime = -1; },
    ingest(packet: PhoneHands, now: number) {
      if (packet.seq <= lastSeq || packet.time <= lastTime) return false;
      const previousPacketTime = lastTime;
      lastSeq = packet.seq; lastTime = packet.time;
      for (const observation of observations.values()) observation.present = false;
      for (const hand of packet.hands) {
        if (hand.confidence < .65) continue;
        const wrist = hand.landmarks[0], previous = observations.get(hand.side);
        const articulation = handArticulation(hand.landmarks, packet.intrinsics, hand.side, hand.worldLandmarks);
        if (articulation?.palmQuaternion) articulation.palmQuaternion = new Quaternion(...packet.cameraQuaternion)
          .multiply(new Quaternion(...articulation.palmQuaternion)).normalize().toArray() as HandArticulation['palmQuaternion'];
        const position = handCameraPoint([wrist[0], wrist[1]], packet.intrinsics, distance?.(packet, hand.side) ?? measuredHandDistance(packet, hand.side))
          .applyQuaternion(new Quaternion(...packet.cameraQuaternion)).add(new Vector3(...packet.cameraPosition));
        const dt = previous ? packet.time - previous.packet.time : 0;
        const velocity = new Vector3(), screenVelocity: [number, number] = [0, 0];
        if (previous && previous.packet.time === previousPacketTime && dt > 0 && dt < .18) {
          velocity.copy(position).sub(previous.point).divideScalar(dt).clampLength(0, 2);
          velocity.lerp(previous.velocity, .4);
          const old = previous.landmarks[0];
          screenVelocity[0] = (wrist[0] - old[0]) / dt; screenVelocity[1] = (wrist[1] - old[1]) / dt;
        }
        const outward = wrist[0] < .12 && screenVelocity[0] < -.1 || wrist[0] > .88 && screenVelocity[0] > .1
          || wrist[1] < .12 && screenVelocity[1] < -.1 || wrist[1] > .88 && screenVelocity[1] > .1;
        observations.set(hand.side, { point: position, velocity, screenVelocity, packet, landmarks: hand.landmarks, confidence: hand.confidence,
          seenAt: now, present: true, predicts: outward && velocity.length() > .08,
          filtered: previous?.filtered ?? position.clone(), weight: previous?.weight ?? 0, sampledAt: previous?.sampledAt ?? now - 1 / 30,
          articulation, filteredArticulation: previous?.filteredArticulation });
      }
      return true;
    },
    sample(now: number, camera?: Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion'>): HandSnapshot[] {
      return handSides.map(side => {
        const observation = observations.get(side);
        if (!observation) return { side, phase: 'resting', weight: 0, target: [0, 0, 0], screen: [.5, 1], velocity: [0, 0], landmarks: [], confidence: 0 };
        const age = Math.max(0, now - observation.seenAt);
        const visible = observation.present && age < .18;
        const phase: HandPhase = visible ? 'visible' : age < .25 && observation.predicts ? 'predicting' : age < .85 ? 'holding' : age < 1.3 ? 'returning' : 'resting';
        const target = observation.point.clone();
        if (!visible && observation.predicts) target.addScaledVector(observation.velocity, (1 - Math.exp(-8 * Math.min(age, .25))) / 8);
        const dt = Math.max(0, Math.min(.1, now - observation.sampledAt)); observation.sampledAt = now;
        // Quiet hands get more noise suppression; deliberate world-space movement responds faster.
        // Reacquisition stays gradual even when its correction is large.
        const motion = visible && age < .12 ? Math.min(1, observation.velocity.length() / .8) : 0;
        observation.filtered.lerp(target, 1 - Math.exp(-dt / (.085 - .06 * motion)));
        observation.filteredArticulation = observation.articulation
          ? smoothArticulation(observation.articulation, observation.filteredArticulation, 1 - Math.exp(-dt / .06)) : undefined;
        const fade = Math.max(0, Math.min(1, (1.3 - age) / .45));
        const desiredWeight = phase === 'resting' ? 0 : phase === 'returning' ? fade * fade * (3 - 2 * fade) : 1;
        observation.weight = phase === 'returning' || phase === 'resting' ? Math.min(observation.weight, desiredWeight)
          : observation.weight + (desiredWeight - observation.weight) * (1 - Math.exp(-dt / .1));
        const frame = { ...observation.packet, ...camera };
        const screen = projectPoint(observation.filtered, frame);
        return { side, phase, weight: observation.weight, target: observation.filtered.toArray() as Vec3, screen,
          velocity: visible || phase === 'predicting' ? observation.screenVelocity : [0, 0],
          landmarks: visible ? observation.landmarks : [], confidence: observation.confidence,
          articulation: observation.filteredArticulation } as HandSnapshot;
      });
    },
  };
}
