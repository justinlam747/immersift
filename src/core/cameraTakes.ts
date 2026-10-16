import { Quaternion } from 'three';
import { MAX_COMPOSITION_DURATION } from './composition';
import { z } from 'zod';
import { cameraLensSchema, type CameraLens } from './cameraOptics';
import { cameraRecordingSchema, type CameraRecording } from './phoneSettings';
import { interpolateMotionSample, type MotionSample } from './phoneMotion';
import { CAMERA_ID, cameraLensAt, clipSourceTime, fromQuaternion, getSceneCamera, makeCamera, sampleTrack, toQuaternion, uid, unwrapRotation, validId, validateProject, type AnimationAsset, type AnimationClip, type Project, type ShotCamera, type Track, type Vec3 } from './project';
import { cameraPoseAt } from './cameraPose';

/** A saved world-space trajectory, independent of the editable scene timeline. */
export interface CameraTake {
  version: 1; id: string; projectId: string; name: string; createdAt: string;
  cameraId: string; duration: number; samples: MotionSample[]; tracks: Track[];
  /** A frozen timeline source window preserves easing and velocity at any render frame rate. */
  playbackClip?: AnimationClip;
  fieldOfView: number; movementScale: number; startingTransform: ShotCamera;
  lens?: CameraLens; thumbnailAssetId?: string; referenceAssetIds?: string[];
  /** Complete immutable scene at capture time; playback uses this timeline window. */
  composition?: { project: CompositionSnapshot; start: number };
  recording: { source: 'phone' | 'desktop' | 'legacy'; fps: 30; sampleCount: number; originalClipId?: string; settings?: CameraRecording; trackingQuality?: 'normal' | 'limited' | 'unknown' };
}
export interface CreateCameraTakeOptions {
  id?: string; name?: string; cameraId?: string; createdAt?: string;
  samples?: MotionSample[]; movementScale?: number; startingTransform?: ShotCamera;
  fieldOfView?: number; lens?: CameraLens;
  source?: CameraTake['recording']['source']; originalClipId?: string;
  sourceStart?: number;
  settings?: CameraRecording; trackingQuality?: CameraTake['recording']['trackingQuality'];
}

export type CompositionSnapshot = Omit<Project, 'workflow' | 'generation' | 'cameraTakes' | 'selectedCameraTakeId'>;
export function compositionSnapshot(project: Project): CompositionSnapshot {
  const { workflow: _workflow, generation: _generation, cameraTakes: _takes, selectedCameraTakeId: _selected, ...source } = project;
  const copy = structuredClone(source);
  copy.clips = copy.clips?.map(({ cameraTakeId: _take, ...clip }) => clip);
  return copy;
}

const idSchema = z.string().refine(value => validId(value), 'Invalid persistent asset ID.');
const vectorSchema = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
const quaternionSchema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).refine(q => Math.abs(q.reduce((sum, v) => sum + v * v, 0) - 1) < .01, 'Invalid camera orientation.');
const takeSchema = z.object({
  version: z.literal(1), id: idSchema, projectId: idSchema, cameraId: idSchema,
  name: z.string().trim().min(1).max(120), createdAt: z.string().datetime(),
  duration: z.number().finite().min(1 / 30).max(MAX_COMPOSITION_DURATION),
  samples: z.array(z.object({ time: z.number().finite().min(0).max(MAX_COMPOSITION_DURATION), position: vectorSchema, quaternion: quaternionSchema }).strict()).min(2).max(4000),
  tracks: z.array(z.unknown()).min(2).max(2),
  playbackClip: z.unknown().optional(),
  fieldOfView: z.number().finite().min(1).max(179), movementScale: z.number().finite().min(.5).max(10),
  startingTransform: z.object({ position: vectorSchema, rotation: vectorSchema, lens: cameraLensSchema.optional() }).strict(),
  lens: cameraLensSchema.optional(), thumbnailAssetId: idSchema.optional(), referenceAssetIds: z.array(idSchema).max(256).optional(),
  composition: z.object({ project: z.unknown(), start: z.number().finite().min(0).max(MAX_COMPOSITION_DURATION) }).strict().optional(),
  recording: z.object({ source: z.enum(['phone', 'desktop', 'legacy']), fps: z.literal(30), sampleCount: z.number().int().min(2).max(4000),
    originalClipId: idSchema.optional(), settings: cameraRecordingSchema.optional(), trackingQuality: z.enum(['normal', 'limited', 'unknown']).optional() }).strict(),
}).strict();

