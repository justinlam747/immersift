export const BODY_POSE_LANDMARK_COUNT = 33;

export interface BodyLandmark {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

/** Image and hip-centered, camera-relative world geometry from the same RGB capture. */
export interface BodyPoseObservation {
  key: string;
  time: number;
  landmarks: BodyLandmark[];
  worldLandmarks: BodyLandmark[];
  inferenceMs: number;
}

function validLandmark(value: unknown): value is BodyLandmark {
  if (!value || typeof value !== 'object') return false;
  const point = value as BodyLandmark;
  return [point.x, point.y, point.z, point.visibility].every(Number.isFinite)
    && point.visibility >= 0 && point.visibility <= 1;
}

export function validBodyPoseObservation(value: unknown): value is BodyPoseObservation {
  if (!value || typeof value !== 'object') return false;
  const observation = value as BodyPoseObservation;
  return typeof observation.key === 'string' && !!observation.key
    && Number.isFinite(observation.time) && observation.time >= 0
    && Number.isFinite(observation.inferenceMs) && observation.inferenceMs >= 0
    && [observation.landmarks, observation.worldLandmarks].every(points => Array.isArray(points)
      && points.length === BODY_POSE_LANDMARK_COUNT && points.every(validLandmark));
}

export function visibleBodyLandmark(observation: BodyPoseObservation, index: number, minimum = .65): boolean {
  const image = observation.landmarks[index], world = observation.worldLandmarks[index];
  return !!image && !!world && Math.min(image.visibility, world.visibility) >= minimum
    && image.x >= 0 && image.x <= 1 && image.y >= 0 && image.y <= 1;
}
