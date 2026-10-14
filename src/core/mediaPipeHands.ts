import { Quaternion, Vector3 } from 'three';
import { palmProjection } from './handGeometry';
import { HAND_RECEIPT_TIMEOUT, isHandCaptureFresh } from './handTrackingPolicy';
import { handArticulation, type HandArticulation } from './handPose';
import { ASSUMED_HAND_DEPTH, handCameraPoint, smoothArticulation, type PhoneHands, type HandSide, type HandSnapshot } from './phoneHands';
import type { MotionSample } from './phoneMotion';

/** One position/velocity Kalman state. Predictions advance only on a new camera capture. */
function wristAxis() {
  let position = 0, velocity = 0, p00 = .0009, p01 = 0, p11 = .04, initialized = false;
  return {
    observe(value: number, dt: number, confidence: number, restart: boolean) {
      if (!initialized || restart) {
        position = value; velocity = 0; p00 = .0009; p01 = 0; p11 = .04; initialized = true;
        return position;
      }
      const accelerationVariance = 1.2 ** 2;
      position += velocity * dt;
      p00 += 2 * dt * p01 + dt * dt * p11 + accelerationVariance * dt ** 4 / 4;
      p01 += dt * p11 + accelerationVariance * dt ** 3 / 2;
      p11 += accelerationVariance * dt * dt;
      const variance = (.012 + (1 - confidence) * .025) ** 2;
      const residual = Math.max(-.1, Math.min(.1, value - position));
      const gain = p00 / (p00 + variance), velocityGain = p01 / (p00 + variance);
      position += gain * residual;
      velocity = Math.max(-1, Math.min(1, velocity + velocityGain * residual));
      const before00 = p00, before01 = p01;
      p00 -= gain * before00; p01 -= gain * before01; p11 -= velocityGain * before01;
      return position;
    },
  };
}

