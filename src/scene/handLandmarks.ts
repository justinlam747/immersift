import type { PhoneHands } from '../core/phoneHands';
import type { HandImageSource } from './handImageStream';

const connections = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [0, 17]];

/** observation is supplied only while the controller's latest raw packet is fresh. */
export function selectHandLandmarks(source: Pick<HandImageSource, 'time' | 'frame'>, observation?: PhoneHands):
  { packet: PhoneHands; approximateAgeMs?: number } | undefined {
  if (!observation || observation.status !== 'tracking' || !observation.hands.length) return;
  const difference = Math.abs(observation.time - source.time);
  if (!Number.isFinite(difference) || difference > .080001) return;
  const exact = source.frame && Math.abs(source.frame.time - source.time) < .000001 ? source.frame.hands : undefined;
  const packet = exact ?? observation;
  if (packet.status !== 'tracking' || !packet.hands.length) return;
  return { packet, ...(!exact && difference > .000001 ? { approximateAgeMs: Math.round(difference * 1000) } : {}) };
}

/** Draw the detector's image landmarks, never the filtered humanoid wrist target. */
export function drawHandLandmarks(context: CanvasRenderingContext2D, packet: Pick<PhoneHands, 'hands'>, width: number, height: number) {
  for (const hand of packet.hands) {
    context.strokeStyle = context.fillStyle = hand.side === 'Left' ? '#4be3a4' : '#80acff'; context.lineWidth = 2;
    for (const chain of connections) {
      context.beginPath(); chain.forEach((index, at) => {
        const point = hand.landmarks[index];
        if (at) context.lineTo(point[0] * width, point[1] * height); else context.moveTo(point[0] * width, point[1] * height);
      }); context.stroke();
    }
    for (const point of hand.landmarks) { context.beginPath(); context.arc(point[0] * width, point[1] * height, 2.5, 0, Math.PI * 2); context.fill(); }
    const [x, y] = hand.landmarks[0]; context.font = '15px sans-serif';
    context.fillText(hand.side, Math.max(2, Math.min(width - 48, x * width + 12)), Math.max(16, y * height - 12));
  }
}