export function retainBakedRotationArcs(track: Track) {
  for (let frame = 1; frame < track.keys.length; frame++) {
    const previous = track.keys[frame - 1].value, key = track.keys[frame];
    key.value = unwrapRotation(key.value, previous);
    // Effective look-at rotations may cross Euler singularities between frames.
    // Retain the short quaternion arc instead of interpolating the numeric axes.
    key.rotationPath = [[...previous], [...key.value]];
  }
}

export function validateCameraTakes(input: unknown, projectId: string): CameraTake[] {
  const takes = z.array(takeSchema).max(128).parse(input) as CameraTake[];
  const ids = new Set<string>();
  for (const take of takes) {
    if (take.projectId !== projectId || ids.has(take.id)) throw new Error('Invalid or duplicate camera take.');
    if (take.samples[0].time !== 0 || take.samples.at(-1)!.time > take.duration + 1e-7 || take.samples.some((s, i) => i > 0 && s.time <= take.samples[i - 1].time)) throw new Error('Invalid camera take timestamps.');
    if (take.recording.sampleCount !== take.samples.length) throw new Error('Invalid camera take sample count.');
    if (take.composition) {
      const source = take.composition.project;
      if (!source || ['workflow', 'generation', 'cameraTakes', 'selectedCameraTakeId'].some(key => (source as unknown as Record<string, unknown>)[key] !== undefined)) throw new Error('A take snapshot must contain only composition data.');
      take.composition.project = validateProject(source);
      if (source.id !== projectId || take.composition.start + take.duration > source.duration + 1e-6) throw new Error('Invalid composition take window.');
    }
    if (take.tracks.some(track => track.objectId !== CAMERA_ID || track.keys.some(key => key.time > take.duration + 1e-7))) throw new Error('Invalid camera take tracks.');
    // Reuse the retained editor's validation, including rotation arcs and interpolation handles.
    validateProject({ version: 2, id: projectId, rig: 'take-one-mannequin-v1', name: '', fps: 30,
      objects: [], camera: take.startingTransform, tracks: take.tracks, duration: Math.max(2, take.duration) });
    if (!take.tracks.some(track => track.channel === 'position') || !take.tracks.some(track => track.channel === 'rotation')) throw new Error('Camera takes need position and orientation tracks.');
    if (take.playbackClip !== undefined) {
      const clip = take.playbackClip;
      if (!clip || clip.objectId !== CAMERA_ID || clip.start !== 0 || clip.duration !== take.duration || clip.cameraTakeId !== undefined) throw new Error('Invalid camera take playback.');
      take.playbackClip = validateProject({ version: 2, id: projectId, rig: 'take-one-mannequin-v1', name: '', fps: 30,
        objects: [], camera: take.startingTransform, tracks: [], clips: [clip], duration: Math.max(2, take.duration) }).clips![0];
    }
    ids.add(take.id);
  }
  return takes;
}

