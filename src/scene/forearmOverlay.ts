import type { HandSide, PhoneHands } from '../core/phoneHands';
import type { BodyPoseObservation } from '../core/bodyPose';

export interface ForearmObservation {
  key: string;
  time: number;
  arms: { wrist: [number, number]; elbow: [number, number]; confidence: number }[];
  inferenceMs: number;
  body?: BodyPoseObservation;
}
export interface ForearmOverlayMatch {
  side: HandSide;
  wrist: [number, number];
  elbow: [number, number];
  confidence: number;
  /** Absolute difference between the pose capture and displayed RGB capture. */
  offsetMs: number;
}
type OverlaySource = { key: string; time: number; rgb: { width: number; height: number } };
const MIN_CONFIDENCE = .7, MAX_WRIST_DISTANCE = .06, MIN_FOREARM_LENGTH = .025;
const visible = (point: readonly number[] | undefined) => point && point.length >= 2
  && Number.isFinite(point[0]) && Number.isFinite(point[1]) && point[0] >= 0 && point[0] <= 1 && point[1] >= 0 && point[1] <= 1;
const nearTime = (a: number, b: number, limit: number) => Number.isFinite(a) && a >= 0
  && Number.isFinite(b) && b >= 0 && Math.abs(a - b) <= limit + 1e-6;

/** Match visible pose arms to fresh, selected hand observations without trusting pose handedness.
 * The caller must omit a hand observation after its receipt timeout or when tracking is off.
 * No held/predicted wrist or hidden elbow is used in this observational overlay.
 */
export function selectForearmOverlay(source: OverlaySource, observation?: PhoneHands, pose?: ForearmObservation): ForearmOverlayMatch[] {
  const { width, height } = source.rgb;
  if (!observation || observation.status !== 'tracking' || !pose || !Number.isFinite(width) || !Number.isFinite(height)
    || width <= 0 || height <= 0 || !nearTime(pose.time, source.time, .15)
    || !nearTime(observation.time, pose.time, .1) || !nearTime(observation.time, source.time, .15)) return [];
  // Normalize by the longer image edge so x/y distances represent the same pixel distance.
  const scale = Math.max(width, height);
  const distance = (a: readonly number[], b: readonly number[]) => Math.hypot((a[0] - b[0]) * width / scale, (a[1] - b[1]) * height / scale);
  const hands = observation.hands.filter(hand => hand.confidence >= MIN_CONFIDENCE && visible(hand.landmarks[0]));
  const arms = pose.arms.filter(arm => Number.isFinite(arm.confidence) && arm.confidence >= MIN_CONFIDENCE
    && visible(arm.wrist) && visible(arm.elbow) && distance(arm.wrist, arm.elbow) >= MIN_FOREARM_LENGTH);
  const candidates = hands.flatMap((hand, handIndex) => arms.flatMap((arm, armIndex) =>
    distance(hand.landmarks[0], arm.wrist) <= MAX_WRIST_DISTANCE && distance(hand.landmarks[0], arm.elbow) >= MIN_FOREARM_LENGTH
      ? [{ hand, arm, handIndex, armIndex }] : []));
  return candidates.filter(candidate => candidates.filter(other => other.handIndex === candidate.handIndex).length === 1
    && candidates.filter(other => other.armIndex === candidate.armIndex).length === 1).map(({ hand, arm }) => ({
    side: hand.side, wrist: [hand.landmarks[0][0], hand.landmarks[0][1]], elbow: [...arm.elbow],
    confidence: Math.min(hand.confidence, arm.confidence), offsetMs: Math.round(Math.abs(pose.time - source.time) * 1000),
  }));
}

export function drawForearms(context: CanvasRenderingContext2D, matches: ForearmOverlayMatch[], width: number, height: number): void {
  if (!matches.length) return;
  context.save(); context.lineWidth = 3; context.lineCap = 'round'; context.font = '13px sans-serif';
  for (const match of matches) {
    const [wx, wy] = [match.wrist[0] * width, match.wrist[1] * height], [ex, ey] = [match.elbow[0] * width, match.elbow[1] * height];
    context.strokeStyle = context.fillStyle = match.side === 'Left' ? '#f5b95f' : '#65dbef';
    context.beginPath(); context.moveTo(wx, wy); context.lineTo(ex, ey); context.stroke();
    context.beginPath(); context.arc(ex, ey, 4, 0, Math.PI * 2); context.fill();
    const label = match.side + ' forearm · MediaPipe Pose';
    const x = Math.max(4, Math.min(width - context.measureText(label).width - 4, ex + 10));
    context.fillText(label, x, Math.max(16, Math.min(height - 6, ey - 10)));
  }
  context.restore();
}
