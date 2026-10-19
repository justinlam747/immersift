import { humanoidAppearanceSchema, type HumanoidAppearance } from './humanoidAppearance';
import { MAX_COMPOSITION_DURATION } from './composition';
import { VIDEO_MODELS, DEFAULT_VIDEO_MODEL, type VideoModelId, type VideoResolution } from './videoModels';
import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { environmentSchema, type Environment } from './environment';
import type { Skybox } from './skybox';
import { validateVelocityKeys, velocitySceneTime, velocityTime, type VelocityKey, type VelocityTrack, type VelocityWindow } from './velocity';
import { validateValueHandles, valueProgress, type Axis, type ValueHandles } from './valueGraph';
import { propGeometrySchema, type PropGeometry } from './propGeometry';
import { cameraLensSchema, defaultCameraLens, type CameraLens } from './cameraOptics';
import { FINGER_JOINTS } from './fingerRig';
import { sceneKnowledgeSchema, type SceneKnowledge } from './sceneKnowledge';
import { sceneThemeSchema, characterLightingSchema, type SceneTheme, type CharacterLighting } from './sceneTheme';
import { migrateLegacyCameraTakes, validateCameraTakes, type CameraTake } from './cameraTakes';
import { validateWorkflow, type WorkflowGraph } from './workflow';
import { cameraLockSchema, type CameraLock } from './cameraLock';
import { validateSquishyBall, validateSquishDeformation, type SquishyBallConfig, type SquishDeformation } from './squishyBall';
import type { CompositionSnapshot } from './compositionSnapshot';

export type Vec3 = [number, number, number];
export type Channel = 'position' | 'rotation' | 'scale';
export type Ease = 'linear' | 'smooth' | 'ease-in' | 'ease-out';
export interface Keyframe { id: string; time: number; value: Vec3; ease: Ease; easePower?: number; rotationPath?: Vec3[]; valueHandles?: ValueHandles }
export const MAX_ROTATION_PATH_POINTS = 4096;
export interface Track { objectId: string; target: string; channel: Channel; keys: Keyframe[] }
export interface AnimationAsset {
  id: string; name: string; kind: SceneObject['kind'] | 'camera'; source: 'prepared' | 'ai' | 'edited';
  duration: number; tracks: Track[];
  range?: { start: number; end: number; duration: number };
  velocityKeys?: VelocityKey[];
  velocityWindow?: VelocityWindow;
  lens?: CameraLens;
  deformation?: SquishDeformation;
}
export interface AnimationClip {
  id: string; name: string; objectId: string; source: AnimationAsset['source'];
  cameraTakeId?: string;
  start: number; duration: number; sourceDuration: number; sourceStart: number; sourceEnd: number;
  tracks: Track[];
  velocityKeys?: VelocityKey[];
  velocityWindow?: VelocityWindow;
  lens?: CameraLens;
  deformation?: SquishDeformation;
}
export interface SceneObject {
  id: string; kind: 'humanoid' | 'box'; name: string;
  dimensions: Vec3; position: Vec3; rotation: Vec3; scale: Vec3; referenceAssetIds: string[];
  hidden?: boolean;
  pose?: Record<string, Vec3>;
  appearance?: HumanoidAppearance;
  geometry?: PropGeometry;
  squishy?: SquishyBallConfig;
  modelAssetId?: string;
  // Global translation shared by the static pose and all position animation.
  // Older scenes omit this layer and retain their original world coordinates.
  globalPosition?: Vec3;
}
export interface ImageRequest { id: string; prompt: string; guideAssetId?: string; count?: number; paired?: boolean; referenceAssetIds?: string[]; provider?: import('./imageProviders').ImageProvider }
export interface Generation {
  videoModel?: VideoModelId;
  videoResolution?: VideoResolution;
  aspectRatio?: '16:9' | '9:16';
  guideViewSignature?: string;
  // Preserve the composition guide used by the retained video when a newer guide is prepared.
  outputGuideAssetId?: string;
  guideAssetId: string; sourceSignature: string; jobId?: string; outputAssetId?: string; instructions?: string;
  imageRequest?: ImageRequest; imageAssetIds?: string[]; referenceAssetIds?: string[];
  imageSources?: Record<string, string>; baselineAssetId?: string;
  imagePairs?: Record<string, string>; imagePrompt?: string; dismissedImageAssetIds?: string[]; excludedReferenceAssetIds?: string[];
  uploadedImageAssetIds?: string[];
}
export interface ShotCamera { position: Vec3; rotation: Vec3; lens?: CameraLens; cameraLock?: CameraLock }
export interface SceneCamera extends ShotCamera { id: string; name: string }
export type ShotComposition = CompositionSnapshot;
export interface ShotClip {
  id: string; name: string; duration: number; sourceStart: number; sourceEnd: number;
  cameraId?: string;
  composition: ShotComposition;
}
export interface Project {
  sceneTheme?: SceneTheme;
  characterLighting?: CharacterLighting;
  sceneKnowledge?: SceneKnowledge;
  environment?: Environment;
  skybox?: Skybox;
  version: 2;
  id: string;
  rig: 'take-one-mannequin-v1';
  name: string;
  duration: number;
  fps: 30;
  objects: SceneObject[];
  tracks: Track[];
  clips?: AnimationClip[];
  velocities?: VelocityTrack[];
  camera?: ShotCamera;
  cameras?: SceneCamera[];
  cameraTakes?: CameraTake[];
  selectedCameraTakeId?: string;
  generation?: Generation;
  workflow?: WorkflowGraph;
  shots?: ShotClip[];
}
export interface BoneDefinition { id: string; name: string; parent: string | null; offset: Vec3; rest: Vec3 }
export const BONES: BoneDefinition[] = [
  { id: 'hips', name: 'Hips', parent: null, offset: [0, 1.02, 0], rest: [0, 0, 0] },
  { id: 'spine', name: 'Spine', parent: 'hips', offset: [0, .15, 0], rest: [0, 0, 0] },
  { id: 'chest', name: 'Chest', parent: 'spine', offset: [0, .22, 0], rest: [0, 0, 0] },
  { id: 'neck', name: 'Neck', parent: 'chest', offset: [0, .20, 0], rest: [0, 0, 0] },
  { id: 'head', name: 'Head', parent: 'neck', offset: [0, .10, 0], rest: [0, 0, 0] },
  { id: 'arm.L', name: 'Left upper arm', parent: 'chest', offset: [.25, .09, 0], rest: [0, 0, 12] },
  { id: 'forearm.L', name: 'Left forearm', parent: 'arm.L', offset: [0, -.30, 0], rest: [-8, 0, 0] },
  { id: 'hand.L', name: 'Left hand', parent: 'forearm.L', offset: [0, -.26, 0], rest: [0, 0, 0] },
  { id: 'arm.R', name: 'Right upper arm', parent: 'chest', offset: [-.25, .09, 0], rest: [0, 0, -12] },
  { id: 'forearm.R', name: 'Right forearm', parent: 'arm.R', offset: [0, -.30, 0], rest: [-8, 0, 0] },
  { id: 'hand.R', name: 'Right hand', parent: 'forearm.R', offset: [0, -.26, 0], rest: [0, 0, 0] },
  { id: 'thigh.L', name: 'Left thigh', parent: 'hips', offset: [.12, -.04, 0], rest: [0, 0, -3] },
  { id: 'shin.L', name: 'Left shin', parent: 'thigh.L', offset: [0, -.43, 0], rest: [0, 0, 0] },
  { id: 'foot.L', name: 'Left foot', parent: 'shin.L', offset: [0, -.43, 0], rest: [0, 0, 0] },
  { id: 'thigh.R', name: 'Right thigh', parent: 'hips', offset: [-.12, -.04, 0], rest: [0, 0, 3] },
  { id: 'shin.R', name: 'Right shin', parent: 'thigh.R', offset: [0, -.43, 0], rest: [0, 0, 0] },
  { id: 'foot.R', name: 'Right foot', parent: 'shin.R', offset: [0, -.43, 0], rest: [0, 0, 0] },
];

