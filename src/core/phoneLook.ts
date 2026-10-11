import { Euler, MathUtils, Quaternion, Vector3 } from 'three';

export interface GazeAngles { heading: number; pitch: number; roll: number }
function angleDifference(value: number, reference: number): number {
  return Math.atan2(Math.sin(value - reference), Math.cos(value - reference));
}
export function gazeAngles(rotation: Quaternion, previous?: GazeAngles, preservedHeading?: number): GazeAngles {
  const forward = new Vector3(0, 0, -1).applyQuaternion(rotation);
  const horizontal = Math.hypot(forward.x, forward.z), pitch = Math.atan2(forward.y, horizontal);
  const yaw = horizontal < 1e-6 ? previous?.heading ?? preservedHeading ?? 0 : Math.atan2(-forward.x, -forward.z);
  const remainder = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -pitch)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -yaw)).multiply(rotation);
  const roll = Math.atan2(2 * remainder.z * remainder.w, remainder.w * remainder.w - remainder.z * remainder.z);
  let selected: GazeAngles = { heading: yaw, pitch, roll };
  if (horizontal >= 1e-6) {
    // Equivalent YXZ angles distinguish looking past vertical from turning.
    // Pitch/roll continuity chooses the hemisphere without suppressing real yaw.
    const alternate: GazeAngles = { heading: yaw + Math.PI, pitch: Math.PI - pitch, roll: roll + Math.PI };
    if (previous) {
      const score = (angles: GazeAngles) => angleDifference(angles.pitch, previous.pitch) ** 2 + angleDifference(angles.roll, previous.roll) ** 2;
      const primaryScore = score(selected), alternateScore = score(alternate);
      if (alternateScore < primaryScore - 1e-10 || (Math.abs(alternateScore - primaryScore) < 1e-10
        && Math.abs(angleDifference(alternate.heading, previous.heading)) < Math.abs(angleDifference(selected.heading, previous.heading)))) selected = alternate;
    } else if (preservedHeading !== undefined
      && Math.abs(angleDifference(alternate.heading, preservedHeading)) < Math.abs(angleDifference(selected.heading, preservedHeading))) selected = alternate;
  }
  const referenceHeading = previous?.heading ?? preservedHeading;
  return {
    heading: referenceHeading === undefined ? selected.heading : referenceHeading + angleDifference(selected.heading, referenceHeading),
    pitch: previous ? previous.pitch + angleDifference(selected.pitch, previous.pitch) : selected.pitch,
    roll: previous ? previous.roll + angleDifference(selected.roll, previous.roll) : selected.roll,
  };
}

export function createHorizontalLookAssist() {
  let previous: GazeAngles | undefined, previousTime = 0, lastMotion = 0;
  let heldPitch: number | undefined, diagonal = false;
  const orientation = new Euler(0, 0, 0, 'YXZ');
  const holdThreshold = 6 * Math.PI / 180, releaseThreshold = 10 * Math.PI / 180;
  const minimumMotionSpeed = .5 * Math.PI / 180;
  return (rotation: Quaternion, time: number): Quaternion => {
    const angles = gazeAngles(rotation, previous);
    if (!previous || time < previousTime || time - previousTime > .35) {
      previous = angles; previousTime = time; lastMotion = time; heldPitch = undefined; diagonal = false;
      return rotation;
    }
    const yawStep = Math.abs(angles.heading - previous.heading), pitchStep = Math.abs(angles.pitch - previous.pitch);
    const motionThreshold = minimumMotionSpeed * (time - previousTime);
    if (Math.max(yawStep, pitchStep, Math.abs(angles.roll - previous.roll)) > motionThreshold) {
      if (time - lastMotion > .2) diagonal = false;
      lastMotion = time;
    }
    if (!diagonal && heldPitch === undefined && yawStep > motionThreshold && yawStep > pitchStep * 1.5) heldPitch = previous.pitch;
    previous = angles; previousTime = time;
    if (heldPitch === undefined) return rotation;
    const tilt = angles.pitch - heldPitch, magnitude = Math.abs(tilt);
    if (magnitude >= releaseThreshold) {
      // A deliberate diagonal gesture stays free until movement pauses.
      heldPitch = undefined; diagonal = true;
      return rotation;
    }
    const pitch = heldPitch + tilt * MathUtils.smoothstep(magnitude, holdThreshold, releaseThreshold);
    return new Quaternion().setFromEuler(orientation.set(pitch, angles.heading, angles.roll));
  };
}
