import { validateAnimation } from './clips';
import { BONES, fromQuaternion, sampleHumanoidPose, toQuaternion, uid, unwrapRotation, type AnimationAsset, type Project, type Track, type Vec3 } from './project';
import { FINGER_JOINTS } from './fingerRig';

export interface BodyPoseSample { time: number; joints: Record<string, Vec3> }
export interface BodyPoseAnchor { position: Vec3; rotation: Vec3; scale: Vec3; hipsOffset: Vec3 }

/** A transient pose uses the same canonical rotations as saved animation. */
export function previewBodyPose(project: Project, objectId: string, time: number, joints: Record<string, Vec3>): Project {
  const pose = { ...sampleHumanoidPose(project, time, objectId), ...joints };
  const keep = (track: Track) => track.objectId !== objectId || track.target === 'model' || track.channel !== 'rotation';
  return { ...project, objects: project.objects.map(object => object.id === objectId ? { ...object, pose } : object),
    tracks: project.tracks.filter(keep), clips: project.clips?.map(clip => clip.objectId === objectId ? { ...clip, tracks: clip.tracks.filter(keep) } : clip) };
}

export function bodyPoseTake(samples: BodyPoseSample[], objectId: string, duration: number, anchor?: BodyPoseAnchor): AnimationAsset {
  if (samples.length < 2 || duration < .1 || !Number.isFinite(duration)) throw new Error('Record at least two body poses before saving a take.');
  if (samples[0].time !== 0 || samples.some((sample, index) => !Number.isFinite(sample.time) || sample.time < 0 || sample.time > duration
    || index > 0 && sample.time <= samples[index - 1].time)) throw new Error('Body pose samples must start at zero and advance within the take.');
  const joints = [...BONES, ...FINGER_JOINTS.filter(joint => samples.some(sample => sample.joints[joint.id]))];
  const frames = Math.max(1, Math.round(duration * 30)), timelineDuration = frames / 30;
  const tracks: Track[] = joints.map(bone => {
    const rest: Vec3 = 'rest' in bone ? bone.rest : [0, 0, 0];
    const values = samples.map(sample => sample.joints[bone.id] ?? rest);
    const constant = values.every(value => value.every((axis, index) => Math.abs(axis - values[0][index]) < 1e-7));
    let cursor = 1, previous: Vec3 | undefined;
    const keys = (constant ? [0, frames] : Array.from({ length: frames + 1 }, (_, frame) => frame)).map(frame => {
      const sourceTime = frame / frames * duration;
      while (cursor < samples.length - 1 && samples[cursor].time < sourceTime) cursor++;
      const before = samples[cursor - 1], after = samples[cursor];
      const progress = Math.max(0, Math.min(1, (sourceTime - before.time) / (after.time - before.time)));
      const rotation = constant ? values[0] : progress <= 1e-8 ? values[cursor - 1] : progress >= 1 - 1e-8 ? values[cursor]
        : fromQuaternion(toQuaternion(values[cursor - 1]).slerp(toQuaternion(values[cursor]), progress));
      const value = previous ? unwrapRotation(rotation, previous) : rotation; previous = value;
      return { id: uid(), time: frame / 30, value, ease: 'linear' as const };
    });
    return { objectId, target: bone.id, channel: 'rotation', keys };
  });
  if (anchor) {
    for (const channel of ['position', 'rotation', 'scale'] as const) tracks.push({ objectId, target: 'model', channel,
      keys: [0, timelineDuration].map(time => ({ id: uid(), time, value: anchor[channel], ease: 'linear' })) });
    tracks.push({ objectId, target: 'hips', channel: 'position', keys: [0, timelineDuration].map(time => ({ id: uid(), time, value: anchor.hipsOffset, ease: 'linear' })) });
  }
  return validateAnimation({ id: uid(), name: 'Phone full-body take', kind: 'humanoid', source: 'edited', duration: timelineDuration, tracks });
}