export const uid = () => crypto.randomUUID();
export const HUMANOID_ID = 'humanoid';
export const HUMANOID_DIMENSIONS: Vec3 = [.7, 1.9, .4];
export const CAMERA_ID = '__shot_camera__';
export const MAX_SCENE_CAMERAS = 16;
export function makeCamera(): ShotCamera {
  const position: Vec3 = [3.1, 2.1, 5.2];
  const rotation = fromQuaternion(new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(new Vector3(...position), new Vector3(0, .95, 0), new Vector3(0, 1, 0))));
  return { position, rotation, lens: { ...defaultCameraLens } };
}
export function sceneCameras(project: Project): SceneCamera[] {
  return [...(project.camera ? [{ ...project.camera, id: CAMERA_ID, name: 'Camera' }] : []), ...project.cameras ?? []];
}
export function getSceneCamera(project: Project, id: string): SceneCamera | undefined {
  return id === CAMERA_ID ? project.camera ? { ...project.camera, id, name: 'Camera' } : undefined : project.cameras?.find(camera => camera.id === id);
}
export const isSceneCamera = (project: Project, id: string) => !!getSceneCamera(project, id);
export function cameraLensAt(project: Project, time: number, id = CAMERA_ID): CameraLens | undefined {
  return clipAt(project, time, id)?.lens ?? getSceneCamera(project, id)?.lens;
}
export const hasTarget = (project: Project, id: string) => isSceneCamera(project, id) || project.objects.some(o => o.id === id && !o.hidden);
export const primaryTarget = (project: Project) => project.objects.find(o => !o.hidden)?.id ?? sceneCameras(project)[0]?.id ?? HUMANOID_ID;
export const hasCharacter = (project: Project) => project.objects.some(o => o.kind === 'humanoid' && !o.hidden);
export const hasPrimaryCharacter = (project: Project) => project.objects.some(o => o.id === HUMANOID_ID && o.kind === 'humanoid' && !o.hidden);
export function makeObject(kind: SceneObject['kind'], count = 0): SceneObject {
  return { id: kind === 'humanoid' ? HUMANOID_ID : uid(), kind, name: kind === 'humanoid' ? 'Mannequin' : `Box ${count + 1}`,
    dimensions: kind === 'humanoid' ? [...HUMANOID_DIMENSIONS] : [1, 1, 1], position: kind === 'humanoid' ? [0, 0, 0] : [1.5 + count % 4 * 1.25, 0, -Math.floor(count / 4) * 1.25 || 0], rotation: [0, 0, 0], scale: [1, 1, 1], referenceAssetIds: [] };
}
export const trackId = (target: string, channel: Channel) => `${target}:${channel}`;
export const snapTime = (time: number, duration: number) => Math.round(Math.max(0, Math.min(duration, time)) * 30) / 30;
export function makeProject(): Project {
  return { version: 2, id: uid(), rig: 'take-one-mannequin-v1', name: 'Untitled take', duration: 5, fps: 30, objects: [makeObject('humanoid')], tracks: [] };
}
export function defaultValue(target: string, channel: Channel): Vec3 {
  if (channel === 'scale') return [1, 1, 1];
  if (channel === 'rotation' && target !== 'model') return [...(BONES.find(b => b.id === target)?.rest ?? [0, 0, 0])] as Vec3;
  return [0, 0, 0];
}
export function toQuaternion(value: Vec3): Quaternion {
  return new Quaternion().setFromEuler(new Euler(...value.map(MathUtils.degToRad) as Vec3, 'XYZ'));
}
export function fromQuaternion(q: Quaternion): Vec3 {
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return [e.x, e.y, e.z].map(MathUtils.radToDeg) as Vec3;
}
// Keep the nearest equivalent Euler representation, including accumulated turns.
export function unwrapRotation(value: Vec3, reference: Vec3): Vec3 {
  const candidates: Vec3[] = [value, [value[0] + 180, 180 - value[1], value[2] + 180]];
  if (Math.abs(Math.cos(MathUtils.degToRad(value[1]))) < 1e-7) {
    candidates.push([value[0] - Math.sign(value[1]) * reference[2], value[1], reference[2]]);
  }
  return candidates.map(candidate => candidate.map((v, i) => v + 360 * Math.round((reference[i] - v) / 360)) as Vec3)
    .sort((a, b) => a.reduce((sum, v, i) => sum + (v - reference[i]) ** 2, 0) - b.reduce((sum, v, i) => sum + (v - reference[i]) ** 2, 0))[0];
}
function pointOnRotationPath(path: Vec3[], progress: number): { index: number; value: Vec3 } {
  if (progress <= 0) return { index: 0, value: [...path[0]] };
  if (progress >= 1) return { index: path.length - 2, value: [...path[path.length - 1]] };
  const rotations = path.map(toQuaternion);
  const lengths = rotations.slice(1).map((q, i) => rotations[i].angleTo(q));
  let remaining = lengths.reduce((sum, length) => sum + length, 0) * progress;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] > 1e-9 && remaining <= lengths[i]) {
      const t = remaining / lengths[i];
      const reference = path[i].map((v, axis) => MathUtils.lerp(v, path[i + 1][axis], t)) as Vec3;
      return { index: i, value: unwrapRotation(fromQuaternion(rotations[i].slerp(rotations[i + 1], t)), reference) };
    }
    remaining -= lengths[i];
  }
  return { index: path.length - 2, value: [...path[path.length - 1]] };
}
// Rotation routes are immutable during playback. Compile their geometry once,
// while mutable authoring paths continue through pointOnRotationPath above.
function compileRotationPath(path: Vec3[]) {
  const rotations = path.map(toQuaternion), lengths = new Float64Array(path.length - 1), distances = new Float64Array(path.length), segments: number[] = [];
  for (let index = 1; index < path.length; index++) {
    lengths[index - 1] = rotations[index - 1].angleTo(rotations[index]);
    distances[index] = distances[index - 1] + lengths[index - 1];
    if (lengths[index - 1] > 1e-9) segments.push(index - 1);
  }
  const total = distances[path.length - 1], rotation = new Quaternion();
  return (progress: number): Vec3 => {
    if (progress <= 0) return [...path[0]];
    if (progress >= 1) return [...path[path.length - 1]];
    const distance = total * progress;
    // Index only nondegenerate segments, including routes with long held spans.
    let low = 0, high = segments.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (distances[segments[middle] + 1] < distance) low = middle + 1; else high = middle;
    }
    if (low === segments.length) return [...path[path.length - 1]];
    const index = segments[low], t = (distance - distances[index]) / lengths[index];
    const reference = path[index].map((value, axis) => MathUtils.lerp(value, path[index + 1][axis], t)) as Vec3;
    return unwrapRotation(fromQuaternion(rotation.copy(rotations[index]).slerp(rotations[index + 1], t)), reference);
  };
}

