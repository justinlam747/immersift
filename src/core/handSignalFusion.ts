import type { FingerName } from './fingerRig';
import { FINGERS } from './fingerRig';
import { FINGER_LANDMARK_CHAINS } from './handPose';
import type { HandSide, PhoneHands } from './phoneHands';
import type { HandSilhouette, PhoneSensorFrame, SensorAnalysis } from './phoneSensors';
import { decodeSensorDepth, decodeSilhouette } from './sensorEncoding';

export type HandFusionStageName = 'prediction' | 'rgb' | 'depth' | 'silhouette';
export interface HandFusionStage {
  name: HandFusionStageName;
  status: 'applied' | 'waiting' | 'unavailable' | 'rejected' | 'validated';
  detail: string;
}
export interface HandFusionSignal {
  side: HandSide; seq: number; time: number; observationKey: string; stages: HandFusionStage[];
  wristSupport?: number; palmSupport?: number; fingerSupport?: Partial<Record<FingerName, number>>;
  landmarkSupport?: number[]; mask?: HandSilhouette; inferenceMs?: number;
  depth: { source: 'mapped' | 'native' | 'none'; support: number; spread: number };
  mapRejected?: boolean;
  /** Age relative to the newest reconstructed capture. Segmentation is never attached to a different image. */
  captureAge?: number;
}

// Landmarks identify a detection through anatomical-side reassignment; side labels alone do not.
export const handObservationKey = (hand: PhoneHands['hands'][number]) => JSON.stringify([hand.landmarks, hand.worldLandmarks]);
const median = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const depthCache = new WeakMap<NonNullable<PhoneSensorFrame['depth']>, { metres: Float32Array; confidence: Uint8Array }>();
function depthData(depth: NonNullable<PhoneSensorFrame['depth']>) {
  const cached = depthCache.get(depth); if (cached) return cached;
  const data = decodeSensorDepth(depth); depthCache.set(depth, data); return data;
}
function maskData(mask: HandSilhouette) {
  try { return decodeSilhouette(mask); } catch { return undefined; }
}
function inside(mask: HandSilhouette, pixels: Uint8Array, x: number, y: number, tolerance = 0) {
  if (x < 0 || x > 1 || y < 0 || y > 1) return 0;
  const px = Math.min(mask.width - 1, Math.floor(x * mask.width)), py = Math.min(mask.height - 1, Math.floor(y * mask.height));
  if (pixels[py * mask.width + px]) return 1;
  for (let row = Math.max(0, py - tolerance); row <= Math.min(mask.height - 1, py + tolerance); row++) {
    for (let column = Math.max(0, px - tolerance); column <= Math.min(mask.width - 1, px + tolerance); column++) {
      if (pixels[row * mask.width + column]) return .65;
    }
  }
  return 0;
}

