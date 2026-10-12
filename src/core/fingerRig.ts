import { boneName } from './characterRig';

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type FingerName = typeof FINGERS[number];
export const FINGER_JOINTS = (['L', 'R'] as const).flatMap(side => FINGERS.flatMap(finger => ([1, 2, 3] as const).map(segment => ({
  id: `finger.${finger}.${segment}.${side}`,
  side, finger, segment,
  aliases: [`DEF-${finger === 'thumb' ? 'thumb' : `f_${finger}`}.0${segment}.${side}`, `${side === 'L' ? 'Left' : 'Right'}Hand${finger[0].toUpperCase()}${finger.slice(1)}${segment}`],
}))));

// Fingers are optional on imported characters. An incomplete or ambiguous chain
// stays in its authored pose rather than partially following the camera.
export function mapFingerBones<T>(bones: { name: string; value: T }[]): Map<string, T> {
  const mapped = new Map<string, T>();
  for (const side of ['L', 'R'] as const) for (const finger of FINGERS) {
    const joints = FINGER_JOINTS.filter(joint => joint.side === side && joint.finger === finger);
    const matches = joints.map(joint => bones.filter(bone => joint.aliases.some(alias => boneName(alias) === boneName(bone.name))));
    if (matches.some(match => match.length !== 1) || new Set(matches.map(match => match[0].value)).size !== 3) continue;
    joints.forEach((joint, index) => mapped.set(joint.id, matches[index][0].value));
  }
  return mapped;
}