/** Store a clone of captured samples and exact editable tracks; later edits never change it. */
export function createCameraTake(project: Project, asset: AnimationAsset, options: CreateCameraTakeOptions = {}): CameraTake {
  if (asset.kind !== 'camera') throw new Error('Save a camera trajectory as a camera take.');
  const cameraId = options.cameraId ?? CAMERA_ID;
  const camera = options.startingTransform ?? getSceneCamera(project, cameraId) ?? makeCamera();
  const tracks = structuredClone(asset.tracks).map(track => ({ ...track, objectId: CAMERA_ID }));
  const lens = options.lens ?? asset.lens ?? camera.lens;
  const samples = options.samples?.length ? options.samples.map(s => ({ time: s.time - options.samples![0].time, position: [...s.position] as Vec3, quaternion: [...s.quaternion] as MotionSample['quaternion'] }))
    .filter(s => s.time <= asset.duration + 1e-7) : Array.from({ length: Math.round(asset.duration * 30) + 1 }, (_, frame) => {
      const time = frame / 30;
      return { time, position: sampleTrack(tracks.find(t => t.channel === 'position'), time, camera.position),
        quaternion: toQuaternion(sampleTrack(tracks.find(t => t.channel === 'rotation'), time, camera.rotation)).toArray() };
    });
  if (options.samples?.length && samples.at(-1)!.time < asset.duration - 1e-9) {
    const origin = options.samples[0].time, end = origin + asset.duration;
    const index = options.samples.findIndex(sample => sample.time >= end);
    if (index < 1) throw new Error('The captured samples do not cover the camera take.');
    samples.push({ ...interpolateMotionSample(options.samples[index - 1], options.samples[index], end), time: asset.duration });
  }
  const start = samples[0];
  const startingPose = options.startingTransform ?? { position: start?.position ?? camera.position, rotation: start ? fromQuaternion(new Quaternion(...start.quaternion)) : camera.rotation };
  const startingTransform: ShotCamera = { position: startingPose.position, rotation: startingPose.rotation, ...(startingPose.lens ? { lens: startingPose.lens } : {}) };
  const take: CameraTake = { version: 1, id: options.id ?? uid(), projectId: project.id,
    name: options.name?.trim().slice(0, 120) || asset.name, createdAt: options.createdAt ?? new Date().toISOString(),
    cameraId, duration: asset.duration, samples, tracks,
    fieldOfView: options.fieldOfView ?? (lens ? 2 * Math.atan(35 / (16 / 9) / (2 * lens.focalLength)) * 180 / Math.PI : 38),
    movementScale: options.movementScale ?? 1, startingTransform: structuredClone(startingTransform),
    composition: { project: compositionSnapshot({ ...project, duration: Math.max(project.duration, (options.sourceStart ?? 0) + asset.duration) }), start: options.sourceStart ?? 0 },
    ...(lens ? { lens: { ...lens } } : {}),
    recording: { source: options.source ?? 'desktop', fps: 30, sampleCount: samples.length,
      ...(options.originalClipId ? { originalClipId: options.originalClipId } : {}),
      ...(options.settings ? { settings: { ...options.settings } } : {}),
      ...(options.trackingQuality ? { trackingQuality: options.trackingQuality } : {}) },
  };
  return validateCameraTakes([take], project.id)[0];
}

/** Import one visible camera block without changing its trims, speed or source interpolation. */
export function createCameraTakeFromClip(project: Project, clipId: string, options: Pick<CreateCameraTakeOptions, 'id' | 'name' | 'createdAt'> = {}): CameraTake {
  const clip = project.clips?.find(value => value.id === clipId), camera = clip && getSceneCamera(project, clip.objectId);
  if (!clip || !camera) throw new Error('Choose an available camera movement block.');
  const isolated = { ...project, clips: [...project.clips?.filter(value => value.objectId !== clip.objectId) ?? [], clip] }, frames = Math.round(clip.duration * 30);
  const poses = Array.from({ length: frames + 1 }, (_, frame) => {
    const time = frame === frames ? clip.duration : frame / 30;
    return { time, pose: cameraPoseAt(isolated, clip.start + time, clip.objectId)! };
  });
  const tracks: Track[] = (['position', 'rotation'] as const).map(channel => ({ objectId: CAMERA_ID, target: 'model', channel,
    keys: poses.map(({ time, pose }) => ({ id: uid(), time, value: pose[channel], ease: 'linear' })) }));
  if (camera.cameraLock) retainBakedRotationArcs(tracks[1]);
  const original = project.cameraTakes?.find(take => take.id === clip.cameraTakeId), lens = clip.lens ?? camera.lens;
  const take = createCameraTake(project, { id: clip.id, name: clip.name, kind: 'camera', source: clip.source, duration: clip.duration, tracks, lens }, {
    ...options, sourceStart: clip.start, cameraId: clip.objectId, originalClipId: clip.id, source: original?.recording.source ?? 'desktop',
    movementScale: original?.movementScale, settings: original?.recording.settings, trackingQuality: original?.recording.trackingQuality,
    startingTransform: { position: tracks[0].keys[0].value, rotation: tracks[1].keys[0].value, ...(lens ? { lens } : {}) },
  });
  if (!camera.cameraLock) {
    const { cameraTakeId: _backlink, ...playback } = structuredClone(clip);
    take.playbackClip = { ...playback, start: 0, objectId: CAMERA_ID,
      tracks: playback.tracks.map(track => ({ ...track, objectId: CAMERA_ID })), ...(lens ? { lens: { ...lens } } : {}) };
  }
  return validateCameraTakes([take], project.id)[0];
}