/** One chosen hand, RGB geometry and a Kalman wrist; no segmentation, sensor depth or occlusion extrapolation. */
export function createMediaPipeHands() {
  let selectedSide: HandSide = 'Left', lastSeq = -1, lastTime = -1;
  let observed = false, seenAt = -Infinity, captureTime = -Infinity, sampledAt: number | undefined;
  let captureAgeAtReceipt = 0, geometryQuality = 0, learnedWidth: number | undefined, widthLearningStarted = -Infinity;
  const widths: number[] = [];
  let packet: PhoneHands | undefined, hand: PhoneHands['hands'][number] | undefined;
  let axes = [wristAxis(), wristAxis(), wristAxis()], position: Vector3 | undefined, displayed: Vector3 | undefined;
  let articulation: HandArticulation | undefined, displayedPose: HandArticulation | undefined, weight = 0;
  function clear() {
    observed = false; seenAt = captureTime = -Infinity; sampledAt = undefined; packet = undefined; hand = undefined;
    axes = [wristAxis(), wristAxis(), wristAxis()]; position = displayed = undefined;
    articulation = displayedPose = undefined; weight = 0;
    captureAgeAtReceipt = geometryQuality = 0; learnedWidth = undefined; widthLearningStarted = -Infinity; widths.length = 0;
  }
  return {
    resolve(input: PhoneHands, side: HandSide): PhoneHands {
      if (side !== selectedSide) { selectedSide = side; clear(); }
      // Never borrow the other hand when the chosen hand is out of frame.
      const chosen = input.hands.find(candidate => candidate.side === side);
      return { ...input, hands: chosen ? [{ side, confidence: chosen.confidence, landmarks: chosen.landmarks,
        ...(chosen.handedness ? { handedness: chosen.handedness } : {}),
        ...(chosen.worldLandmarks ? { worldLandmarks: chosen.worldLandmarks } : {}) }] : [] };
    },
    ingest(input: PhoneHands, now: number, options: { captureAge?: number; resolved?: boolean } = {}) {
      const age = options.captureAge ?? 0;
      if (!Number.isFinite(now) || !isHandCaptureFresh(age) || input.seq <= lastSeq || input.time <= lastTime) return false;
      lastSeq = input.seq; lastTime = input.time; observed = false;
      const candidate = input.hands.find(value => value.side === selectedSide), wrist = candidate?.landmarks[0];
      if (input.status !== 'tracking' || !candidate || candidate.confidence < .5 || !wrist
        || candidate.landmarks.length !== 21 || candidate.landmarks.some(point => point.some(value => !Number.isFinite(value)))
        || wrist[0] < 0 || wrist[0] > 1 || wrist[1] < 0 || wrist[1] > 1
        || candidate.handedness && candidate.handedness.confidence >= .5 && candidate.handedness.side !== selectedSide) return true;
      // Apparent palm size changes with reach. This is a bounded monocular estimate, never measured depth.
      // Palm-base width is much less affected by making a fist than fingertip spread.
      const palm = palmProjection(candidate.landmarks, input.intrinsics, candidate.worldLandmarks);
      if (palm?.width !== undefined && palm.width >= .04 && palm.width <= .12) {
        if (learnedWidth === undefined) widthLearningStarted = input.time;
        // Hand size is constant. Bootstrap a robust width, then stop per-frame model-scale noise moving the wrist.
        if (input.time - widthLearningStarted <= 1) {
          if (widths.length === 61) widths.shift();
          widths.push(palm.width);
          const sorted = [...widths].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
          learnedWidth = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
        }
      }
      geometryQuality = palm?.quality ?? .55;
      const range = palm ? Math.max(.25, Math.min(.85, (learnedWidth ?? .08) / palm.span)) : position?.length() ?? ASSUMED_HAND_DEPTH;
      const measurement = handCameraPoint([wrist[0], wrist[1]], input.intrinsics, range);
      const gap = input.time - captureTime, restart = gap > .3;
      const dt = Math.max(.001, Math.min(.1, gap));
      position = new Vector3(...measurement.toArray().map((value, axis) => axes[axis].observe(value, dt, geometryQuality, restart)));
      displayed ??= position.clone();
      articulation = handArticulation(candidate.landmarks, input.intrinsics, selectedSide, candidate.worldLandmarks);
      packet = input; hand = candidate; captureTime = input.time; seenAt = now; captureAgeAtReceipt = age; observed = true;
      return true;
    },
    sample(now: number, view?: MotionSample): HandSnapshot[] {
      const elapsed = sampledAt === undefined ? 1 / 60 : Math.max(0, now - sampledAt);
      const dt = Math.min(.1, elapsed), receiptAge = Math.max(0, now - seenAt), age = captureAgeAtReceipt + receiptAge;
      sampledAt = now;
      const visible = observed && receiptAge < HAND_RECEIPT_TIMEOUT && isHandCaptureFresh(age) && !!view;
      // Arm IK blends from its body-side rest pose. Both loss and reacquisition deliberately take time.
      weight += ((visible ? 1 : 0) - weight) * (1 - Math.exp(-elapsed / (visible ? .32 : .45)));
      if (weight < .003) weight = 0;
      if (visible && position && displayed) {
        const delta = position.clone().sub(displayed).multiplyScalar(1 - Math.exp(-dt / .07));
        displayed.add(delta.clampLength(0, .8 * dt));
        if (articulation) displayedPose = smoothArticulation(articulation, displayedPose, 1 - Math.exp(-dt / .1));
      }
      return (['Left', 'Right'] as const).map(side => {
        if (side !== selectedSide || !packet || !hand || !displayed || !view) return {
          side, phase: 'resting', weight: 0, target: [0, 0, 0], screen: [.5, 1], velocity: [0, 0], landmarks: [], confidence: 0,
        } as HandSnapshot;
        const rotation = new Quaternion(...view.quaternion), target = displayed.clone().applyQuaternion(rotation).add(new Vector3(...view.position));
        // A malformed current finger observation must not expose a cached fist as a fresh grip.
        const pose = displayedPose && (!visible || articulation) ? { ...displayedPose, ...(displayedPose.palmQuaternion ? { palmQuaternion: rotation.clone()
          .multiply(new Quaternion(...displayedPose.palmQuaternion)).normalize().toArray() as HandArticulation['palmQuaternion'] } : {}) } : undefined;
        return { side, phase: visible ? 'visible' : weight ? 'returning' : 'resting', weight, target: target.toArray(),
          screen: [hand.landmarks[0][0], hand.landmarks[0][1]], velocity: [0, 0], landmarks: hand.landmarks,
          confidence: geometryQuality, articulation: pose, depthSource: 'assumed', captureAge: age } as HandSnapshot;
      });
    },
    reset() { clear(); lastSeq = lastTime = -1; },
  };
}
