import { Matrix4, Quaternion, Vector3 } from 'three';
import { FINGERS, type FingerName } from './fingerRig';
import { fingerFlexion, FINGER_LANDMARK_CHAINS, type HandArticulation } from './handPose';
import { handGeometry } from './handGeometry';
import type { PhoneHands } from './phoneHands';
import type { Vec3 } from './project';

export interface HandQuality {
  wrist: number;
  palm: number;
  fingers: Record<FingerName, number>;
}
export interface HandModelObservation {
  articulation?: HandArticulation;
  quality: HandQuality;
  /** Twenty learned bone lengths divided by palm width, in FINGERS/chain order. Zero means unobserved. */
  shape: number[];
}
export interface HandGeometryEvidence { wrist?: number; palm?: number; fingers?: Partial<Record<FingerName, number>> }
export interface HandModelState {
  lengths: Partial<Record<FingerName, number[]>>; trackedFingers: FingerName[];
  heldCurls: HandArticulation['curls']; hasArticulation: boolean;
}

function finitePoint(point: Vec3 | undefined): point is Vec3 {
  return !!point && point.length === 3 && point.every(Number.isFinite);
}
function safeGeometry(landmarks: Vec3[], intrinsics: PhoneHands['intrinsics'], world?: Vec3[]) {
  const safe = (points: Vec3[]) => Array.from({ length: 21 }, (_, index) => finitePoint(points[index]) ? points[index] : [NaN, NaN, NaN] as Vec3);
  return handGeometry(safe(landmarks), intrinsics, world && safe(world));
}
function palmFrame(points: Vector3[]) {
  const width = points[5].distanceTo(points[17]);
  const x = points[5].clone().sub(points[17]);
  const y = points[9].clone().sub(points[0]);
  if (!Number.isFinite(width) || width < 1e-6 || !Number.isFinite(y.lengthSq())) return;
  x.divideScalar(width);
  y.addScaledVector(x, -y.dot(x));
  const height = y.length();
  if (height < width * .2 || height > width * 2.5) return;
  y.divideScalar(height);
  const z = new Vector3().crossVectors(x, y).normalize();
  return { width, x, y, z };
}
function inFrame(point: Vec3 | undefined) {
  return !!point && Number.isFinite(point[0]) && Number.isFinite(point[1]) && point[0] >= 0 && point[0] <= 1 && point[1] >= 0 && point[1] <= 1;
}
function clearCurls(): HandArticulation['curls'] {
  return Object.fromEntries(FINGERS.map(finger => [finger, [0, 0, 0]])) as HandArticulation['curls'];
}
function observationGeometry(hand: PhoneHands['hands'][number], intrinsics: PhoneHands['intrinsics']) {
  let points = safeGeometry(hand.landmarks, intrinsics, hand.worldLandmarks);
  let frame = palmFrame(points), metric = !!hand.worldLandmarks;
  if (!frame && hand.worldLandmarks) { points = safeGeometry(hand.landmarks, intrinsics); frame = palmFrame(points); metric = false; }
  if (frame && metric && (frame.width < .025 || frame.width > .2)) frame = undefined;
  return { points, frame, metric };
}
function plausibleRatios(ratios: number[]) {
  return ratios.every((ratio, index) => Number.isFinite(ratio) && ratio >= (index ? .06 : .25) && ratio <= (index ? 1.15 : 2.2));
}

/** Stateless association evidence; zero entries are unknown and must be excluded from shape comparisons. */
export function handShape(hand: PhoneHands['hands'][number], intrinsics: PhoneHands['intrinsics']): number[] {
  if (!intrinsics.every(Number.isFinite) || intrinsics[0] <= 0 || intrinsics[1] <= 0) return [];
  const { points, frame } = observationGeometry(hand, intrinsics);
  if (!frame) return [];
  return FINGERS.flatMap(finger => {
    const chain = FINGER_LANDMARK_CHAINS[finger];
    const ratios = chain.slice(1).map((index, segment) => points[index].distanceTo(points[chain[segment]]) / frame.width);
    return chain.every(index => inFrame(hand.landmarks[index])) && plausibleRatios(ratios) ? ratios : [0, 0, 0, 0];
  });
}