function sampleTrackAt(track: Track | undefined, time: number, fallback: Vec3, paths?: ReadonlyMap<Vec3[], (progress: number) => Vec3>): Vec3 {
  if (!track?.keys.length) return [...fallback];
  const keys = track.keys;
  if (time <= keys[0].time) return [...keys[0].value];
  const last = keys[keys.length - 1];
  if (time >= last.time) return [...last.value];
  // Keys are sorted when authored or imported. Find the first key after the
  // playhead without scanning every preceding key on each animation frame.
  let low = 1, high = keys.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (keys[middle].time <= time) low = middle + 1;
    else high = middle;
  }
  const next = low;
  const a = keys[next - 1], b = keys[next];
  let t = (time - a.time) / (b.time - a.time);
  t = easeProgress(a.ease, t, a.easePower);
  const path = track.channel === 'rotation' ? b.rotationPath : undefined;
  const route = path ? paths?.get(path)?.(t) ?? pointOnRotationPath(path, t).value : undefined;
  // Numeric rotation keys retain their signed angles: 0 -> 360 is a full turn.
  return a.value.map((v, i) => {
    const progress = valueProgress(a, b, i as Axis, time);
    return progress === undefined ? route?.[i] ?? MathUtils.lerp(v, b.value[i], t) : MathUtils.lerp(v, b.value[i], progress);
  }) as Vec3;
}
export function sampleTrack(track: Track | undefined, time: number, fallback: Vec3): Vec3 {
  return sampleTrackAt(track, time, fallback);
}

/** Compile one immutable track; recreate after editing its keyframes or routes. */
export function createTrackSampler(track: Track) {
  let paths: Map<Vec3[], (progress: number) => Vec3> | undefined;
  if (track.channel === 'rotation') for (const key of track.keys) if (key.rotationPath) {
    paths ??= new Map();
    if (!paths.has(key.rotationPath)) paths.set(key.rotationPath, compileRotationPath(key.rotationPath));
  }
  return (time: number, fallback: Vec3): Vec3 => sampleTrackAt(track, time, fallback, paths);
}

