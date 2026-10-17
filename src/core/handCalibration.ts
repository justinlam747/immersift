import { ASSUMED_HAND_DEPTH, measuredHandDistance, measuredHandRange, type HandSide, type PhoneHands } from './phoneHands';
import { palmSpan } from './handGeometry';
import type { HandDepthMeasurement } from './handEstimator';

export interface ReachProfile { restSpan: number; reachSpan: number; restDistance: number; reachDistance: number }
export interface HandCalibrationState {
  step: 'idle' | 'rest' | 'reach' | 'test'; side: HandSide; progress: number; message: string;
  profiles: Partial<Record<HandSide, ReachProfile>>;
}
interface Measurement { time: number; span: number; x: number; y: number; camera: number[]; rotation: number[] }

// Focal-normalized palm width supports an image-size reach estimate, not metric depth sensing.
function measurement(packet: PhoneHands, side: HandSide, calibrating = true): Measurement | undefined {
  const hand = packet.hands.find(hand => hand.side === side && hand.confidence >= (calibrating ? .8 : 0));
  if (!hand || packet.status !== 'tracking') return;
  const wrist = hand.landmarks[0];
  if (calibrating) {
    if (hand.landmarks.some(point => point[0] < .05 || point[0] > .95 || point[1] < .05 || point[1] > .95)) return;
    const fromWrist = (index: number) => Math.hypot((hand.landmarks[index][0] - wrist[0]) / packet.intrinsics[0], (hand.landmarks[index][1] - wrist[1]) / packet.intrinsics[1]);
    if ([8, 12, 16, 20].filter(tip => fromWrist(tip) > fromWrist(tip - 2) * 1.1).length < 3) return;
  }
  const span = palmSpan(hand.landmarks, packet.intrinsics, hand.worldLandmarks);
  if (span === undefined) return;
  return { time: packet.time, span, x: wrist[0], y: wrist[1], camera: packet.cameraPosition, rotation: packet.cameraQuaternion };
}
function distanceFromSpan(span: number, profile: ReachProfile): number {
  const reach = Math.max(0, Math.min(1, (1 / span - 1 / profile.restSpan) / (1 / profile.reachSpan - 1 / profile.restSpan)));
  return profile.restDistance + reach * (profile.reachDistance - profile.restDistance);
}
export function estimatedHandDistance(packet: PhoneHands, side: HandSide, profile?: ReachProfile): number {
  const measured = measuredHandDistance(packet, side);
  if (measured !== undefined) return measured;
  const point = measurement(packet, side, false);
  return profile && point ? distanceFromSpan(point.span, profile) : ASSUMED_HAND_DEPTH;
}
export function createHandCalibration() {
  let state: HandCalibrationState = { step: 'idle', side: 'Left', progress: 0, message: '', profiles: {} };
  let samples: Measurement[] = [], restSpan = 0, distances = [0.3, 0.65], pending: ReachProfile | undefined, lastTime = -Infinity;
  let depthHistory: Partial<Record<HandSide, { distance: number; time: number }>> = {};
  const update = (patch: Partial<HandCalibrationState>) => { state = { ...state, ...patch }; };
  const resetWindow = (message: string) => { samples = []; update({ progress: 0, message }); };
  return {
    get: () => state,
    start(side: HandSide, restDistance: number, reachDistance: number) {
      if (!['Left', 'Right'].includes(side) || !Number.isFinite(restDistance) || !Number.isFinite(reachDistance)
        || restDistance < .15 || reachDistance > 1.2 || reachDistance - restDistance < .1 - 1e-9) return false;
      samples = []; pending = undefined; restSpan = 0; lastTime = -Infinity; distances = [restDistance, reachDistance];
      depthHistory = {};
      update({ side, step: 'rest', progress: 0, message: 'Bend your elbow comfortably. Face your open palm toward the camera and hold still.' });
      return true;
    },
    observe(packet: PhoneHands) {
      if (state.step !== 'rest' && state.step !== 'reach') return;
      if (packet.time <= lastTime) return;
      lastTime = packet.time;
      const point = measurement(packet, state.side);
      if (!point) { resetWindow(`Show your ${state.side.toLowerCase()} open palm fully in the camera.`); return; }
      const first = samples[0], last = samples.at(-1);
      if (first && (point.time - last!.time > .2 || Math.abs(point.span / first.span - 1) > .08
        || Math.hypot(point.x - first.x, point.y - first.y) > .025
        || Math.hypot(...point.camera.map((value, axis) => value - first.camera[axis])) > .025
        || Math.abs(point.rotation.reduce((sum, value, axis) => sum + value * first.rotation[axis], 0)) < Math.cos(3 * Math.PI / 360))) {
        resetWindow('Keep the phone and open palm still for one second.');
      }
      samples.push(point);
      const elapsed = point.time - samples[0].time;
      update({ progress: Math.min(1, Math.min(elapsed / .8, samples.length / 10)), message: 'Hold still…' });
      if (elapsed < .8 || samples.length < 10) return;
      const span = samples.reduce((sum, sample) => sum + sample.span, 0) / samples.length;
      samples = [];
      if (state.step === 'rest') {
        restSpan = span;
        update({ step: 'reach', progress: 0, message: 'Extend your arm comfortably away from the phone. Keep the same open palm facing the camera and hold still.' });
      } else if (span > restSpan * .85) {
        resetWindow('Move your hand farther from the phone, keeping your palm facing the camera.');
      } else {
        pending = { restSpan, reachSpan: span, restDistance: distances[0], reachDistance: distances[1] };
        update({ step: 'test', progress: 1, message: 'Bend and extend your arm to test the estimated reach. Save if it feels comfortable.' });
      }
    },
    // Raw evidence feeds the single world estimator; compatibility distance() retains its older standalone filtering API.
    range(packet: PhoneHands, side: HandSide): HandDepthMeasurement[] {
      const profile = state.step === 'test' && state.side === side ? pending : state.profiles[side];
      const sensor = measuredHandRange(packet, side), point = profile ? measurement(packet, side, false) : undefined;
      const ranges: HandDepthMeasurement[] = sensor ? [sensor] : [];
      if (profile && point) ranges.push({ distance: distanceFromSpan(point.span, profile), deviation: .08, source: 'calibrated' });
      return ranges;
    },
    distance(packet: PhoneHands, side: HandSide) {
      const profile = state.step === 'test' && state.side === side ? pending : state.profiles[side];
      const measured = measuredHandDistance(packet, side);
      const point = measured === undefined && profile ? measurement(packet, side, false) : undefined;
      const previous = depthHistory[side];
      const desired = measured ?? (point && profile ? distanceFromSpan(point.span, profile) : undefined);
      if (desired !== undefined && (!previous || packet.time > previous.time)) {
        const dt = packet.time - (previous?.time ?? -Infinity);
        const correction = previous ? (desired - previous.distance) * (1 - Math.exp(-dt / .06)) : 0;
        const distance = !previous || dt > .35 ? desired : previous.distance + Math.max(-1.5 * dt, Math.min(1.5 * dt, correction));
        depthHistory[side] = { distance, time: packet.time };
      }
      return depthHistory[side]?.distance ?? profile?.restDistance ?? ASSUMED_HAND_DEPTH;
    },
    save() {
      if (state.step !== 'test' || !pending) return false;
      update({ profiles: { ...state.profiles, [state.side]: pending }, step: 'idle', progress: 0, message: `${state.side} hand reach calibrated for this phone session.` });
      pending = undefined; depthHistory = {}; return true;
    },
    cancel() { samples = []; pending = undefined; depthHistory = {}; if (state.step !== 'idle') update({ step: 'idle', progress: 0, message: '' }); },
    reset() { samples = []; pending = undefined; depthHistory = {}; update({ step: 'idle', profiles: {}, progress: 0, message: '' }); },
  };
}