/** Per-identity local geometry. Wrist confidence never depends on the handedness classifier. */
export function createHandModel() {
  const lengths = new Map<FingerName, number[]>();
  const trackedFingers = new Set<FingerName>();
  let heldCurls = clearCurls(), hasArticulation = false;
  return {
    reset() { lengths.clear(); trackedFingers.clear(); heldCurls = clearCurls(); hasArticulation = false; },
    snapshot(): HandModelState { return { lengths: Object.fromEntries([...lengths].map(([finger, values]) => [finger, [...values]])),
      trackedFingers: [...trackedFingers], heldCurls: structuredClone(heldCurls), hasArticulation }; },
    restore(saved: HandModelState) {
      lengths.clear(); FINGERS.forEach(finger => { const values = saved.lengths[finger]; if (values) lengths.set(finger, [...values]); });
      trackedFingers.clear(); saved.trackedFingers.forEach(finger => trackedFingers.add(finger));
      heldCurls = structuredClone(saved.heldCurls); hasArticulation = saved.hasArticulation;
    },
    observe(hand: PhoneHands['hands'][number], intrinsics: PhoneHands['intrinsics'], dt: number, evidence?: HandGeometryEvidence): HandModelObservation {
      const quality: HandQuality = { wrist: 0, palm: 0, fingers: Object.fromEntries(FINGERS.map(finger => [finger, 0])) as HandQuality['fingers'] };
      const wrist = hand.landmarks[0];
      const validWrist = !!wrist && Number.isFinite(wrist[0]) && Number.isFinite(wrist[1])
        && wrist[0] >= -2 && wrist[0] <= 3 && wrist[1] >= -2 && wrist[1] <= 3;
      const validIntrinsics = intrinsics.every(Number.isFinite) && intrinsics[0] > 0 && intrinsics[1] > 0;
      const signature = () => FINGERS.flatMap(finger => lengths.get(finger) ?? [0, 0, 0, 0]);
      if (!validWrist || !validIntrinsics) return { quality, shape: signature() };
      // A visible wrist remains useful even if every finger chain collapses.
      quality.wrist = (inFrame(wrist) ? .55 : .2) * (evidence?.wrist ?? 1);
      const { points, frame, metric } = observationGeometry(hand, intrinsics);
      if (!frame) return { articulation: hasArticulation ? { curls: structuredClone(heldCurls), trackedFingers: [...trackedFingers] } : undefined, quality, shape: signature() };
      quality.wrist = (inFrame(wrist) ? .95 : .35) * (evidence?.wrist ?? 1);
      quality.palm = ([0, 5, 9, 17].every(index => inFrame(hand.landmarks[index])) ? (metric ? .95 : .8) : .35) * (evidence?.palm ?? 1);
      const palmNormal = frame.z.clone().multiplyScalar(hand.side === 'Left' ? -1 : 1);
      const curls = structuredClone(heldCurls);
      for (const finger of FINGERS) {
        const chain = FINGER_LANDMARK_CHAINS[finger];
        if (quality.palm < .4 || (evidence?.fingers?.[finger] ?? 1) < .5) continue;
        if (chain.some(index => !inFrame(hand.landmarks[index]))) continue;
        const segments = chain.slice(1).map((index, segment) => points[index].clone().sub(points[chain[segment]]));
        const ratios = segments.map(segment => segment.length() / frame.width);
        // These broad bounds reject collapsed/stretching chains without encoding a single hand size.
        if (!plausibleRatios(ratios)) continue;
        const learned = lengths.get(finger);
        const error = learned ? Math.max(...ratios.map((ratio, index) => Math.abs(ratio / learned[index] - 1))) : 0;
        // A bad bone must not deform the personalized model or produce a sudden finger curl.
        if (error > .4) continue;
        const flexion = fingerFlexion(finger, segments, palmNormal);
        if (!flexion) continue;
        curls[finger] = flexion;
        quality.fingers[finger] = quality.palm * Math.max(.15, 1 - error / .4) * (evidence?.fingers?.[finger] ?? 1);
        // Learn only strong observations. Slow adaptation preserves identity through noisy bone estimates.
        if (quality.fingers[finger] >= .75) {
          const alpha = 1 - Math.exp(-Math.max(0, Math.min(.2, Number.isFinite(dt) ? dt : 0)) / 8);
          lengths.set(finger, learned ? learned.map((value, index) => value + (ratios[index] - value) * alpha) : ratios);
        }
        trackedFingers.add(finger);
      }
      heldCurls = curls;
      hasArticulation = true;
      const palmQuaternion = quality.palm >= .4 ? new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(frame.x, frame.y, frame.z)).normalize().toArray() as HandArticulation['palmQuaternion'] : undefined;
      return { articulation: { curls: structuredClone(curls), palmQuaternion, trackedFingers: [...trackedFingers] }, quality, shape: signature() };
    },
  };
}
