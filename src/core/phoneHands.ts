import { z } from 'zod';
import { Quaternion, Vector3 } from 'three';
import type { Vec3 } from './project';
import { FINGERS } from './fingerRig';
import type { HandArticulation } from './handPose';
import { createWristEstimator, type HandDepthMeasurement } from './handEstimator';
import { createHandModel, handShape, type HandQuality, type HandModelState, type HandGeometryEvidence } from './handModel';
import { fuseHandSignals, handObservationKey, nativeHandSignals, type HandFusionSignal } from './handSignalFusion';
import type { PhoneSensorFrame, SensorAnalysis } from './phoneSensors';

export const handSides = ['Left', 'Right'] as const;
export type HandSide = typeof handSides[number];
export const trackedHands = ['Both', ...handSides] as const;
export type TrackedHand = typeof trackedHands[number];
export const handInputs = ['mediapipe', 'fused'] as const;
export type HandInput = typeof handInputs[number];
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
    depthQuality: z.object({ support: finite.int().min(1).max(5000), spread: finite.min(0).max(2) }).strict().optional(),
    handedness: z.object({ side: z.enum(handSides), confidence: finite.min(0).max(1) }).strict().optional(),
    forearm: z.object({ elbow: z.tuple([finite.min(0).max(1), finite.min(0).max(1)]), confidence: finite.min(0).max(1) }).strict().optional(),
    worldLandmarks: z.array(z.tuple([finite.min(-1).max(1), finite.min(-1).max(1), finite.min(-1).max(1)])).length(21).optional(),
  }).strict().refine(hand => hand.depthQuality === undefined || hand.depth !== undefined, 'Depth quality requires measured depth')).max(2)
    .refine(hands => new Set(hands.map(hand => hand.side)).size === hands.length, 'Duplicate hand identity'),
}).strict().refine(value => value.status !== 'unavailable' || !value.hands.length, 'Unavailable detector cannot report hands');
export type PhoneHands = z.infer<typeof phoneHandsSchema>;
export type HandPhase = 'resting' | 'visible' | 'predicting' | 'holding' | 'returning';
export interface HandSnapshot {
  /** Explicitly controlled side, including its rest pose before a first observation. */
  active?: boolean;
  side: HandSide; phase: HandPhase; weight: number; target: Vec3; screen: [number, number]; velocity: [number, number];
  landmarks: Vec3[]; confidence: number; articulation?: HandArticulation;
  uncertainty?: number; depthSource?: HandDepthMeasurement['source']; captureAge?: number;
  quality?: HandQuality;
  fusion?: HandFusionSignal;
  forearm?: { direction: Vec3; confidence: number };
}
interface Observation {
  estimator: ReturnType<typeof createWristEstimator>; model: ReturnType<typeof createHandModel>; shape: number[];
  screenVelocity: [number, number]; packet: PhoneHands;
  landmarks: Vec3[]; confidence: number; seenAt: number; present: boolean; predicts: boolean;
  filtered: Vector3; weight: number; sampledAt: number;
  articulation?: HandArticulation; filteredArticulation?: HandArticulation;
  quality: NonNullable<HandSnapshot['quality']>; reacquiring: boolean; forearm?: HandSnapshot['forearm']; forearmSeenAt?: number;
  fusion?: HandFusionSignal;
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
export function measuredHandRange(packet: PhoneHands, side: HandSide): HandDepthMeasurement | undefined {
  const hand = packet.hands.find(hand => hand.side === side), distance = measuredHandDistance(packet, side);
  if (!hand || distance === undefined) return;
  const quality = hand.depthQuality;
  const axialDeviation = quality ? .008 + quality.spread * 1.5 + .04 / Math.sqrt(quality.support) : .025;
  return { distance, deviation: axialDeviation * distance / hand.depth!, source: 'sensor' };
}
function projectPoint(point: Vector3, camera: Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion' | 'intrinsics'>): [number, number] {
  const local = point.clone().sub(new Vector3(...camera.cameraPosition)).applyQuaternion(new Quaternion(...camera.cameraQuaternion).invert());
  const [fx, fy, cx, cy] = camera.intrinsics, depth = Math.max(.05, -local.z);
  return [cx + local.x / depth * fx, cy - local.y / depth * fy];
}
export function smoothArticulation(target: HandArticulation, previous: HandArticulation | undefined, alpha: number): HandArticulation {
  const curls = {} as HandArticulation['curls'];
  for (const finger of FINGERS) curls[finger] = target.curls[finger].map((value, joint) => {
    const before = previous?.curls[finger][joint] ?? value;
    return before + (value - before) * alpha;
  }) as [number, number, number];
  const palmQuaternion = target.palmQuaternion ? new Quaternion(...(previous?.palmQuaternion ?? target.palmQuaternion))
    .slerp(new Quaternion(...target.palmQuaternion), alpha).normalize().toArray() as HandArticulation['palmQuaternion'] : undefined;
  let thumbDirection: HandArticulation['thumbDirection'];
  if (target.thumbDirection) {
    const before = new Vector3(...(previous?.thumbDirection ?? target.thumbDirection)).normalize();
    const rotation = new Quaternion().setFromUnitVectors(before, new Vector3(...target.thumbDirection).normalize());
    thumbDirection = before.applyQuaternion(new Quaternion().slerp(rotation, alpha)).normalize().toArray() as Vec3;
  }
  return { curls, palmQuaternion, ...(thumbDirection ? { thumbDirection } : {}), ...(target.trackedFingers ? { trackedFingers: target.trackedFingers } : {}) };
}
function worldArticulation(articulation: HandArticulation | undefined, rotation: PhoneHands['cameraQuaternion'], previous?: HandArticulation) {
  if (!articulation) return previous;
  if (articulation.palmQuaternion) articulation.palmQuaternion = new Quaternion(...rotation)
    .multiply(new Quaternion(...articulation.palmQuaternion)).normalize().toArray() as HandArticulation['palmQuaternion'];
  else if (previous?.palmQuaternion) articulation.palmQuaternion = previous.palmQuaternion;
  return articulation;
}
function correctionSignal(signal: HandFusionSignal, estimator: ReturnType<typeof createWristEstimator>): HandFusionSignal {
  const correction = estimator.correction(signal.time); if (!correction) return signal;
  const stages = signal.stages.map(stage => ({ ...stage }));
  if (!correction.bearing) stages[1] = { name: 'rgb', status: 'rejected', detail: 'Silhouette rejected this wrist; no bearing correction' };
  if (!correction.appliedSources.includes('sensor')) {
    const rejected = correction.rejectedSources.includes('sensor');
    stages[2] = { name: 'depth', status: rejected ? 'rejected' : 'unavailable',
      detail: `${rejected ? 'ARKit range rejected by temporal consistency' : 'No ARKit range correction'}${correction.appliedSources.includes('calibrated') ? '; calibrated reach estimate used' : ''}` };
  }
  if (correction.range === 'prior') stages[0].detail = 'Uncertain reach prior; no measured range';
  return { ...signal, stages };
}
type GeometryCapture = { before: HandModelState; dt: number; evidence?: HandGeometryEvidence; beforeArticulation?: HandArticulation };

/** Prediction is bounded to 250 ms; holds expire even when the detector stops sending. */
export function createHandPredictor(distance?: (packet: PhoneHands, side: HandSide) => number | HandDepthMeasurement[]) {
  const observations = new Map<HandSide, Observation>();
  const captures = new Map<number, { packet: PhoneHands; quality: Map<HandSide, HandQuality>; geometry: Map<HandSide, GeometryCapture>;
    sensor?: PhoneSensorFrame; analysisKey?: string }>();
  let lastSeq = -1, lastTime = -1;
  function resolve(packet: PhoneHands): PhoneHands {
    if (!packet.hands.length || !observations.size || packet.time <= lastTime) return packet;
    const shapes = new Map<PhoneHands['hands'][number], number[]>();
    const cost = (hand: PhoneHands['hands'][number], side: HandSide) => {
      const before = observations.get(side), hint = hand.handedness ?? { side: hand.side, confidence: hand.confidence };
      const labelCost = hint.side === side ? 0 : .018 * hint.confidence;
      if (!before || packet.time - before.packet.time > .85) return labelCost + .08;
      const predicted = before.estimator.predict(Math.max(0, packet.time - before.packet.time), true);
      const screen = projectPoint(predicted, packet), wrist = hand.landmarks[0];
      const spatial = Math.hypot((wrist[0] - screen[0]) / packet.intrinsics[0], (wrist[1] - screen[1]) / packet.intrinsics[1]);
      let shape = shapes.get(hand);
      if (!shape) { shape = handShape(hand, packet.intrinsics); shapes.set(hand, shape); }
      const measured = measuredHandRange(packet, hand.side), depth = before.estimator.depth();
      const age = Math.max(0, packet.time - before.packet.time);
      const rangeCost = measured && depth.source !== 'assumed' && depth.age + age < .5
        ? Math.min(.1, Math.abs(measured.distance - predicted.distanceTo(new Vector3(...packet.cameraPosition)))
          / Math.max(.04, measured.deviation + before.estimator.uncertainty(age)) * .02) : 0;
      let difference = 0, count = 0;
      shape.forEach((value, index) => { if (value > 0 && before.shape[index] > 0) { difference += Math.min(1, Math.abs(Math.log(value / before.shape[index]))); count++; } });
      return spatial + rangeCost + labelCost + (count ? difference / count * .04 : 0);
    };
    if (packet.hands.length === 1) {
      const hand = packet.hands[0];
      // A new empty slot must not steal a moving, correctly labelled sole track.
      const current = observations.get(hand.side), other = observations.get(hand.side === 'Left' ? 'Right' : 'Left');
      if (current && packet.time - current.packet.time < .85 && !other) return packet;
      const left = cost(hand, 'Left'), right = cost(hand, 'Right');
      return { ...packet, hands: [{ ...hand, side: left <= right ? 'Left' : 'Right' }] };
    }
    const [a, b] = packet.hands;
    const leftFirst = cost(a, 'Left') + cost(b, 'Right') <= cost(a, 'Right') + cost(b, 'Left');
    return { ...packet, hands: [{ ...a, side: leftFirst ? 'Left' : 'Right' }, { ...b, side: leftFirst ? 'Right' : 'Left' }] };
  }
  return {
    resolve,
    reset() { observations.clear(); captures.clear(); lastSeq = -1; lastTime = -1; },
    ingest(input: PhoneHands, now: number, options: { captureAge?: number; resolved?: boolean; fusion?: HandFusionSignal[] } = {}) {
      const packet = options.resolved ? input : resolve(input), captureAge = Math.max(0, options.captureAge ?? 0);
      if (packet.seq <= lastSeq || packet.time <= lastTime) return false;
      if (!Number.isFinite(captureAge) || captureAge > .3) return false;
      const previousPacketTime = lastTime;
      lastSeq = packet.seq; lastTime = packet.time;
      const capture = { packet, quality: new Map<HandSide, HandQuality>(), geometry: new Map<HandSide, GeometryCapture>() };
      const signals = options.fusion ?? nativeHandSignals(packet);
      for (const observation of observations.values()) observation.present = false;
      for (const hand of packet.hands) {
        const wrist = hand.landmarks[0], previous = observations.get(hand.side);
        const model = previous?.model ?? createHandModel();
        const dt = previous ? packet.time - previous.packet.time : 0;
        const fusion = signals.find(signal => signal.seq === packet.seq && signal.time === packet.time && signal.observationKey === handObservationKey(hand));
        const recentFusion = previous?.fusion && packet.time - previous.fusion.time <= .25
          && (previous.fusion.mask || previous.fusion.depth.source === 'mapped') && !fusion?.mask && fusion?.depth.source !== 'mapped'
          ? previous.fusion : fusion;
        const evidence = fusion ? { wrist: fusion.wristSupport, palm: fusion.palmSupport, fingers: fusion.fingerSupport } : undefined;
        const before = model.snapshot(), fit = model.observe(hand, packet.intrinsics, dt, evidence);
        if (fit.quality.wrist <= 0) { model.restore(before); continue; }
        capture.geometry.set(hand.side, { before, dt, evidence, beforeArticulation: previous?.articulation && structuredClone(previous.articulation) });
        capture.quality.set(hand.side, { wrist: fit.quality.wrist / (fusion?.wristSupport || 1),
          palm: fit.quality.palm / (fusion?.palmSupport || 1),
          fingers: Object.fromEntries(FINGERS.map(finger => [finger, fit.quality.fingers[finger] / (fusion?.fingerSupport?.[finger] || 1)])) as HandQuality['fingers'] });
        const articulation = worldArticulation(fit.articulation, packet.cameraQuaternion, previous?.articulation);
        const camera = new Vector3(...packet.cameraPosition), rotation = new Quaternion(...packet.cameraQuaternion);
        const ray = handCameraPoint([wrist[0], wrist[1]], packet.intrinsics, 1).applyQuaternion(rotation);
        const ranges = distance?.(packet, hand.side);
        const sensor = ranges === undefined ? measuredHandRange(packet, hand.side) : undefined;
        const measurements = typeof ranges === 'number' ? [{ distance: ranges, deviation: .012, source: 'calibrated' as const }]
          : ranges ?? (sensor ? [sensor] : []);
        const estimator = previous?.estimator ?? createWristEstimator();
        estimator.observe(camera, ray, measurements, packet.time, fit.quality.wrist);
        const screenVelocity: [number, number] = [0, 0];
        if (previous && previous.packet.time === previousPacketTime && dt > 0 && dt < .18) {
          const old = previous.landmarks[0];
          screenVelocity[0] = (wrist[0] - old[0]) / dt; screenVelocity[1] = (wrist[1] - old[1]) / dt;
        }
        const outward = wrist[0] < .12 && screenVelocity[0] < -.1 || wrist[0] > .88 && screenVelocity[0] > .1
          || wrist[1] < .12 && screenVelocity[1] < -.1 || wrist[1] > .88 && screenVelocity[1] > .1;
        const observedForearm = hand.forearm && hand.forearm.confidence >= .7 ? {
          direction: handCameraPoint(hand.forearm.elbow, packet.intrinsics, 1).sub(handCameraPoint([wrist[0], wrist[1]], packet.intrinsics, 1)).applyQuaternion(rotation).normalize().toArray() as Vec3,
          confidence: hand.forearm.confidence,
        } : undefined;
        observations.set(hand.side, { estimator, model, shape: fit.shape, screenVelocity, packet, landmarks: hand.landmarks, confidence: fit.quality.wrist,
          seenAt: now - captureAge, present: true, predicts: outward && estimator.velocity().length() > .08,
          filtered: previous?.filtered ?? estimator.position(), weight: previous?.weight ?? 0, sampledAt: previous?.sampledAt ?? now - 1 / 30,
          articulation: articulation ?? previous?.articulation, filteredArticulation: previous?.filteredArticulation,
          quality: fit.quality, reacquiring: !!previous && (dt > .18 || previous.packet.time !== previousPacketTime),
          fusion: recentFusion && correctionSignal({ ...recentFusion, side: hand.side, captureAge: Math.max(0, packet.time - recentFusion.time) }, estimator),
          forearm: observedForearm ?? previous?.forearm, forearmSeenAt: observedForearm ? now - captureAge : previous?.forearmSeenAt });
      }
      captures.set(packet.seq, capture);
      for (const [seq, saved] of captures) if (captures.size > 12 || packet.time - saved.packet.time > .3) captures.delete(seq);
      return true;
    },
    /** Late sensor evidence replaces the matching historical capture and replays newer wrist updates. */
    enrich(frame: PhoneSensorFrame, analysis: SensorAnalysis | undefined, now: number) {
      const saved = captures.get(frame.seq);
      if (!saved || saved.packet.time !== frame.time || frame.hands.seq !== frame.seq || frame.hands.time !== frame.time
        || lastTime - frame.time > .3 || !Number.isFinite(now)
        || analysis && (analysis.seq !== frame.seq || analysis.time !== frame.time)) return false;
      const analysisKey = analysis && JSON.stringify(analysis);
      if (saved.analysisKey && !analysis || saved.analysisKey === analysisKey && saved.sensor?.depth?.metres === frame.depth?.metres
        && saved.sensor?.depth?.confidence === frame.depth?.confidence && saved.sensor) return false;
      const fused = fuseHandSignals(frame, analysis);
      const capturedSide = (index: number) => {
        const matches = saved.packet.hands.filter(candidate => handObservationKey(candidate) === fused.signals[index].observationKey);
        if (matches.length === 1) return matches[0].side;
        // Shared viewing rays can have identical 2D landmarks; retain only an unambiguous original range match.
        const depthMatches = matches.filter(candidate => candidate.depth === frame.hands.hands[index].depth);
        return depthMatches.length === 1 ? depthMatches[0].side : undefined;
      };
      const packet = { ...fused.packet, hands: fused.packet.hands.flatMap((candidate, index) => {
        const side = capturedSide(index); return side ? [{ ...candidate, side }] : [];
      }) };
      let accepted = false;
      for (let index = 0; index < fused.packet.hands.length; index++) {
        const signal = fused.signals[index];
        const side = capturedSide(index); if (!side) continue;
        const observation = observations.get(side), originalQuality = saved.quality.get(side);
        if (!observation || originalQuality === undefined || observation.packet.time - frame.time > .3) continue;
        // Calibration is another range source. Recompute the complete set rather than append the correlated map.
        const ranges = distance?.(packet, side), measured = ranges === undefined ? measuredHandRange(packet, side) : undefined;
        const measurements = typeof ranges === 'number' ? [{ distance: ranges, deviation: .012, source: 'calibrated' as const }]
          : ranges ?? (measured ? [measured] : []);
        const quality = originalQuality.wrist * (signal.wristSupport ?? 1);
        if (!observation.estimator.replace(frame.time, { ranges: quality > 0 ? measurements : [], quality })) continue;
        accepted = true;
        observation.fusion = correctionSignal({ ...signal, side, captureAge: Math.max(0, observation.packet.time - frame.time) }, observation.estimator);
        observation.reacquiring = true;
        const geometry = saved.geometry.get(side);
        if (geometry && signal.landmarkSupport) {
          geometry.evidence = { wrist: signal.wristSupport, palm: signal.palmSupport, fingers: signal.fingerSupport };
          observation.model.restore(geometry.before);
          let previousArticulation = geometry.beforeArticulation;
          // Undo learning at the matching historical capture, then observe newer geometry with its own evidence.
          for (const later of captures.values()) {
            if (later.packet.time < frame.time) continue;
            const modelCapture = later.geometry.get(side), captured = later.packet.hands.find(hand => hand.side === side);
            if (!modelCapture || !captured) continue;
            modelCapture.before = observation.model.snapshot();
            modelCapture.beforeArticulation = previousArticulation && structuredClone(previousArticulation);
            const fit = observation.model.observe(captured, later.packet.intrinsics, modelCapture.dt, modelCapture.evidence);
            if (fit.quality.wrist <= 0) observation.model.restore(modelCapture.before);
            const articulation = fit.quality.wrist > 0 ? worldArticulation(fit.articulation, later.packet.cameraQuaternion, previousArticulation) : previousArticulation;
            if (later.packet.seq === observation.packet.seq) {
              observation.articulation = articulation; observation.quality = fit.quality; observation.confidence = fit.quality.wrist;
              observation.shape = fit.shape;
            }
            previousArticulation = articulation;
          }
        }
        // Arrival time is not an observation time; do not refresh visibility or resurrect a lost hand.
      }
      if (accepted) { saved.sensor = frame; saved.analysisKey = analysisKey; }
      return accepted;
    },
    sample(now: number, camera?: Pick<PhoneHands, 'cameraPosition' | 'cameraQuaternion'>): HandSnapshot[] {
      return handSides.map(side => {
        const observation = observations.get(side);
        if (!observation) return { side, phase: 'resting', weight: 0, target: [0, 0, 0], screen: [.5, 1], velocity: [0, 0], landmarks: [], confidence: 0 };
        const age = Math.max(0, now - observation.seenAt);
        const visible = observation.present && observation.confidence > 0 && age < .18;
        const phase: HandPhase = visible ? 'visible' : age < .25 && observation.predicts ? 'predicting' : age < .85 ? 'holding' : age < 1.3 ? 'returning' : 'resting';
        const target = observation.estimator.predict(visible ? Math.min(.08, age) : age, visible || observation.predicts);
        const dt = Math.max(0, Math.min(.1, now - observation.sampledAt)); observation.sampledAt = now;
        // The estimator handles measurement noise. This short display interpolation only bridges capture frames and reacquisition.
        observation.filtered.lerp(target, 1 - Math.exp(-dt / (observation.reacquiring ? .06 : .016)));
        if (observation.filtered.distanceTo(target) < .005) observation.reacquiring = false;
        observation.filteredArticulation = observation.articulation
          ? smoothArticulation(observation.articulation, observation.filteredArticulation, 1 - Math.exp(-dt / .06)) : undefined;
        const fade = Math.max(0, Math.min(1, (1.3 - age) / .45));
        const desiredWeight = observation.confidence <= 0 || phase === 'resting' ? 0 : phase === 'returning' ? fade * fade * (3 - 2 * fade) : 1;
        observation.weight = phase === 'returning' || phase === 'resting' ? Math.min(observation.weight, desiredWeight)
          : observation.weight + (desiredWeight - observation.weight) * (1 - Math.exp(-dt / .1));
        const frame = { ...observation.packet, ...camera };
        const screen = projectPoint(observation.filtered, frame);
        return { side, phase, weight: observation.weight, target: observation.filtered.toArray() as Vec3, screen,
          velocity: visible || phase === 'predicting' ? observation.screenVelocity : [0, 0],
          landmarks: visible ? observation.landmarks : [], confidence: observation.confidence,
          articulation: observation.filteredArticulation, quality: observation.quality,
          fusion: observation.fusion && { ...observation.fusion, captureAge: age + Math.max(0, frame.time - observation.fusion.time) },
          uncertainty: observation.estimator.uncertainty(age), depthSource: observation.estimator.depth().source, captureAge: age,
          ...(visible && observation.forearm && now - (observation.forearmSeenAt ?? -Infinity) < .6 ? {
            forearm: { ...observation.forearm, confidence: observation.forearm.confidence * Math.exp(-(now - observation.forearmSeenAt!) / .4) },
          } : {}) } as HandSnapshot;
      });
    },
  };
}