/** Map depth and SAM refer to this exact RGB capture. A mask validates observations, never invents metric depth. */
export function fuseHandSignals(frame: PhoneSensorFrame, analysis?: SensorAnalysis): { packet: PhoneHands; signals: HandFusionSignal[] } {
  const aligned = frame.seq === frame.hands.seq && frame.time === frame.hands.time;
  const matching = aligned && analysis?.seq === frame.seq && analysis.time === frame.time;
  let mapped: ReturnType<typeof depthData> | undefined;
  if (aligned && frame.depth) { try { mapped = depthData(frame.depth); } catch { /* Invalid map remains unavailable evidence. */ } }
  const signals: HandFusionSignal[] = [];
  const hands = frame.hands.hands.map(hand => {
    const output = { ...hand }, mask = matching ? analysis.masks.find(mask => mask.side === hand.side) : undefined;
    const pixels = mask && mask.score >= .6 ? maskData(mask) : undefined;
    const rawSupport = mask && pixels ? hand.landmarks.map(point => inside(mask, pixels, point[0], point[1], 1)) : undefined;
    const palmCoverage = rawSupport ? [5, 9, 17].reduce((total, index) => total + rawSupport[index], 0) / 3 : 0;
    const visible = hand.landmarks.filter(point => point[0] >= 0 && point[0] <= 1 && point[1] >= 0 && point[1] <= 1);
    const boxArea = visible.length ? (Math.max(...visible.map(point => point[0])) - Math.min(...visible.map(point => point[0])))
      * (Math.max(...visible.map(point => point[1])) - Math.min(...visible.map(point => point[1]))) : 0;
    const maskArea = pixels ? pixels.reduce((total, value) => total + value, 0) / pixels.length : 0;
    // A disconnected or empty prompt result cannot overrule the detector. Require a supported palm first.
    const usableMask = !!pixels && palmCoverage >= .5 && maskArea <= Math.min(.85, Math.max(.02, boxArea * 3.5));
    const landmarkSupport = usableMask ? rawSupport : undefined;
    const wristSupport = landmarkSupport?.[0], palmSupport = landmarkSupport
      ? Math.min(...[0, 5, 9, 17].map(index => landmarkSupport[index])) : undefined;
    const fingerSupport = landmarkSupport ? Object.fromEntries(FINGERS.map(finger => [finger,
      Math.min(...FINGER_LANDMARK_CHAINS[finger].slice(1).map(index => landmarkSupport[index]))])) as Record<FingerName, number> : undefined;
    const signal: HandFusionSignal = { side: hand.side, seq: frame.seq, time: frame.time, observationKey: handObservationKey(hand),
      stages: [{ name: 'prediction', status: 'applied', detail: 'Bounded capture-time position and velocity prediction' },
        { name: 'rgb', status: wristSupport === 0 ? 'rejected' : 'applied', detail: wristSupport === 0 ? 'Wrist outside supported silhouette' : 'MediaPipe wrist bearing in the ARKit camera frame' },
        { name: 'depth', status: 'unavailable', detail: 'No reliable metric range observation' },
        { name: 'silhouette', status: !analysis ? 'waiting' : !matching ? 'rejected' : usableMask ? 'validated' : 'unavailable',
          detail: !analysis ? 'Awaiting exact-capture SAM mask' : !matching ? 'Mask belongs to a different capture' : usableMask ? 'SAM gates wrist, palm, fingers, and depth samples' : 'No confident palm-supported SAM mask' }],
      wristSupport, palmSupport, fingerSupport, landmarkSupport,
      ...(usableMask ? { mask, inferenceMs: analysis!.inferenceMs } : {}),
      depth: { source: 'none', support: 0, spread: 0 } };
    if (!aligned) {
      signal.stages.forEach(stage => { stage.status = 'rejected'; stage.detail = 'Sensor images and landmarks do not share a capture'; });
      signals.push(signal); return output;
    }
    // Replacing the scalar depth prevents counting one ARKit capture twice.
    if (wristSupport === 0) { delete output.depth; delete output.depthQuality; }
    else if (mapped && frame.depth) {
      const { width, height } = frame.depth, wrist = hand.landmarks[0];
      const x = Math.round(wrist[0] * (width - 1)), y = Math.round(wrist[1] * (height - 1));
      const samples: number[] = [];
      for (let row = Math.max(0, y - 3); row <= Math.min(height - 1, y + 3); row++) {
        for (let column = Math.max(0, x - 3); column <= Math.min(width - 1, x + 3); column++) {
          if ((row - y) ** 2 + (column - x) ** 2 > 9) continue;
          if (usableMask && !inside(mask!, pixels!, (column + .5) / width, (row + .5) / height)) continue;
          const index = row * width + column, value = mapped.metres[index];
          if (mapped.confidence[index] === 2 && Number.isFinite(value) && value >= .15 && value <= 2) samples.push(value);
        }
      }
      // A 2D mask cannot prove that LiDAR returned from skin. The same-capture native
      // foreground cluster remains the range prior even when a SAM mask is available.
      const candidates = hand.depth !== undefined
        ? samples.filter(value => Math.abs(value - hand.depth!) <= Math.max(.04, (hand.depthQuality?.spread ?? .01) * 3)) : samples;
      if (candidates.length >= 4) {
        const center = median(candidates), spread = median(candidates.map(value => Math.abs(value - center)));
        const inliers = candidates.filter(value => Math.abs(value - center) <= Math.max(.015, spread * 2.5));
        const centerDepth = x >= 0 && x < width && y >= 0 && y < height ? mapped.metres[y * width + x] : 0;
        const centered = hand.depth !== undefined || mapped.confidence[y * width + x] === 2 && Math.abs(centerDepth - center) <= .04;
        const a = hand.landmarks[5], b = hand.landmarks[17], wa = hand.worldLandmarks?.[5], wb = hand.worldLandmarks?.[17];
        const projected = Math.hypot((a[0] - b[0]) / frame.hands.intrinsics[0], (a[1] - b[1]) / frame.hands.intrinsics[1]);
        const metric = wa && wb ? Math.hypot(wa[0] - wb[0], wa[1] - wb[1]) : 0;
        const estimatedAxial = metric > .01 && projected > .01 ? metric / projected : undefined;
        const geometryConsistent = hand.depth !== undefined || estimatedAxial !== undefined
          && center >= estimatedAxial * .55 && center <= estimatedAxial * 1.7;
        if (centered && geometryConsistent && spread <= .06 && inliers.length >= 4) {
          output.depth = median(inliers); output.depthQuality = { support: inliers.length, spread: Math.max(.003, spread) };
          signal.depth = { source: 'mapped', support: inliers.length, spread: output.depthQuality.spread };
        }
      }
      if (signal.depth.source !== 'mapped') {
        signal.mapRejected = true;
        // A strong native foreground patch is retained; an unsupported scalar is not a fallback.
        if (usableMask && (!hand.depthQuality || hand.depthQuality.support < 4 || hand.depthQuality.spread > .04)) {
          delete output.depth; delete output.depthQuality;
        }
      }
    }
    if (signal.depth.source === 'none' && output.depth !== undefined) signal.depth = {
      source: 'native', support: output.depthQuality?.support ?? 1, spread: output.depthQuality?.spread ?? .025 };
    if (signal.depth.source !== 'none') signal.stages[2] = { name: 'depth', status: 'applied',
      detail: signal.depth.source === 'mapped' ? `${signal.depth.support} high-confidence ${usableMask ? 'mask-gated ' : ''}ARKit map samples`
        : signal.mapRejected ? 'Mapped depth rejected; retained native foreground cluster' : 'Native ARKit wrist depth; map unavailable' };
    signals.push(signal); return output;
  });
  return { packet: { ...frame.hands, hands }, signals };
}

/** Trace for the immediate metadata path before its RGB/depth images arrive. */
export function nativeHandSignals(packet: PhoneHands): HandFusionSignal[] {
  return packet.hands.map(hand => ({ side: hand.side, seq: packet.seq, time: packet.time, observationKey: handObservationKey(hand),
    stages: [{ name: 'prediction', status: 'applied', detail: 'Bounded capture-time position and velocity prediction' },
      { name: 'rgb', status: 'applied', detail: 'MediaPipe wrist bearing in the ARKit camera frame' },
      { name: 'depth', status: hand.depth === undefined ? 'unavailable' : 'applied', detail: hand.depth === undefined ? 'Reach prior; no measured depth' : 'Native ARKit wrist depth' },
      { name: 'silhouette', status: 'waiting', detail: 'Awaiting exact-capture SAM mask' }],
    depth: { source: hand.depth === undefined ? 'none' : 'native', support: hand.depthQuality?.support ?? 0, spread: hand.depthQuality?.spread ?? 0 } }));
}
