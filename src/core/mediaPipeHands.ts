import { Quaternion, Vector3 } from 'three';
import { handArticulation } from './handPose';
import { ASSUMED_HAND_DEPTH, handCameraPoint, type PhoneHands, type HandSide, type HandSnapshot } from './phoneHands';
import type { MotionSample } from './phoneMotion';

/** Diagnostic baseline: one current observation, no range fusion, learned model or prediction. */
export function createMediaPipeHands() {
  let packet: PhoneHands | undefined, receivedAt = -Infinity, lastSeq = -1, lastTime = -1;
  return {
    resolve(input: PhoneHands, side: HandSide): PhoneHands {
      const candidates = input.hands.filter(hand => hand.side === side);
      const hand = [...(candidates.length ? candidates : input.hands)].sort((a, b) => b.confidence - a.confidence)[0];
      return { ...input, hands: hand ? [{ side, confidence: hand.confidence, landmarks: hand.landmarks,
        ...(hand.worldLandmarks ? { worldLandmarks: hand.worldLandmarks } : {}) }] : [] };
    },
    ingest(input: PhoneHands, now: number, options: { captureAge?: number; resolved?: boolean } = {}) {
      const age = options.captureAge ?? 0;
      if (!Number.isFinite(now) || !Number.isFinite(age) || age < 0 || age > .3 || input.seq <= lastSeq || input.time <= lastTime) return false;
      packet = input; receivedAt = now - age; lastSeq = input.seq; lastTime = input.time; return true;
    },
    sample(now: number, view?: MotionSample): HandSnapshot[] {
      const hand = packet?.hands[0], age = Math.max(0, now - receivedAt);
      return (['Left', 'Right'] as const).map(side => {
        if (!packet || !hand || side !== hand.side || !view || age >= .18) return {
          side, phase: 'resting', weight: 0, target: [0, 0, 0], screen: [.5, 1], velocity: [0, 0], landmarks: [], confidence: 0,
        } as HandSnapshot;
        const wrist = hand.landmarks[0], rotation = new Quaternion(...view.quaternion);
        const target = handCameraPoint([wrist[0], wrist[1]], packet.intrinsics, ASSUMED_HAND_DEPTH)
          .applyQuaternion(rotation).add(new Vector3(...view.position));
        const articulation = handArticulation(hand.landmarks, packet.intrinsics, side, hand.worldLandmarks);
        if (articulation?.palmQuaternion) articulation.palmQuaternion = rotation.clone()
          .multiply(new Quaternion(...articulation.palmQuaternion)).normalize().toArray();
        return { side, phase: 'visible', weight: 1, target: target.toArray(), screen: [wrist[0], wrist[1]], velocity: [0, 0],
          landmarks: hand.landmarks, confidence: hand.confidence, articulation, depthSource: 'assumed', captureAge: age } as HandSnapshot;
      });
    },
    reset() { packet = undefined; receivedAt = -Infinity; lastSeq = lastTime = -1; },
  };
}
