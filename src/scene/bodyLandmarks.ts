import type { BodyPoseObservation } from '../core/bodyPose';

const connections = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 31], [24, 26], [26, 28], [28, 32], [0, 7], [0, 8]];

/** Draw only observed, confident body landmarks in the same RGB coordinate system. */
export function drawBodyLandmarks(context: CanvasRenderingContext2D, observation: BodyPoseObservation, width: number, height: number) {
  const points = observation.landmarks;
  const visible = (index: number) => points[index]?.visibility >= .65;
  context.save(); context.strokeStyle = context.fillStyle = '#e8b46a'; context.lineWidth = Math.max(2, width / 250);
  for (const [a, b] of connections) if (visible(a) && visible(b)) {
    context.beginPath(); context.moveTo(points[a].x * width, points[a].y * height);
    context.lineTo(points[b].x * width, points[b].y * height); context.stroke();
  }
  for (const point of points) if (point.visibility >= .65) {
    context.beginPath(); context.arc(point.x * width, point.y * height, Math.max(2, width / 180), 0, Math.PI * 2); context.fill();
  }
  context.restore();
}
