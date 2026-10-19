import { MAX_COMPOSITION_DURATION } from './composition';
import { CAMERA_ID, getSceneCamera, makeCamera, uid, type Project, type ShotClip, type ShotComposition } from './project';
import { compositionSnapshot } from './compositionSnapshot';

export type { ShotClip, ShotComposition } from './project';
export const SHOT_FRAME = 1 / 30;
const frame = (time: number) => Math.round(time * 30) / 30;

/** A precomp owns its animation, but never another edit or generation state. */
export const shotComposition = compositionSnapshot;

function cameraComposition(project: Project, cameraId = CAMERA_ID): ShotComposition {
  const source = shotComposition(project);
  if (!source.camera) source.camera = makeCamera();
  if (cameraId === CAMERA_ID) return source;
  const camera = getSceneCamera(source, cameraId);
  if (!camera) throw new Error('Choose an available camera for this shot.');
  const { id: _id, name: _name, ...pose } = camera;
  source.camera = pose;
  const cameraTracks = source.tracks.filter(track => track.objectId === cameraId).map(track => ({ ...structuredClone(track), objectId: CAMERA_ID, keys: track.keys.map(key => ({ ...structuredClone(key), id: uid() })) }));
  source.tracks = [...source.tracks.filter(track => track.objectId !== CAMERA_ID), ...cameraTracks];
  const cameraClips = source.clips?.filter(clip => clip.objectId === cameraId).map(clip => ({ ...structuredClone(clip), id: uid(), objectId: CAMERA_ID,
    tracks: clip.tracks.map(track => ({ ...structuredClone(track), objectId: CAMERA_ID, keys: track.keys.map(key => ({ ...structuredClone(key), id: uid() })) })) }));
  if (source.clips) source.clips = [...source.clips.filter(clip => clip.objectId !== CAMERA_ID), ...cameraClips ?? []];
  if (source.velocities) source.velocities = [...source.velocities.filter(track => track.objectId !== CAMERA_ID), ...source.velocities.filter(track => track.objectId === cameraId).map(track => ({ ...structuredClone(track), objectId: CAMERA_ID }))];
  return source;
}

function sequence(project: Project, shots: ShotClip[]): Project {
  const duration = frame(shots.reduce((total, shot) => total + shot.duration, 0));
  if (duration > MAX_COMPOSITION_DURATION) throw new Error(`The shot sequence supports up to ${MAX_COMPOSITION_DURATION} seconds.`);
  return { ...project, shots, duration };
}

function makeShot(project: Project, number: number, cameraId?: string): ShotClip {
  const composition = cameraComposition(project, cameraId), duration = frame(composition.duration);
  return { id: uid(), name: `Shot ${number}`, duration, sourceStart: 0, sourceEnd: duration, composition, cameraId: cameraId ?? CAMERA_ID };
}

export function createShotSequence(project: Project): Project {
  if (project.shots?.length) return project;
  const shot = makeShot(project, 1);
  return sequence({ ...project, camera: project.camera ?? structuredClone(shot.composition.camera),
    ...(project.velocities ? { velocities: project.velocities.map(track => ({ ...track, duration: track.duration ?? project.duration })) } : {}) }, [shot]);
}

/** New shots begin as independent copies, ready for a different camera setup. */
export function appendShot(project: Project, cameraId?: string): Project {
  const next = createShotSequence(project), shots = next.shots!;
  return sequence(next, [...shots, makeShot(shots.at(-1)!.composition, shots.length + 1, cameraId)]);
}

export function shotAt(project: Project, time: number): { shot: ShotClip; index: number; start: number; time: number } | undefined {
  if (!project.shots?.length) return undefined;
  const at = Number.isFinite(time) ? Math.max(0, Math.min(project.duration, time)) : 0;
  let start = 0;
  for (let index = 0; index < project.shots.length; index++) {
    const shot = project.shots[index], end = start + shot.duration;
    // Exact cut frames belong to the incoming shot. The final endpoint is held.
    if (at < end - 1e-8 || index === project.shots.length - 1) {
      return { shot, index, start, time: Math.max(shot.sourceStart, Math.min(shot.sourceEnd, shot.sourceStart + at - start)) };
    }
    start = end;
  }
}

const playbackProjects = new WeakMap<Project, Map<ShotClip, Project>>();
export function shotPlayback(project: Project, time: number): { project: Project; time: number } {
  const active = shotAt(project, time);
  if (!active) return { project, time };
  let cache = playbackProjects.get(project);
  if (!cache) playbackProjects.set(project, cache = new Map());
  let source = cache.get(active.shot);
  if (!source) {
    source = { ...active.shot.composition, environment: project.environment, skybox: project.skybox, sceneTheme: project.sceneTheme };
    cache.set(active.shot, source);
  }
  return { project: source, time: active.time };
}

