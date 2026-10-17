import { z } from 'zod';
import { MAX_COMPOSITION_DURATION } from './composition';
import { directorAgentSettingsSchema, directorViewSchema, type DirectorAssessment, type DirectorToolTrace } from './directorAgent';
import { MAX_ENVIRONMENT_REFERENCES, environmentRequestSchema, environmentSchema, type Environment } from './environment';
import { Vector3 } from 'three';
import { cameraPoseAt } from './cameraPose';
import { BONES, CAMERA_ID, HUMANOID_ID, HUMANOID_DIMENSIONS, clipAt, clipSourceTime, getSceneCamera, isSceneCamera, sceneCameras, motionTime, fromQuaternion, toQuaternion, unwrapRotation, makeCamera, relativePosition, sample, snapTime, uid, validateProject, type AnimationAsset, type Project, type Vec3 } from './project';
import { applyProposal, objectFromSpec, objectSpecSchema, sceneSignature } from './proposals';
import { clipProject, insertClip, replaceClipTracks, saveUnblockedKeyframes, transformClip, validateAnimation } from './clips';
import { propGeometrySchema } from './propGeometry';
import { editTransformKey } from './keyEditing';
import { characterLightingSchema, sceneThemePresetSchema, sceneThemeSchema } from './sceneTheme';
import { surfaceProbeSnapshotSchema } from './surfaceProbes';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const applySceneThemeArgsSchema = z.object({ preset: sceneThemePresetSchema, strength: sceneThemeSchema.shape.strength.optional(),
  overrides: sceneThemeSchema.omit({ preset: true, strength: true }).partial().optional() }).strict();
export const matchCharacterLightingArgsSchema = z.object({ lighting: characterLightingSchema.nullable(), reason: z.string().trim().min(1).max(1000) }).strict();
export const probeSceneSurfaceArgsSchema = z.object({ probeId: id.optional() }).strict();