export function sampleCameraTake(take: CameraTake, time: number): MotionSample {
  const samples = take.samples, at = Math.max(0, Math.min(take.duration, time));
  if (take.playbackClip) {
    const clip = take.playbackClip, sourceTime = clipSourceTime(clip, at);
    return { time: at, position: sampleTrack(clip.tracks.find(track => track.channel === 'position'), sourceTime, take.startingTransform.position),
      quaternion: toQuaternion(sampleTrack(clip.tracks.find(track => track.channel === 'rotation'), sourceTime, take.startingTransform.rotation)).toArray() };
  }
  if (at <= samples[0].time) return { ...structuredClone(samples[0]), time: at };
  if (at >= samples.at(-1)!.time) return { ...structuredClone(samples.at(-1)!), time: at };
  let low = 1, high = samples.length - 1;
  while (low < high) { const middle = (low + high) >>> 1; if (samples[middle].time <= at) low = middle + 1; else high = middle; }
  return interpolateMotionSample(samples[low - 1], samples[low], at);
}

/** Replay on the output camera without mutating the saved trajectory or other cameras. */
export function previewCameraTake(project: Project, takeId: string): Project {
  const take = project.cameraTakes?.find(value => value.id === takeId);
  if (!take) throw new Error('Choose a saved camera take.');
  const playback = take.playbackClip ?? { source: 'edited' as const, start: 0, duration: take.duration, sourceDuration: take.duration, sourceStart: 0, sourceEnd: take.duration, tracks: take.tracks };
  const clip = { ...structuredClone(playback), id: `preview_${take.id}`.slice(0, 80), objectId: CAMERA_ID, cameraTakeId: take.id, name: take.name,
    ...(take.lens ? { lens: { ...take.lens } } : {}) };
  return validateProject({ ...project, duration: Math.max(project.duration, 2, take.duration), camera: { ...structuredClone(take.startingTransform), ...(take.lens ? { lens: { ...take.lens } } : {}) },
    tracks: project.tracks.filter(track => track.objectId !== CAMERA_ID),
    clips: [...project.clips?.filter(value => value.objectId !== CAMERA_ID) ?? [], clip],
    velocities: project.velocities?.filter(value => value.objectId !== CAMERA_ID), selectedCameraTakeId: takeId });
}

/** Promote compatible legacy camera clips lazily on file import, using stable IDs. */
export function migrateLegacyCameraTakes(project: Project): Project {
  if (project.cameraTakes !== undefined) return project;
  const clips = project.clips?.filter(clip => getSceneCamera(project, clip.objectId));
  if (!clips?.length) return project;
  const takes = clips.map(clip => {
    const frames = Math.round(clip.duration * 30);
    const poses = Array.from({ length: frames + 1 }, (_, frame) => cameraPoseAt(project, clip.start + frame / 30, clip.objectId)!);
    const tracks: Track[] = (['position', 'rotation'] as const).map(channel => ({ objectId: CAMERA_ID, target: 'model', channel,
      keys: poses.map((pose, frame) => ({ id: `legacy_${clip.id.slice(0, 55)}_${channel}_${frame}`, time: frame / 30,
        value: pose[channel], ease: 'linear' })) }));
    if (getSceneCamera(project, clip.objectId)?.cameraLock) retainBakedRotationArcs(tracks[1]);
    return createCameraTake(project, { id: clip.id, name: clip.name, kind: 'camera', source: 'edited', duration: clip.duration, tracks,
      lens: cameraLensAt(project, clip.start, clip.objectId) }, { id: `legacy_${clip.id}`.slice(0, 80), cameraId: clip.objectId, source: 'legacy',
        sourceStart: clip.start, originalClipId: clip.id, createdAt: '1970-01-01T00:00:00.000Z', trackingQuality: 'unknown' });
  });
  return { ...project, cameraTakes: takes, selectedCameraTakeId: takes[0].id,
    clips: project.clips?.map(clip => ({ ...clip, ...(takes.find(take => take.recording.originalClipId === clip.id) ? { cameraTakeId: takes.find(take => take.recording.originalClipId === clip.id)!.id } : {}) })) };
}