/** Split the edit window without baking or retiming any source keyframes. */
export function splitShot(project: Project, id: string, time: number): Project {
  let start = 0;
  const index = project.shots?.findIndex(shot => { if (shot.id === id) return true; start += shot.duration; return false; }) ?? -1;
  if (index < 0) throw new Error('Choose an available shot to cut.');
  const shots = project.shots!, shot = shots[index], offset = frame(time - start);
  if (!Number.isFinite(offset) || offset < SHOT_FRAME - 1e-8 || shot.duration - offset < SHOT_FRAME - 1e-8) throw new Error('Cut at least one frame inside the shot.');
  const cut = frame(shot.sourceStart + offset);
  const first = { ...shot, duration: offset, sourceEnd: cut };
  const second = { ...shot, id: uid(), name: `${shot.name.slice(0, 114)} B`, sourceStart: cut, duration: frame(shot.duration - offset), composition: structuredClone(shot.composition) };
  return sequence(project, [...shots.slice(0, index), first, second, ...shots.slice(index + 1)]);
}

export function trimShot(project: Project, id: string, sourceStart: number, sourceEnd: number): Project {
  const shot = project.shots?.find(value => value.id === id);
  if (!shot) throw new Error('Choose an available shot to trim.');
  if (![sourceStart, sourceEnd].every(Number.isFinite)) throw new Error('Choose a valid shot source window.');
  const start = frame(sourceStart), end = frame(sourceEnd);
  if (start < 0 || end > shot.composition.duration + 1e-8 || end - start < SHOT_FRAME - 1e-8) throw new Error('Keep at least one frame within the shot source.');
  if (start === shot.sourceStart && end === shot.sourceEnd) return project;
  return sequence(project, project.shots!.map(value => value.id === id ? { ...value, sourceStart: start, sourceEnd: end, duration: frame(end - start) } : value));
}

export function moveShot(project: Project, id: string, direction: -1 | 1): Project {
  const shots = [...project.shots ?? []], from = shots.findIndex(shot => shot.id === id), to = from + direction;
  if (from < 0) throw new Error('Choose an available shot to move.');
  if (to < 0 || to >= shots.length) return project;
  [shots[from], shots[to]] = [shots[to], shots[from]];
  return sequence(project, shots);
}

export function deleteShot(project: Project, id: string): Project {
  const shot = project.shots?.find(value => value.id === id);
  if (!shot) throw new Error('Choose an available shot to delete.');
  const shots = project.shots!.filter(value => value.id !== id);
  if (shots.length) return sequence(project, shots);
  const { shots: _shots, ...outer } = project;
  return { ...outer, ...structuredClone(shot.composition), name: project.name, sceneKnowledge: project.sceneKnowledge,
    environment: project.environment, skybox: project.skybox, sceneTheme: project.sceneTheme };
}

export function replaceShotComposition(project: Project, id: string, composition: Project | ShotComposition): Project {
  const shot = project.shots?.find(value => value.id === id);
  if (!shot) throw new Error('Choose an available shot to edit.');
  if (shot.sourceEnd > composition.duration + 1e-8) throw new Error('Keep the composition long enough to cover its shot source window.');
  const source = shotComposition(composition);
  source.id = project.id;
  source.camera ??= makeCamera();
  const cameraId = shot.cameraId && getSceneCamera(source, shot.cameraId) ? shot.cameraId : CAMERA_ID;
  return { ...project, shots: project.shots!.map(value => value.id === id ? { ...value, cameraId, composition: source } : value) };
}

export function setShotCamera(project: Project, id: string, cameraId: string): Project {
  const shot = project.shots?.find(value => value.id === id);
  if (!shot) throw new Error('Choose an available shot to set its camera.');
  let composition: ShotComposition;
  if (cameraId === CAMERA_ID && shot.cameraId && shot.cameraId !== CAMERA_ID) {
    const canonical = shotComposition(project), source = shotComposition(shot.composition);
    const tracks = canonical.tracks.filter(track => track.objectId === CAMERA_ID);
    const clips = canonical.clips?.filter(clip => clip.objectId === CAMERA_ID) ?? [];
    const velocities = canonical.velocities?.filter(track => track.objectId === CAMERA_ID) ?? [];
    const duration = Math.max(source.duration, ...tracks.flatMap(track => track.keys.map(key => key.time)),
      ...clips.map(clip => clip.start + clip.duration), ...velocities.flatMap(track => [track.duration ?? canonical.duration, ...track.keys.map(key => key.time)]));
    composition = { ...source, duration, camera: canonical.camera ?? makeCamera(),
      tracks: [...source.tracks.filter(track => track.objectId !== CAMERA_ID), ...tracks],
      clips: [...source.clips?.filter(clip => clip.objectId !== CAMERA_ID) ?? [], ...clips],
      velocities: [...source.velocities?.filter(track => track.objectId !== CAMERA_ID).map(track => ({ ...track, duration: track.duration ?? source.duration })) ?? [], ...velocities] };
  } else composition = cameraComposition(shot.composition, cameraId);
  const next = replaceShotComposition(project, id, composition);
  return { ...next, shots: next.shots!.map(value => value.id === id ? { ...value, cameraId } : value) };
}
