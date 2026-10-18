import { clipSceneTime, motionSceneTime, type AnimationClip, type Channel, type Keyframe, type Project, type Track } from './project';

export interface TimelineLane { target: string; channel: Channel }
interface TimelineKeyframeOptions {
  active: boolean;
  objectId: string;
  clip?: AnimationClip;
  lanes: readonly TimelineLane[];
  selected: string;
  channel: Channel;
}
interface TimelineKeyframes { tracks: Track[]; keyTimes: number[]; findSelectedKey: (id: string | null) => Keyframe | undefined }
const EMPTY: TimelineKeyframes = { tracks: [], keyTimes: [], findSelectedKey: () => undefined };

/** Convert source times only when keyframes are displayed, and only for the visible lanes. */
export function prepareTimelineKeyframes(project: Project, options: TimelineKeyframeOptions): TimelineKeyframes {
  if (!options.active) return EMPTY;
  const { objectId, clip, lanes, selected, channel } = options;
  const sources = clip?.tracks ?? project.tracks;
  const converted = new Map<Track, Track>();
  const convertKey = (track: Track, key: Keyframe): Keyframe => ({ ...key,
    time: clip ? clipSceneTime(clip, key.time) - clip.start : motionSceneTime(project, key.time, track.objectId) });
  const inRange = (key: Keyframe) => !clip || key.time >= -1e-8 && key.time <= clip.duration + 1e-8;
  function convertTrack(track: Track): Track {
    let result = converted.get(track);
    if (!result) {
      result = { ...track, keys: track.keys.map(key => convertKey(track, key)).filter(inRange) };
      converted.set(track, result);
    }
    return result;
  }
  const tracks = sources.filter(track => track.objectId === objectId && lanes.some(lane => lane.target === track.target && lane.channel === track.channel)).map(convertTrack);
  // Navigation and the selected-key footer also work if their key is outside the visible lanes.
  const selectedTrack = sources.find(track => track.objectId === objectId && track.target === selected && track.channel === channel);
  const keyTimes = selectedTrack ? [...new Set(convertTrack(selectedTrack).keys.map(key => key.time))].sort((a, b) => a - b) : [];
  function findSelectedKey(selectedId: string | null): Keyframe | undefined {
    let selectedKey: Keyframe | undefined;
    if (selectedId) {
      for (const track of sources) {
        const key = track.keys.find(key => key.id === selectedId);
        if (!key) continue;
        selectedKey = converted.has(track) ? converted.get(track)!.keys.find(key => key.id === selectedId) : convertKey(track, key);
        if (selectedKey && !inRange(selectedKey)) selectedKey = undefined;
        break;
      }
    }
    return selectedKey;
  }
  return { tracks, keyTimes, findSelectedKey };
}
