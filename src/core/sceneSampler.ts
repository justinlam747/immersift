import {
  CAMERA_ID, HUMANOID_ID, clipSourceTime, defaultValue, sampleTrack, trackId,
  type AnimationClip, type Channel, type Project, type SceneObject, type ShotCamera, type Track, type Vec3,
} from './project';
import { velocityTime, type VelocityTrack } from './velocity';

type TrackIndex = Map<string, Map<string, Track>>;
interface IndexedClip { clip: AnimationClip; tracks: TrackIndex }
export type FrameSampler = (target: string, channel: Channel, objectId?: string) => Vec3;
export type SceneSampler = (time: number) => FrameSampler;

function indexTracks(tracks: Track[]): TrackIndex {
  const index: TrackIndex = new Map();
  for (const track of tracks) {
    let objectTracks = index.get(track.objectId);
    if (!objectTracks) index.set(track.objectId, objectTracks = new Map());
    const id = trackId(track.target, track.channel);
    if (!objectTracks.has(id)) objectTracks.set(id, track);
  }
  return index;
}

function activeClip(clips: IndexedClip[] | undefined, time: number): IndexedClip | undefined {
  if (!clips) return undefined;
  let low = 0, high = clips.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (clips[middle].clip.start <= time) low = middle + 1;
    else high = middle;
  }
  // The latest started block remains active in a gap, holding its end pose.
  return clips[low - 1];
}

/** Compile one immutable project snapshot; recreate after scene edits. */
export function createSceneSampler(project: Project): SceneSampler {
  const objects = new Map<string, SceneObject>(project.objects.map(object => [object.id, object]));
  const cameras = new Map<string, ShotCamera>(project.cameras?.map(camera => [camera.id, camera]));
  if (project.camera) cameras.set(CAMERA_ID, project.camera);
  const tracks = indexTracks(project.tracks);
  const velocities = new Map<string, VelocityTrack>(project.velocities?.map(track => [track.objectId, track]));
  const clips = new Map<string, IndexedClip[]>();
  for (const clip of project.clips ?? []) {
    let objectClips = clips.get(clip.objectId);
    if (!objectClips) clips.set(clip.objectId, objectClips = []);
    objectClips.push({ clip, tracks: indexTracks(clip.tracks) });
  }
  for (const objectClips of clips.values()) objectClips.sort((a, b) => a.clip.start - b.clip.start);

  return time => {
    const frames = new Map<string, { tracks: Map<string, Track> | undefined; sourceTime: number }>();
    return (target, channel, objectId = HUMANOID_ID) => {
      let frame = frames.get(objectId);
      if (!frame) {
        const indexedClip = activeClip(clips.get(objectId), time);
        const velocity = velocities.get(objectId);
        const duration = velocity?.duration ?? project.duration;
        frame = {
          tracks: (indexedClip?.tracks ?? tracks).get(objectId),
          sourceTime: indexedClip ? clipSourceTime(indexedClip.clip, time)
            : velocity?.keys.length && time <= duration ? velocityTime(velocity.keys, time, duration) : time,
        };
        frames.set(objectId, frame);
      }
      const object = objects.get(objectId);
      const cameraValue = target === 'model' && channel !== 'scale' ? cameras.get(objectId)?.[channel] : undefined;
      const fallback = cameraValue ?? (channel === 'rotation' ? object?.pose?.[target] : undefined)
        ?? (target === 'model' && object ? object[channel] : defaultValue(target, channel));
      const value = sampleTrack(frame.tracks?.get(trackId(target, channel)), frame.sourceTime, fallback);
      return target === 'model' && channel === 'position' && object?.globalPosition
        ? value.map((v, axis) => v + object.globalPosition![axis]) as Vec3 : value;
    };
  };
}