const vector = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
const dimensions = objectSpecSchema.shape.dimensions;
const time = z.number().finite().min(0).max(MAX_COMPOSITION_DURATION);
const duration = z.number().finite().min(.5).max(MAX_COMPOSITION_DURATION);
const floorPoint = z.tuple([z.number().finite().min(-20).max(20), z.literal(0), z.number().finite().min(-20).max(20)]);
const floorOffset = z.tuple([z.number().finite().min(-40).max(40), z.literal(0), z.number().finite().min(-40).max(40)]);
const tracks = z.array(z.object({ target: z.string().max(40), channel: z.enum(['position', 'rotation', 'scale']), keys: z.array(z.object({ time, value: vector, ease: z.enum(['linear', 'smooth']) }).strict()).min(2).max(60) }).strict()).min(1).max(40);
export const directorActionSchema = z.discriminatedUnion('kind', [
  environmentRequestSchema.extend({ kind: z.literal('generate_environment') }),
  z.object({ kind: z.literal('set_scene_theme'), theme: sceneThemeSchema.nullable() }).strict(),
  z.object({ kind: z.literal('set_character_lighting'), lighting: characterLightingSchema.nullable() }).strict(),
  z.object({ kind: z.literal('set_placement'), location: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('absolute'), position: floorPoint }).strict(),
    z.object({ kind: z.literal('relative'), objectId: id, offset: floorOffset, time }).strict(),
  ]) }).strict(),
  z.object({ kind: z.literal('create_object'), objectId: id, spec: z.object(objectSpecSchema.shape).omit({ modelAssetId: true, appearance: true }).strict(), position: vector, rotation: vector }).strict(),
  z.object({ kind: z.literal('generate_object'), objectId: id, name: z.string().trim().min(1).max(120), prompt: z.string().trim().min(1).max(4000), sourceAssetId: id.optional(), dimensions, position: vector, rotation: vector }).strict(),
  z.object({ kind: z.literal('generate_character'), objectId: id, name: z.string().trim().min(1).max(120), prompt: z.string().trim().min(1).max(800), position: vector, rotation: vector }).strict(),
  z.object({ kind: z.literal('pose_character'), objectId: id, time, joints: z.array(z.object({ target: z.enum(BONES.map(bone => bone.id) as [string, ...string[]]), rotation: vector }).strict()).min(1).max(BONES.length) }).strict(),
  z.object({ kind: z.literal('update_object'), objectId: id, name: z.string().trim().min(1).max(120).optional(), dimensions: vector.optional(), geometry: propGeometrySchema.optional(), position: vector.optional(), rotation: vector.optional(), scale: vector.optional() }).strict(),
  z.object({ kind: z.literal('delete_object'), objectId: id }).strict(),
  z.object({ kind: z.literal('camera_pose'), position: vector, rotation: vector }).strict(),
  z.object({ kind: z.literal('animate'), objectId: id, name: z.string().trim().min(1).max(120), start: time, duration, tracks, replaceClipId: id.optional() }).strict(),
  z.object({ kind: z.literal('generate_motion'), objectId: id.optional(), prompt: z.string().trim().min(1).max(4000), start: time, duration: duration.max(10), replaceClipId: id.optional() }).strict(),
  z.object({ kind: z.literal('retime_clip'), clipId: id, start: time, duration }).strict(),
]);
export type DirectorAction = z.infer<typeof directorActionSchema>;
export const directorResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), message: z.string().trim().min(1).max(3000) }).strict(),
  z.object({ kind: z.literal('proposal'), message: z.string().trim().min(1).max(3000), actions: z.array(directorActionSchema).min(1).max(24) }).strict(),
]);
export type DirectorResponse = z.infer<typeof directorResponseSchema>;
export type DirectorResponseSource = 'live';
export const directorReferenceSchema = z.object({ assetId: id, label: z.string().trim().min(1).max(120) }).strict();
export type DirectorReference = z.infer<typeof directorReferenceSchema>;
export const directorMessageSchema = z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000), references: z.array(directorReferenceSchema).max(MAX_ENVIRONMENT_REFERENCES).optional() }).strict();
export type DirectorMessage = z.infer<typeof directorMessageSchema>;
export const directorContextSchema = z.object({
  objectId: id.nullable(), clipId: id.nullable(), time,
  jointId: z.string().refine(value => value === 'model' || BONES.some(bone => bone.id === value)).optional(),
  placement: vector.nullable(), view: z.object({ position: vector, rotation: vector, fov: z.number().min(1).max(179) }).strict().optional(),
}).strict();
export type DirectorContext = z.infer<typeof directorContextSchema>;
export const directorInputSchema = z.object({ sessionId: id, project: z.unknown(), context: directorContextSchema,
  agent: directorAgentSettingsSchema.optional(), agentViews: z.array(directorViewSchema).max(4).optional(),
  surfaceProbes: surfaceProbeSnapshotSchema.optional(),
  agentTask: z.object({ kind: z.enum(['assessment', 'iteration']), brief: z.string().max(4000), prompt: z.string().max(4000) }).strict().optional(),
  executionId: id.optional(),
  references: z.array(directorReferenceSchema).max(MAX_ENVIRONMENT_REFERENCES).optional(), environmentQuality: z.enum(['standard', 'draft']).optional(),
  messages: z.array(directorMessageSchema).max(30), text: z.string().trim().min(1).max(4000),
  image: z.string().max(1_400_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/).optional(),
}).strict();
export interface DirectorInput extends Omit<z.infer<typeof directorInputSchema>, 'project'> { project: Project }
export interface DirectorProposal {
  id: string; sessionId: string; projectId: string; revision: number; baseSignature: string;
  summary: string; actions: DirectorAction[]; status: 'pending' | 'approved' | 'cancelled' | 'applied'; source?: DirectorResponseSource;
}
export interface DirectorTurn { message: string; proposal?: DirectorProposal; source?: DirectorResponseSource;
  agent?: { trace: DirectorToolTrace[]; refinedPrompt?: string; refinementReason?: string; assessment?: DirectorAssessment };
}
export interface DirectorGeneratedObject { modelAssetId?: string; referenceAssetIds: string[]; environment?: Environment }
export type DirectorGenerationStage = 'environment' | 'object-concept' | 'object-mesh' | 'character' | 'optimize' | 'rig' | 'motion';
export interface DirectorSnapshotBindings { placements: Record<string, Vec3>; motionOffsets: Record<string, Vec3> }
export interface DirectorExecution {
  id: string; proposal: DirectorProposal; status: 'running' | 'ready' | 'failed' | 'cancelled' | 'applied';
  animations: Record<string, AnimationAsset>; generatedObjects?: Record<string, DirectorGeneratedObject>; error?: string; errorCode?: string;
  preparation?: { actionIndex: number; stage: DirectorGenerationStage };
  snapshot?: DirectorSnapshotBindings;
}
export function directorAssetsReady(actions: DirectorAction[], execution?: DirectorExecution | null) {
  return actions.every((action, index) => action.kind === 'generate_environment' ? !!execution?.generatedObjects?.[index]?.environment
    : action.kind === 'generate_object' || action.kind === 'generate_character' ? !!execution?.generatedObjects?.[index]?.modelAssetId
    : action.kind === 'generate_motion' ? !!execution?.animations[index] : true);
}
export type DirectorDecision = 'approve' | 'cancel' | 'applied' | 'refresh';
export function explicitDirectorDecision(text: string): 'approve' | 'cancel' | undefined {
  const clean = text.toLowerCase().trim().replace(/[.!?,]/g, '').replace(/\s+/g, ' ');
  if (/^(yes|yes please|yes do it|yes apply it|yep|yeah|correct|looks good|go ahead|do it|apply|apply it|approve|confirm|that is correct|that's correct)$/.test(clean)) return 'approve';
  if (/^(no|no thanks|cancel|cancel it|never mind|nevermind|stop|stop that|don't do it|do not apply)$/.test(clean)) return 'cancel';
}

export function directorSceneContext(project: Project, context: DirectorContext) {
  return { environment: project.environment, sceneTheme: project.sceneTheme, characterLighting: project.characterLighting,
    projectId: project.id, signature: sceneSignature(project), duration: project.duration, ...context,
    humanoidControls: BONES.map(({ id, name, rest }) => ({ id, name, rest })),
    objects: project.objects.filter(o => !o.hidden).map(o => ({ ...o, position: sample(project, 'model', 'position', context.time, o.id), rotation: sample(project, 'model', 'rotation', context.time, o.id), scale: sample(project, 'model', 'scale', context.time, o.id),
      ...(o.kind === 'humanoid' ? { jointPose: Object.fromEntries(BONES.map(bone => [bone.id, sample(project, bone.id, 'rotation', context.time, o.id)])) } : {}) })),
    camera: project.camera ? cameraPoseAt(project, context.time) : null,
    cameras: sceneCameras(project).map(camera => ({ ...camera, ...cameraPoseAt(project, context.time, camera.id)! })),
    clips: project.clips?.map(({ id, name, objectId, start, duration }) => ({ id, name, objectId, start, duration })) ?? [],
    tracks: project.tracks.map(t => ({ objectId: t.objectId, target: t.target, channel: t.channel, keys: t.keys.filter((_, i) => i === 0 || i === t.keys.length - 1) })),
  };
}

/** One pure, atomic command path used for validation, previews and acceptance. */
export function applyDirectorActions(project: Project, actions: DirectorAction[], animations: Record<string, AnimationAsset> = {}, allowPending = false, generatedObjects: Record<string, DirectorGeneratedObject> = {}, sceneTime = 0): Project {
  return prepareDirectorActions(project, actions, animations, allowPending, generatedObjects, undefined, sceneTime).project;
}

export function prepareDirectorActions(project: Project, actions: DirectorAction[], animations: Record<string, AnimationAsset> = {}, allowPending = false, generatedObjects: Record<string, DirectorGeneratedObject> = {}, snapshot?: DirectorSnapshotBindings, sceneTime = 0): { project: Project; placement?: Vec3 } {
  if (actions.filter(action => action.kind === 'generate_environment').length > 1) throw new Error('Generate one environment per filming set.');
  let next = validateProject(project);
  let placement: Vec3 | undefined;
  for (const [index, raw] of actions.entries()) {
    const action = directorActionSchema.parse(raw);
    if (action.kind === 'generate_environment') {
      const environment = generatedObjects[index]?.environment;
      if (!environment && !allowPending) throw new Error('The environment is not ready yet.');
      if (environment) next.environment = environmentSchema.parse(environment);
    } else if (action.kind === 'set_scene_theme') {
      if (action.theme) next.sceneTheme = action.theme;
      else delete next.sceneTheme;
    } else if (action.kind === 'set_character_lighting') {
      if (action.lighting) next.characterLighting = action.lighting;
      else delete next.characterLighting;
    } else if (action.kind === 'set_placement') {
      const location = action.location;
      if (snapshot?.placements[index]) placement = snapshot.placements[index];
      else if (location.kind === 'absolute') placement = location.position;
      else {
        if (!next.objects.some(object => object.id === location.objectId && !object.hidden)) throw new Error('The marker reference object no longer exists or is hidden.');
        if (location.time > next.duration) throw new Error('The marker reference time is outside the scene.');
        const origin = sample(next, 'model', 'position', location.time, location.objectId);
        placement = [origin[0] + location.offset[0], 0, origin[2] + location.offset[2]];
      }
      if (!floorPoint.safeParse(placement).success) throw new Error('Place the marker on the floor within 20 units of the scene origin on X and Z.');
      continue;
    } else if (action.kind === 'create_object') {
      const object = objectFromSpec(action.spec, next);
      if (object.kind === 'box' && action.objectId === HUMANOID_ID || next.objects.some(o => o.id === action.objectId)) throw new Error('An object with this ID already exists.');
      next.objects.push({ ...object, id: action.objectId, position: action.position, rotation: action.rotation });
    } else if (action.kind === 'generate_object' || action.kind === 'generate_character') {
      if (next.objects.some(object => object.id === action.objectId)) throw new Error('An object with this ID already exists. Use a new ID for generation.');
      const generated = generatedObjects[index];
      if (!generated?.modelAssetId && !allowPending) throw new Error('The generated model is not ready yet.');
      const object = objectFromSpec({ name: action.name, kind: action.kind === 'generate_character' ? 'humanoid' : 'box',
        dimensions: action.kind === 'generate_character' ? [...HUMANOID_DIMENSIONS] : action.dimensions,
        referenceAssetIds: generated?.referenceAssetIds ?? [], ...(generated ? { modelAssetId: generated.modelAssetId } : {}) }, next);
      next.objects.push({ ...object, id: action.objectId, position: action.position, rotation: action.rotation });
    } else if (action.kind === 'pose_character') {
      if (!next.objects.some(object => object.id === action.objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Select a visible humanoid before posing its joints.');
      if (action.time > next.duration) throw new Error('Choose a pose time inside the scene.');
      if (new Set(action.joints.map(joint => joint.target)).size !== action.joints.length) throw new Error('Specify each joint only once.');
      const clip = clipAt(next, action.time, action.objectId);
      if (next.clips?.some(value => value.objectId === action.objectId) && (!clip || action.time > clip.start + clip.duration)) throw new Error('Choose a time inside an animation block to pose this character.');
      const at = clip ? clipSourceTime(clip, action.time) : motionTime(next, action.time, action.objectId);
      let posed = clip ? clipProject(next, clip) : { ...next, velocities: undefined };
      for (const joint of action.joints) posed = editTransformKey(posed, { objectId: action.objectId, target: joint.target, channel: 'rotation', time: at, value: joint.rotation });
      next = clip ? replaceClipTracks(next, clip.id, posed.tracks) : { ...posed, velocities: next.velocities };
    } else if (action.kind === 'update_object') {
      const object = next.objects.find(o => o.id === action.objectId && !o.hidden);
      if (!object) throw new Error('The target object no longer exists.');
      if (action.scale && [next.tracks, ...next.clips?.filter(clip => clip.objectId === object.id).map(clip => clip.tracks) ?? []].some(tracks => tracks.some(track => track.objectId === object.id && track.target === 'model' && track.channel === 'scale' && track.keys.length))) throw new Error('This object has animated scale. Resize its dimensions or replace its scale animation.');
      if (action.position || action.rotation) {
        next = applyProposal(next, { id: 'director-placement', mode: 'live', baseSignature: sceneSignature(next), prompt: '', content: { kind: 'composition', placements: [{ objectId: object.id,
          position: action.position ?? sample(next, 'model', 'position', 0, object.id), rotation: action.rotation ?? sample(next, 'model', 'rotation', 0, object.id) }] } });
      }
      const { kind: _kind, objectId: _id, position: _p, rotation: _r, ...patch } = action;
      if (patch.dimensions) dimensions.parse(patch.dimensions);
      next.objects = next.objects.map(o => o.id === object.id ? { ...o, ...patch } : o);
    } else if (action.kind === 'delete_object') {
      if (!next.objects.some(o => o.id === action.objectId) && !isSceneCamera(next, action.objectId)) throw new Error('The target no longer exists.');
      const at = snapTime(sceneTime, next.duration);
      for (const camera of sceneCameras(next)) if (camera.cameraLock?.targetId === action.objectId) {
        const effective = cameraPoseAt(next, at, camera.id)!;
        for (const channel of ['position', 'rotation'] as const) {
          const clip = clipAt(next, at, camera.id);
          const posed = editTransformKey(clip ? clipProject(next, clip) : { ...next, velocities: undefined }, {
            objectId: camera.id, target: 'model', channel, value: effective[channel],
            time: clip ? clipSourceTime(clip, at) : motionTime(next, at, camera.id),
          });
          next = clip ? replaceClipTracks(next, clip.id, posed.tracks) : { ...posed, velocities: next.velocities };
        }
      }
      next.objects = next.objects.filter(o => o.id !== action.objectId);
      next.cameras = next.cameras?.filter(camera => camera.id !== action.objectId);
      next.tracks = next.tracks.filter(t => t.objectId !== action.objectId);
      next.clips = next.clips?.filter(c => c.objectId !== action.objectId);
      next.velocities = next.velocities?.filter(v => v.objectId !== action.objectId);
      if (action.objectId === CAMERA_ID) delete next.camera;
      if (next.camera?.cameraLock?.targetId === action.objectId) delete next.camera.cameraLock;
      next.cameras = next.cameras?.map(camera => {
        if (camera.cameraLock?.targetId !== action.objectId) return camera;
        const { cameraLock: _lock, ...retained } = camera;
        return retained;
      });
    } else if (action.kind === 'camera_pose') {
      if (next.tracks.some(t => t.objectId === CAMERA_ID) || next.clips?.some(c => c.objectId === CAMERA_ID)) throw new Error('The camera is animated. Propose a camera animation replacement to change its shot.');
      next.camera = { ...next.camera, position: action.position, rotation: action.rotation };
    } else if (action.kind === 'retime_clip') {
      if (!next.clips?.some(c => c.id === action.clipId)) throw new Error('The animation block no longer exists.');
      next = transformClip(next, action.clipId, action.start, action.duration);
    } else {
      const objectId = action.kind === 'generate_motion' ? action.objectId ?? HUMANOID_ID : action.objectId;
      if (objectId === CAMERA_ID && !next.camera) next.camera = makeCamera();
      const kind = isSceneCamera(next, objectId) ? 'camera' : next.objects.find(o => o.id === objectId && !o.hidden)?.kind;
      if (!kind) throw new Error('Add a visible target before animating it.');
      if (action.kind === 'generate_motion' && kind !== 'humanoid') throw new Error('Generate body motion for a humanoid; use keyframes for props and cameras.');
      if (action.replaceClipId) {
        const clip = next.clips?.find(c => c.id === action.replaceClipId && c.objectId === objectId);
        if (!clip) throw new Error('The animation to replace no longer exists.');
        next.clips = next.clips?.filter(c => c.id !== clip.id);
      } else if (next.tracks.some(t => t.objectId === objectId && t.keys.length) && !next.clips?.some(c => c.objectId === objectId)) {
        next = saveUnblockedKeyframes(next, objectId, action.start, action.start + action.duration);
      }
      let asset: AnimationAsset;
      if (action.kind === 'animate') {
        asset = validateAnimation({ id: uid(), name: action.name, kind, source: 'ai', duration: action.duration, tracks: action.tracks.map(t => ({ ...t, objectId, keys: t.keys.map(k => ({ ...k, id: uid(), value: t.target === 'model' && t.channel === 'position' ? relativePosition(next, objectId, k.value) : k.value })) })) });
      } else if (animations[String(index)]) {
        asset = validateAnimation(animations[String(index)]);
        const offset = snapshot?.motionOffsets[index];
        if (offset) asset = { ...asset, tracks: asset.tracks.map(track => track.target === 'model' && track.channel === 'position'
          ? { ...track, keys: track.keys.map(key => ({ ...key, value: relativePosition(next, objectId, key.value.map((value, axis) => value + offset[axis]) as Vec3) })) }
          : track) };
      }
      else if (allowPending) asset = { id: `pending-${index}`, name: action.prompt.slice(0, 120), kind: 'humanoid', source: 'ai', duration: action.duration,
        tracks: [{ objectId, target: 'model', channel: 'position', keys: [0, action.duration].map(time => ({ id: uid(), time, value: relativePosition(next, objectId, sample(next, 'model', 'position', action.start, objectId)), ease: 'linear' })) }] };
      else throw new Error('The generated motion is not ready yet.');
      next = insertClip(next, asset, objectId, action.start);
    }
    next = validateProject(next);
  }
  return { project: next, placement };
}

/** Object names whose unblocked keyframes this proposal will auto-save into a block before adding director motion. */
export function autosaveKeyframeTargets(project: Project, actions: DirectorAction[]): string[] {
  const names = new Set<string>();
  for (const action of actions) {
    if ((action.kind !== 'animate' && action.kind !== 'generate_motion') || action.replaceClipId) continue;
    const objectId = action.kind === 'generate_motion' ? action.objectId ?? HUMANOID_ID : action.objectId;
    if (project.tracks.some(t => t.objectId === objectId && t.keys.length) && !project.clips?.some(c => c.objectId === objectId)) {
      names.add(objectId === CAMERA_ID ? 'the camera' : getSceneCamera(project, objectId)?.name ?? project.objects.find(o => o.id === objectId)?.name ?? objectId);
    }
  }
  return [...names];
}

export function rebaseMotion(asset: AnimationAsset, project: Project, start: number, objectId = HUMANOID_ID): AnimationAsset {
  const motion = structuredClone(asset);
  const rotation = motion.tracks.find(t => t.target === 'model' && t.channel === 'rotation');
  const anchorRotation = sample(project, 'model', 'rotation', start, objectId);
  const delta = toQuaternion(anchorRotation).multiply(toQuaternion(rotation?.keys[0]?.value ?? [0, 0, 0]).invert());
  const track = motion.tracks.find(t => t.target === 'model' && t.channel === 'position');
  if (track?.keys.length) {
    const origin = track.keys[0].value, anchor = relativePosition(project, objectId, sample(project, 'model', 'position', start, objectId));
    track.keys = track.keys.map(key => ({ ...key, value: new Vector3(...key.value).sub(new Vector3(...origin)).applyQuaternion(delta).add(new Vector3(...anchor)).toArray() as Vec3 }));
  }
  let previous = anchorRotation;
  if (rotation) rotation.keys = rotation.keys.map(key => {
    const value = unwrapRotation(fromQuaternion(delta.clone().multiply(toQuaternion(key.value))), previous); previous = value;
    return { ...key, value, ...(key.rotationPath ? { rotationPath: key.rotationPath.map(point => unwrapRotation(fromQuaternion(delta.clone().multiply(toQuaternion(point))), value)) } : {}) };
  });
  return motion;
}
