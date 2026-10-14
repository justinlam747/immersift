import { Quaternion } from 'three';
import library from './locomotionClips.json';
import { BONES, fromQuaternion, uid, type AnimationAsset, type Track } from './project';

export const PREPARED_MOTIONS = ['idle', 'walk', 'jog', 'run'] as const;
export type PreparedMotion = typeof PREPARED_MOTIONS[number];

/** CC0 authored clips provide a local fallback, independent of AI configuration. */
export function preparedMotion(mode: PreparedMotion, duration: number): AnimationAsset {
  if (!PREPARED_MOTIONS.includes(mode) || !Number.isFinite(duration) || duration < .5 || duration > 10) throw new Error('Choose an existing motion clip and a duration of 0.5–10 seconds.');
  const clip = library.clips[mode], frames = Math.ceil(duration * 30);
  const tracks: Track[] = BONES.map((bone, boneIndex) => ({ objectId: 'humanoid', target: bone.id, channel: 'rotation',
    keys: Array.from({ length: frames + 1 }, (_, index) => {
      const time = Math.min(index / 30, duration), at = (time % clip.duration) / clip.duration * (clip.frames.length - 1), frame = Math.floor(at);
      const quaternion = new Quaternion().fromArray(clip.frames[frame][boneIndex]).slerp(new Quaternion().fromArray(clip.frames[Math.min(frame + 1, clip.frames.length - 1)][boneIndex]), at - frame);
      return { id: uid(), time, value: fromQuaternion(quaternion), ease: 'linear' };
    }) }));
  return { id: uid(), name: `${mode[0].toUpperCase()}${mode.slice(1)} · prepared clip`, kind: 'humanoid', source: 'prepared', duration, tracks };
}