export function easeProgress(ease: Ease, t: number, power = 2) {
  const exponent = Math.max(.25, Math.min(4, Number.isFinite(power) ? power : 2));
  return ease === 'smooth' ? t * t * (3 - 2 * t) : ease === 'ease-in' ? t ** exponent : ease === 'ease-out' ? 1 - (1 - t) ** exponent : t;
}
/** Sample the complete character pose while keeping the editor's major controls separate. */
export function sampleHumanoidPose(project: Project, time: number, objectId = HUMANOID_ID): Record<string, Vec3> {
  return Object.fromEntries([...BONES, ...FINGER_JOINTS].map(bone => [bone.id, sample(project, bone.id, 'rotation', time, objectId)]));
}
export function sample(project: Project, target: string, channel: Channel, time: number, objectId = HUMANOID_ID): Vec3 {
  const object = project.objects.find(o => o.id === objectId);
  const cameraValue = target === 'model' && channel !== 'scale' ? getSceneCamera(project, objectId)?.[channel] : undefined;
  const fallback = cameraValue ?? (channel === 'rotation' ? object?.pose?.[target] : undefined) ?? (target === 'model' && object ? object[channel] : defaultValue(target, channel));
  const clip = clipAt(project, time, objectId);
  const value = sampleTrack((clip?.tracks ?? project.tracks).find(t => t.objectId === objectId && t.target === target && t.channel === channel),
    clip ? clipSourceTime(clip, time) : motionTime(project, time, objectId), fallback);
  return target === 'model' && channel === 'position' && object?.globalPosition
    ? value.map((v, axis) => v + object.globalPosition![axis]) as Vec3 : value;
}
export function objectPosition(object: SceneObject): Vec3 {
  return object.position.map((v, axis) => v + (object.globalPosition?.[axis] ?? 0)) as Vec3;
}
export function relativePosition(project: Project, objectId: string, value: Vec3): Vec3 {
  const offset = project.objects.find(object => object.id === objectId)?.globalPosition;
  return value.map((v, axis) => v - (offset?.[axis] ?? 0)) as Vec3;
}
export function translateObject(project: Project, objectId: string, delta: Vec3): Project {
  const object = project.objects.find(value => value.id === objectId && !value.hidden);
  if (!object || !validVec(delta)) throw new Error('Select a visible object and a valid position.');
  const globalPosition = delta.map((v, axis) => v + (object.globalPosition?.[axis] ?? 0)) as Vec3;
  if (!validVec(globalPosition)) throw new Error('Invalid global position.');
  return { ...project, objects: project.objects.map(value => value.id === objectId ? { ...value, globalPosition } : value) };
}
// Between blocks, hold the previous end pose. Motion only advances inside a block.
export function clipAt(project: Project, time: number, objectId: string) {
  let found: AnimationClip | undefined;
  for (const clip of project.clips ?? []) if (clip.objectId === objectId && clip.start <= time && (!found || clip.start > found.start)) found = clip;
  return found;
}
export const clipTimelineTime = (clip: AnimationClip, time: number) => clip.sourceStart + Math.max(0, Math.min(1, (time - clip.start) / clip.duration)) * (clip.sourceEnd - clip.sourceStart);
export const clipTimelineSceneTime = (clip: AnimationClip, time: number) => clip.start + (time - clip.sourceStart) / (clip.sourceEnd - clip.sourceStart) * clip.duration;
export const clipSourceTime = (clip: AnimationClip, time: number) => velocityTime(clip.velocityKeys, clipTimelineTime(clip, time), clip.sourceDuration, clip.velocityWindow);
export const clipSceneTime = (clip: AnimationClip, time: number) => clipTimelineSceneTime(clip, velocitySceneTime(clip.velocityKeys, time, clip.sourceDuration, clip.velocityWindow));
export function motionTime(project: Project, time: number, objectId: string) {
  const track = project.velocities?.find(track => track.objectId === objectId);
  const duration = track?.duration ?? project.duration;
  return track?.keys.length && time <= duration ? velocityTime(track.keys, time, duration) : time;
}
export function motionSceneTime(project: Project, time: number, objectId: string) {
  const track = project.velocities?.find(track => track.objectId === objectId);
  return track?.keys.length ? velocitySceneTime(track.keys, time, track.duration ?? project.duration) : time;
}
// Capture the incoming route up to the playhead before extending it with a drag.
export function rotationPathTo(project: Project, target: string, time: number, objectId = HUMANOID_ID): Vec3[] {
  const clip = clipAt(project, time, objectId);
  if (clip) return rotationPathTo({ ...project, clips: undefined, velocities: undefined, tracks: clip.tracks, duration: clip.sourceDuration }, target, clipSourceTime(clip, time), objectId);
  if (project.velocities?.some(track => track.objectId === objectId)) return rotationPathTo({ ...project, velocities: undefined }, target, motionTime(project, time, objectId), objectId);
  const at = snapTime(time, project.duration);
  const track = project.tracks.find(t => t.objectId === objectId && t.target === target && t.channel === 'rotation');
  const previous = track?.keys.filter(k => k.time < at).at(-1);
  const value = sample(project, target, 'rotation', at, objectId);
  if (!previous) return [value];
  const next = track?.keys.find(k => k.time >= at);
  if (next?.rotationPath) {
    let progress = (at - previous.time) / (next.time - previous.time);
    progress = easeProgress(previous.ease, progress, previous.easePower);
    const point = pointOnRotationPath(next.rotationPath, progress);
    return [...next.rotationPath.slice(0, point.index + 1).map(v => [...v] as Vec3), value];
  }
  const steps = Math.max(1, Math.ceil(Math.max(...value.map((v, i) => Math.abs(v - previous.value[i]))) / 10));
  return Array.from({ length: steps + 1 }, (_, step) => previous.value.map((v, i) => MathUtils.lerp(v, value[i], step / steps)) as Vec3);
}
export function putKey(project: Project, target: string, channel: Channel, time: number, value: Vec3, ease: Ease = 'smooth', rotationPath?: Vec3[], objectId = HUMANOID_ID): Project {
  const next = structuredClone(project);
  let track = next.tracks.find(t => t.objectId === objectId && t.target === target && t.channel === channel);
  if (!track) { track = { objectId, target, channel, keys: [] }; next.tracks.push(track); }
  const at = snapTime(time, next.duration);
  const existing = track.keys.find(k => Math.abs(k.time - at) < 1 / 60);
  const sameValue = existing?.value.every((v, i) => v === value[i]);
  const previous = track.keys.filter(k => k.time < at).at(-1);
  const sampled = sample(next, target, channel, at, objectId);
  const incoming = channel === 'rotation' && previous
    ? rotationPath ?? (sampled.every((v, i) => v === value[i]) ? rotationPathTo(next, target, at, objectId) : undefined)
    : undefined;
  if (existing) { existing.value = [...value]; existing.ease = ease; }
  else track.keys.push({ id: uid(), time: at, value: [...value], ease });
  track.keys.sort((a, b) => a.time - b.time);
  const key = existing ?? track.keys.find(k => k.time === at)!;
  if (incoming) key.rotationPath = incoming.map(v => [...v] as Vec3);
  else if (!sameValue) delete key.rotationPath;
  // A changed start pose must not leave the next key pointing at a stale route.
  if (!sameValue) {
    const following = track.keys.find(k => k.time > at);
    if (following) delete following.rotationPath;
  }
  return next;
}
export function moveKey(project: Project, id: string, time: number): Project {
  const next = structuredClone(project);
  for (const track of next.tracks) {
    const key = track.keys.find(k => k.id === id);
    if (!key) continue;
    const predecessors = new Map(track.keys.map((k, i) => [k.id, track.keys[i - 1]?.id]));
    key.time = snapTime(time, next.duration);
    track.keys = track.keys.filter(k => k.id === id || Math.abs(k.time - key.time) >= 1 / 60).sort((a, b) => a.time - b.time);
    track.keys.forEach((k, i) => { if (predecessors.get(k.id) !== track.keys[i - 1]?.id) delete k.rotationPath; });
  }
  return next;
}
// Explicit portable format. Never trust imported files to name arbitrary joints or supply non-finite transforms.
export function parseProject(raw: string): Project {
  let p = JSON.parse(raw);
  if (p?.version === 1) {
    if (typeof p.hasCharacter !== 'boolean' || !Array.isArray(p.tracks) || p.tracks.length > 20) throw new Error('Invalid legacy scene.');
    const { hasCharacter: visible, ...legacy } = p;
    p = { ...legacy, version: 2, id: uid(), objects: [{ ...makeObject('humanoid'), hidden: !visible }], tracks: p.tracks.map((t: Track) => ({ ...t, objectId: HUMANOID_ID })) };
  }
  if (p && typeof p === 'object') delete p.demo;
  return validateProject(migrateLegacyCameraTakes(validateProject(p)));
}
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
export const validVec = (v: unknown, min = -10000, max = 10000): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max);
export function validateProject(input: unknown): Project {
  const p = structuredClone(input) as Project;
  const known = new Set([...BONES, ...FINGER_JOINTS].map(joint => joint.id));
  if (!p || p.version !== 2 || !validId(p.id) || p.rig !== 'take-one-mannequin-v1' || p.fps !== 30 || typeof p.name !== 'string' || p.name.length > 120 ||
    !Number.isFinite(p.duration) || p.duration < (p.shots !== undefined ? 1 / 30 - 1e-8 : 2) || p.duration > MAX_COMPOSITION_DURATION ||
    !Array.isArray(p.objects) || p.objects.length > 32 || !Array.isArray(p.tracks) || p.tracks.length > 115 + MAX_SCENE_CAMERAS * 2) throw new Error('This file is not a compatible composition scene.');
  if (p.shots !== undefined) {
    if (!Array.isArray(p.shots) || !p.shots.length || p.shots.length > MAX_COMPOSITION_DURATION * 30) throw new Error('Invalid shot sequence.');
    const ids = new Set<string>();
    let duration = 0;
    for (const shot of p.shots) {
      if (!shot || !validId(shot.id) || ids.has(shot.id) || typeof shot.name !== 'string' || !shot.name.trim() || shot.name.length > 120 ||
        ![shot.duration, shot.sourceStart, shot.sourceEnd].every(Number.isFinite) || shot.sourceStart < 0 || shot.duration < 1 / 30 - 1e-8 ||
        Math.abs(shot.duration - (shot.sourceEnd - shot.sourceStart)) > 1e-8 ||
        [shot.duration, shot.sourceStart, shot.sourceEnd].some(time => Math.abs(time * 30 - Math.round(time * 30)) > .0001)) throw new Error('Invalid shot source window.');
      const source = shot.composition;
      if (!source || ['shots', 'workflow', 'generation', 'cameraTakes', 'selectedCameraTakeId'].some(key => (source as unknown as Record<string, unknown>)[key] !== undefined)) throw new Error('A shot must contain only its composition.');
      shot.composition = validateProject(source);
      if (source.id !== p.id || shot.sourceEnd > source.duration + 1e-8) throw new Error('Invalid shot composition window.');
      if (shot.cameraId !== undefined && (!validId(shot.cameraId) || !getSceneCamera(shot.composition, shot.cameraId))) throw new Error('Invalid shot camera reference.');
      duration += shot.duration; ids.add(shot.id);
    }
    if (Math.abs(duration - p.duration) > 1e-8) throw new Error('The sequence duration must match its shots.');
  }
  // The retained scene is a source, independent of the trimmed master edit.
  const animationDuration = p.shots ? MAX_COMPOSITION_DURATION : p.duration;
  if (p.camera !== undefined && (!p.camera || !validVec(p.camera.position) || !validVec(p.camera.rotation))) throw new Error('Invalid camera pose.');
  if (p.camera?.lens !== undefined) p.camera.lens = cameraLensSchema.parse(p.camera.lens);
  if (p.cameraTakes !== undefined) p.cameraTakes = validateCameraTakes(p.cameraTakes, p.id);
  if (p.selectedCameraTakeId !== undefined && (!validId(p.selectedCameraTakeId) || !p.cameraTakes?.some(take => take.id === p.selectedCameraTakeId))) throw new Error('Invalid selected camera take.');
  if (p.workflow !== undefined) p.workflow = validateWorkflow(p.workflow);
  if (p.environment !== undefined) p.environment = environmentSchema.parse(p.environment);
  if (p.sceneTheme !== undefined) p.sceneTheme = sceneThemeSchema.parse(p.sceneTheme);
  if (p.characterLighting !== undefined) p.characterLighting = characterLightingSchema.parse(p.characterLighting);
  if (p.sceneKnowledge !== undefined) {
    p.sceneKnowledge = sceneKnowledgeSchema.parse(p.sceneKnowledge);
    if (p.sceneKnowledge.run?.job && p.sceneKnowledge.run.job.projectId !== p.id) throw new Error('Invalid scene knowledge world project.');
  }
  if (p.skybox !== undefined) {
    const s = p.skybox;
    if (!s || !validId(s.assetId) || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 255 ||
      !Number.isFinite(s.rotation) || s.rotation < 0 || s.rotation > 360 || !Number.isFinite(s.brightness) || s.brightness < 0 || s.brightness > 5 ||
      typeof s.lighting !== 'boolean' || typeof s.showFloor !== 'boolean') throw new Error('Invalid skybox settings.');
  }
  const objects = new Map<string, SceneObject>();
  for (const o of p.objects) {
    if (o?.appearance !== undefined) o.appearance = humanoidAppearanceSchema.parse(o.appearance);
    if (o?.pose !== undefined && (o.kind !== 'humanoid' || !o.pose || Array.isArray(o.pose) || typeof o.pose !== 'object' || !Object.entries(o.pose).every(([id, value]) => known.has(id) && validVec(value)))) throw new Error('Invalid static character pose.');
    if (o?.geometry !== undefined && (o.kind !== 'box' || !propGeometrySchema.safeParse(o.geometry).success)) throw new Error('Invalid prop geometry.');
    if (o?.squishy !== undefined) {
      validateSquishyBall(o.squishy);
      if (o.kind !== 'box' || o.modelAssetId || o.geometry?.parts.length !== 1 || o.geometry.parts[0].shape !== 'sphere') throw new Error('Squishy settings need a sphere prop.');
    }
    if (o?.modelAssetId !== undefined && (!validId(o.modelAssetId) || o.geometry !== undefined)) throw new Error('Invalid object model.');
    if (!o || !validId(o.id) || o.id === CAMERA_ID || objects.has(o.id) || !['humanoid', 'box'].includes(o.kind) ||
      (o.kind === 'box' && o.id === HUMANOID_ID) || typeof o.name !== 'string' || !o.name.trim() || o.name.length > 120 ||
      !validVec(o.dimensions, .05, 20) || !validVec(o.position) || !validVec(o.rotation) || !validVec(o.scale, .05, 10) ||
      (o.globalPosition !== undefined && !validVec(o.globalPosition)) ||
      !Array.isArray(o.referenceAssetIds) || o.referenceAssetIds.length > 9 || !o.referenceAssetIds.every(validId) ||
      (o.hidden !== undefined && typeof o.hidden !== 'boolean') ||
      (o.appearance !== undefined && o.kind !== 'humanoid')) throw new Error('Invalid scene object.');
    objects.set(o.id, o);
  }
  const cameraIds = new Set<string>(p.camera ? [CAMERA_ID] : []);
  if (p.cameras !== undefined) {
    if (!Array.isArray(p.cameras) || p.cameras.length + cameraIds.size > MAX_SCENE_CAMERAS) throw new Error(`A scene supports up to ${MAX_SCENE_CAMERAS} cameras.`);
    for (const camera of p.cameras) {
      if (!camera || !validId(camera.id) || camera.id === CAMERA_ID || camera.id === HUMANOID_ID || objects.has(camera.id) || cameraIds.has(camera.id) ||
        typeof camera.name !== 'string' || !camera.name.trim() || camera.name.length > 120 || !validVec(camera.position) || !validVec(camera.rotation)) throw new Error('Invalid scene camera.');
      cameraIds.add(camera.id);
      if (camera.lens !== undefined) camera.lens = cameraLensSchema.parse(camera.lens);
    }
  }
  for (const camera of sceneCameras(p)) if (camera.cameraLock !== undefined) {
    const lock = cameraLockSchema.parse(camera.cameraLock);
    if (objects.get(lock.targetId)?.kind !== 'humanoid') throw new Error('Camera locks need an available humanoid.');
    if (camera.id === CAMERA_ID) p.camera!.cameraLock = lock;
    else p.cameras!.find(value => value.id === camera.id)!.cameraLock = lock;
  }
  // Retain saved assets and job IDs from retired-provider projects. New requests use Seedance.
  if (p.generation && ['veo', 'ltx-draft'].includes(p.generation.videoModel as string)) p.generation.videoModel = DEFAULT_VIDEO_MODEL;
  const generationImages = new Set(Array.isArray(p.generation?.imageAssetIds) ? p.generation.imageAssetIds : []);
  if (p.generation?.guideViewSignature !== undefined && (typeof p.generation.guideViewSignature !== 'string' || p.generation.guideViewSignature.length > 1000)) throw new Error('Invalid guide view.');
  if (p.generation && ((p.generation.videoModel !== undefined && !VIDEO_MODELS.some(model => model.id === p.generation!.videoModel)) || (p.generation.videoResolution !== undefined && !['480p', '720p'].includes(p.generation.videoResolution)) || (p.generation.aspectRatio !== undefined && !['16:9', '9:16'].includes(p.generation.aspectRatio)) || !validId(p.generation.guideAssetId) || typeof p.generation.sourceSignature !== 'string' || p.generation.sourceSignature.length > 100 ||
    (p.generation.jobId !== undefined && !validId(p.generation.jobId)) || (p.generation.outputAssetId !== undefined && !validId(p.generation.outputAssetId)) || (p.generation.outputGuideAssetId !== undefined && !validId(p.generation.outputGuideAssetId)) ||
    (p.generation.imageRequest !== undefined && (!p.generation.imageRequest || !validId(p.generation.imageRequest.id) || typeof p.generation.imageRequest.prompt !== 'string' || !p.generation.imageRequest.prompt.trim() || p.generation.imageRequest.prompt.length > 4000 ||
      (p.generation.imageRequest.guideAssetId !== undefined && !validId(p.generation.imageRequest.guideAssetId)) || (p.generation.imageRequest.count !== undefined && (!Number.isSafeInteger(p.generation.imageRequest.count) || p.generation.imageRequest.count < 1)) || (p.generation.imageRequest.referenceAssetIds !== undefined && (!Array.isArray(p.generation.imageRequest.referenceAssetIds) || !p.generation.imageRequest.referenceAssetIds.every(validId))) || (p.generation.imageRequest.paired !== undefined && (typeof p.generation.imageRequest.paired !== 'boolean' || p.generation.imageRequest.paired && !p.generation.imageRequest.guideAssetId)))) ||
    (p.generation.imageAssetIds !== undefined && (!Array.isArray(p.generation.imageAssetIds) || !p.generation.imageAssetIds.every(validId))) ||
    (p.generation.uploadedImageAssetIds !== undefined && (!Array.isArray(p.generation.uploadedImageAssetIds) || !p.generation.uploadedImageAssetIds.every(id => validId(id) && generationImages.has(id)))) ||
    (p.generation.referenceAssetIds !== undefined && (!Array.isArray(p.generation.referenceAssetIds) || p.generation.referenceAssetIds.length > 9 || !p.generation.referenceAssetIds.every(validId))) ||
    (p.generation.imageSources !== undefined && (!p.generation.imageSources || typeof p.generation.imageSources !== 'object' || Array.isArray(p.generation.imageSources) || !Object.entries(p.generation.imageSources).every(([assetId, guideId]) => validId(assetId) && validId(guideId) && generationImages.has(assetId)))) ||
    (p.generation.baselineAssetId !== undefined && (!validId(p.generation.baselineAssetId) || !p.generation.imageSources?.[p.generation.baselineAssetId])) ||
    (p.generation.imagePrompt !== undefined && (typeof p.generation.imagePrompt !== 'string' || p.generation.imagePrompt.length > 4000)) ||
    (p.generation.dismissedImageAssetIds !== undefined && (!Array.isArray(p.generation.dismissedImageAssetIds) || !p.generation.dismissedImageAssetIds.every(validId))) ||
    (p.generation.excludedReferenceAssetIds !== undefined && (!Array.isArray(p.generation.excludedReferenceAssetIds) || p.generation.excludedReferenceAssetIds.length > 288 || !p.generation.excludedReferenceAssetIds.every(validId))) ||
    (p.generation.imagePairs !== undefined && (!p.generation.imagePairs || typeof p.generation.imagePairs !== 'object' || Array.isArray(p.generation.imagePairs) || !Object.entries(p.generation.imagePairs).every(([first, last]) => validId(first) && validId(last) && first !== last && generationImages.has(first) && generationImages.has(last) && !!p.generation!.imageSources?.[first] && p.generation!.imageSources[first] === p.generation!.imageSources[last] && !p.generation!.imagePairs![last]))) ||
    (p.generation.instructions !== undefined && (typeof p.generation.instructions !== 'string' || p.generation.instructions.length > 4000)))) throw new Error('Invalid generation assets.');
  const seenTracks = new Set<string>(), seenKeys = new Set<string>();
  if (p.velocities !== undefined) {
    if (!Array.isArray(p.velocities) || p.velocities.length > 32 + MAX_SCENE_CAMERAS) throw new Error('Invalid velocity tracks.');
    const ids = new Set<string>();
    for (const track of p.velocities) {
      if (!track || !(objects.has(track.objectId) || cameraIds.has(track.objectId)) || ids.has(track.objectId) || !Array.isArray(track.keys)) throw new Error('Invalid velocity track.');
      if (track.duration !== undefined && (!Number.isFinite(track.duration) || track.duration <= 0 || track.duration > animationDuration)) throw new Error('Invalid velocity duration.');
      validateVelocityKeys(track.keys, track.duration ?? animationDuration); ids.add(track.objectId);
    }
  }
  for (const track of p.tracks) {
    if (!track || !['position', 'rotation', 'scale'].includes(track.channel) || !Array.isArray(track.keys) || track.keys.length > MAX_COMPOSITION_DURATION * 30 + 1 ||
      (cameraIds.has(track.objectId) ? (track.target !== 'model' || track.channel === 'scale') :
        (!objects.has(track.objectId) || (track.target !== 'model' && (objects.get(track.objectId)?.kind !== 'humanoid' || !known.has(track.target) || (track.channel !== 'rotation' && !(track.target === 'hips' && track.channel === 'position'))))))) throw new Error('Unsupported object or bone track.');
    const id = `${track.objectId}:${trackId(track.target, track.channel)}`;
    if (seenTracks.has(id)) throw new Error('Duplicate animation track.');
    seenTracks.add(id);
    let previous = -1;
    let previousValue: Vec3 | undefined;
    for (const key of [...track.keys].sort((a, b) => a.time - b.time)) {
      if (!key || !validId(key.id) || seenKeys.has(key.id) || !Number.isFinite(key.time) || key.time < 0 || key.time > animationDuration ||
        Math.abs(key.time * 30 - Math.round(key.time * 30)) > .0001 || key.time <= previous || !['linear', 'smooth', 'ease-in', 'ease-out'].includes(key.ease) ||
        (key.easePower !== undefined && (!Number.isFinite(key.easePower) || key.easePower < .25 || key.easePower > 4)) ||
        !validVec(key.value) ||
        (track.channel === 'scale' && key.value.some(v => v < .05 || v > 10))) throw new Error('Invalid keyframe values.');
      validateValueHandles(key.valueHandles);
      if (key.rotationPath !== undefined) {
        const path = key.rotationPath;
        if (track.channel !== 'rotation' || !previousValue || !Array.isArray(path) || path.length < 2 || path.length > MAX_ROTATION_PATH_POINTS ||
          !path.every(v => validVec(v)) ||
          !path[0].every((v, i) => Math.abs(v - previousValue![i]) < .0001) ||
          !path[path.length - 1].every((v, i) => Math.abs(v - key.value[i]) < .0001)) throw new Error('Invalid rotation path.');
      }
      previous = key.time; previousValue = key.value; seenKeys.add(key.id);
    }
    track.keys.sort((a, b) => a.time - b.time);
  }
  if (p.clips !== undefined) {
    if (!Array.isArray(p.clips) || p.clips.length > 64) throw new Error('Too many animation blocks.');
    const ids = new Set<string>(), ends = new Map<string, number>();
    p.clips.sort((a, b) => (a?.start ?? 0) - (b?.start ?? 0));
    for (const clip of p.clips) {
      if (clip?.cameraTakeId !== undefined && (!validId(clip.cameraTakeId) || !p.cameraTakes?.some(take => take.id === clip.cameraTakeId))) throw new Error('Invalid camera take reference.');
      if (!clip || !validId(clip.id) || ids.has(clip.id) || !hasTarget(p, clip.objectId) || typeof clip.name !== 'string' || !clip.name.trim() || clip.name.length > 120 ||
        !['prepared', 'ai', 'edited'].includes(clip.source) || !Number.isFinite(clip.start) || clip.start < 0 || !Number.isFinite(clip.duration) || clip.duration < 1 / 30 - 1e-8 ||
        clip.start + clip.duration > animationDuration + 1e-8 || Math.abs(clip.start * 30 - Math.round(clip.start * 30)) > .0001 || Math.abs(clip.duration * 30 - Math.round(clip.duration * 30)) > .0001 ||
        !Number.isFinite(clip.sourceDuration) || clip.sourceDuration < 1 / 30 || clip.sourceDuration > MAX_COMPOSITION_DURATION || !Number.isFinite(clip.sourceStart) || !Number.isFinite(clip.sourceEnd) ||
        clip.sourceStart < 0 || clip.sourceEnd > clip.sourceDuration + 1e-8 || clip.sourceEnd - clip.sourceStart < 1e-8 ||
        (ends.get(clip.objectId) ?? 0) > clip.start + 1e-8 || !Array.isArray(clip.tracks)) throw new Error('Invalid or overlapping animation blocks.');
      if (clip.tracks.some(t => t.objectId !== clip.objectId || t.keys.some(k => k.time > clip.sourceDuration + 1e-8))) throw new Error('Invalid animation block tracks.');
      if (clip.lens !== undefined) {
        if (!isSceneCamera(p, clip.objectId)) throw new Error('Lens settings belong to camera blocks.');
        clip.lens = cameraLensSchema.parse(clip.lens);
      }
      if (clip.deformation !== undefined) {
        if (!objects.get(clip.objectId)?.squishy) throw new Error('Squish deformation needs a squishy ball.');
        validateSquishDeformation(clip.deformation, clip.sourceDuration);
      }
      validateProject({ ...p, shots: undefined, workflow: undefined, cameraTakes: undefined, selectedCameraTakeId: undefined, clips: undefined, velocities: undefined, duration: Math.max(2, clip.sourceDuration), tracks: clip.tracks });
      validateVelocityKeys(clip.velocityKeys, clip.sourceDuration);
      if (clip.velocityWindow) {
        const { start, end, from, to } = clip.velocityWindow;
        if (![start, end, from, to].every(Number.isFinite) || start < 0 || end > clip.sourceDuration || end <= start || from < 0 || to < from || to > clip.sourceDuration) throw new Error('Invalid velocity window.');
      } else if (clip.velocityWindow !== undefined) throw new Error('Invalid velocity window.');
      ids.add(clip.id); ends.set(clip.objectId, clip.start + clip.duration);
    }
  }
  return p;
}
