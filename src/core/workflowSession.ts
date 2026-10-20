import { guideDimensions } from './guideQuality';
import { api, ApiError, type Job, type MotionJob } from './api';
import { compositionSnapshot, createCameraTakeFromClip, previewCameraTake, type CameraTake } from './cameraTakes';
import { insertClip } from './clips';
import { preparedMotion, type PreparedMotion } from './preparedMotion';
import { MAX_COMPOSITION_DURATION } from './composition';
import { CAMERA_ID, clipTimelineTime, isSceneCamera, makeCamera, relativePosition, sample, sampleTrack, translateObject, uid, validateProject, type AnimationAsset, type Project, type ShotClip, type Vec3 } from './project';
import { cameraPoseAt } from './cameraPose';
import { sceneSignature } from './proposals';
import { studio } from './store';
import { projectDocument } from './projectDocument';
import { shotAt } from './shots';
import { velocityTime } from './velocity';
import { exportGuide } from '../scene/guideExport';
import { extractVideoMotion } from '../scene/videoMotion';
import { addWorkflowNode, beginWorkflowNode, completeWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, currentWorkflowRevision, failWorkflowNode, mergeWorkflowReferences, updateWorkflowNode, workflowExecutionOrder, workflowGenerationReferences, workflowInputs, type WorkflowGraph, type WorkflowNode, type WorkflowOutput, type WorkflowSceneSnapshot } from './workflow';
import { DEFAULT_VIDEO_MODEL, videoDurationValid, type VideoModelId } from './videoModels';

/** Strip workspace state and take backlinks from a frozen render source. */
export function workflowSceneSnapshot(project: Project): WorkflowSceneSnapshot {
  return { ...compositionSnapshot(project), ...(project.shots?.length ? { shots: structuredClone(project.shots) } : {}) };
}

export function synchronizeWorkflow(project: Project): Project {
  let graph = project.workflow ?? createWorkflow();
  let scene = graph.nodes.find(node => node.type === 'scene');
  const snapshot = workflowSceneSnapshot(project), signature = sceneSignature(snapshot);
  if (!scene) {
    scene = createWorkflowNode('scene', { environmentAssetId: project.environment?.assetId, sceneSignature: signature, projectSnapshot: snapshot }, { position: { x: 0, y: 0 } });
    graph = addWorkflowNode(graph, scene);
  }
  if (!graph.nodes.some(node => node.execution || node.status === 'running')) {
    for (const node of graph.nodes) if ((node.type === 'scene' || node.type === 'splat-reference') && node.config.sceneSignature !== signature) {
      graph = updateWorkflowNode(graph, node.id, { environmentAssetId: project.environment?.assetId, sceneSignature: signature, projectSnapshot: snapshot });
    }
    // Scene is the complete render source. Keep an explicit dependency so even
    // older unconnected renders become stale when its camera or motion changes.
    for (const node of graph.nodes) if (node.type === 'reference-render' && !graph.connections.some(edge => edge.toNodeId === node.id && edge.toPortId === 'scene')) {
      graph = connectWorkflow(graph, { fromNodeId: scene.id, fromPortId: 'scene', toNodeId: node.id, toPortId: 'scene' });
    }
  }
  for (const take of project.cameraTakes ?? []) if (!graph.nodes.some(node => (node.type === 'camera-take' || node.type === 'take') && node.config.takeId === take.id)) {
    graph = addWorkflowNode(graph, createWorkflowNode(take.composition ? 'take' : 'camera-take', { takeId: take.id }, { label: take.name, position: { x: 40, y: 160 + (project.cameraTakes!.indexOf(take) * 1100) } }));
  }
  return graph === project.workflow ? project : { ...project, workflow: graph };
}

export function addTakeBranch(project: Project, takeId: string, options: { labelWithTake?: boolean } = {}): Project {
  const next = synchronizeWorkflow(project), graph = next.workflow!;
  const take = project.cameraTakes?.find(take => take.id === takeId);
  if (!take) throw new Error('Choose a saved camera take.');
  const scene = graph.nodes.find(node => node.type === 'scene')!;
  let camera = graph.nodes.find(node => node.type === 'camera-take' && node.config.takeId === takeId);
  if (!camera) {
    camera = createWorkflowNode('camera-take', { takeId }, { position: { x: 0, y: graph.nodes.length * 200 } });
  }
  const duration = take.duration;
  const row = Math.max(camera.position?.y ?? 0, ...graph.nodes.filter(node => node.type === 'reference-render').map(node => (node.position?.y ?? 0) + 860));
  const render = createWorkflowNode('reference-render', { duration }, { ...(options.labelWithTake ? { label: `${take.name} · Render`.slice(0, 120) } : {}), position: { x: 480, y: row } });
  let result = addWorkflowNode(graph.nodes.some(node => node.id === camera.id) ? graph : addWorkflowNode(graph, camera), render);
  result = connectWorkflow(result, { fromNodeId: scene.id, fromPortId: 'scene', toNodeId: render.id, toPortId: 'scene' });
  result = connectWorkflow(result, { fromNodeId: camera.id, fromPortId: 'trajectory', toNodeId: render.id, toPortId: 'camera' });
  if (!videoDurationValid(DEFAULT_VIDEO_MODEL, duration)) return { ...next, workflow: result };
  const generation = createWorkflowNode('ai-generation', { duration }, { ...(options.labelWithTake ? { label: `${take.name} · Generate`.slice(0, 120) } : {}), position: { x: 960, y: row } });
  const comparison = createWorkflowNode('output', {}, { position: { x: 1440, y: row } });
  result = addWorkflowNode(addWorkflowNode(result, generation), comparison);
  for (const connection of [
    { fromNodeId: render.id, fromPortId: 'video', toNodeId: generation.id, toPortId: 'reference' },
    { fromNodeId: render.id, fromPortId: 'video', toNodeId: comparison.id, toPortId: 'reference' },
    { fromNodeId: generation.id, fromPortId: 'video', toNodeId: comparison.id, toPortId: 'generated' },
  ]) result = connectWorkflow(result, connection);
  return { ...next, workflow: result };
}

/** Freeze timeline edits into independent takes before building their render branches. */
export function importCameraBlocks(project: Project, clipIds: string[]): Project {
  if (!clipIds.length) throw new Error('Choose at least one camera block.');
  if (project.workflow?.nodes.some(node => node.execution || node.status === 'running')) throw new Error('Finish the current workflow run before importing camera blocks.');
  // Build and validate every take before changing the project, so imports are atomic.
  const takes = [...new Set(clipIds)].map(id => createCameraTakeFromClip(project, id));
  let next: Project = { ...project, cameraTakes: [...project.cameraTakes ?? [], ...takes] };
  for (const take of takes) next = addTakeBranch(next, take.id, { labelWithTake: true });
  return validateProject(next);
}

export interface WorkflowServices {
  render: typeof exportGuide; upload: typeof api.upload; frame: typeof api.guideFrame;
  generate: typeof api.generate; job: typeof api.job; motion: typeof api.generateMotion; motionJob: typeof api.motionJob;
  save: typeof api.saveProject; wait: () => Promise<void>;
  assemble: typeof api.assembleWorkflowVideo;
  videoMotion: (project: Project, nodeId: string, videoAssetId: string, objectId: string) => Promise<import('./project').AnimationAsset>;
}

/** Resolve the recorded camera over the frozen complete scene, including every actor and prop. */
export function compositionTakeSource(project: Project, take: CameraTake): { project: Project; start: number } {
  const source = structuredClone(take.composition?.project ?? workflowSceneSnapshot(project));
  const start = take.composition?.start ?? 0;
  source.camera = { ...structuredClone(take.startingTransform), ...(take.lens ? { lens: take.lens } : {}) };
  source.tracks = source.tracks.filter(track => track.objectId !== CAMERA_ID);
  source.clips = [...source.clips?.filter(clip => clip.objectId !== CAMERA_ID) ?? [], {
    ...(take.playbackClip ?? { source: 'edited' as const, duration: take.duration, sourceDuration: take.duration, sourceStart: 0, sourceEnd: take.duration, tracks: take.tracks }),
    id: `take_${take.id}`.slice(0, 80), name: take.name, objectId: CAMERA_ID, start,
    ...(take.lens ? { lens: take.lens } : {}),
  }];
  source.velocities = source.velocities?.filter(track => track.objectId !== CAMERA_ID);
  return { project: validateProject(source), start };
}
const defaults: WorkflowServices = { videoMotion: extractVideoMotion, render: exportGuide, upload: api.upload, frame: api.guideFrame, generate: api.generate, job: api.job, motion: api.generateMotion, motionJob: api.motionJob, save: api.saveProject, assemble: api.assembleWorkflowVideo, wait: () => new Promise(resolve => setTimeout(resolve, 2000)) };
const running = new Set<string>();

function sceneFromInput(inputs: Record<string, WorkflowOutput[]>, project: Project): WorkflowSceneSnapshot {
  if (!inputs.scene?.length) return workflowSceneSnapshot(project);
  const scene = inputs.scene?.find(output => output.type === 'scene');
  if (scene?.type !== 'scene' || !scene.projectSnapshot) throw new Error('Run the Scene node before rendering.');
  return scene.projectSnapshot;
}
function motionForCharacter(graph: WorkflowGraph, nodeId: string) {
  const motion = workflowInputs(graph, nodeId).motion?.find(output => output.type === 'motion');
  return motion?.type === 'motion' ? motion.animation : undefined;
}

/** Explicit targets survive missing actors; older nodes retain their connected-character fallback. */
export function workflowMotionCharacterId(project: Project, nodeId: string): string | undefined {
  const graph = project.workflow;
  if (!graph) return undefined;
  const node = graph.nodes.find(node => node.id === nodeId);
  if (node?.type !== 'text-to-motion' && node?.type !== 'video-to-motion') return undefined;
  if (node.config.objectId !== undefined) return node.config.objectId;
  const character = graph.connections.filter(edge => edge.fromNodeId === nodeId).map(edge => graph.nodes.find(node => node.id === edge.toNodeId)).find(node => node?.type === 'character');
  return character?.type === 'character' ? character.config.objectId : project.objects.find(object => object.kind === 'humanoid' && !object.hidden)?.id;
}

function requireWorkflowMotionCharacter(project: Project, nodeId: string): string {
  const objectId = workflowMotionCharacterId(project, nodeId);
  if (!objectId || !project.objects.some(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Choose an available humanoid for this motion.');
  return objectId;
}

export function previewWorkflowMotion(project: Project, nodeId: string): Project {
  const graph = project.workflow!, node = graph.nodes.find(node => node.id === nodeId);
  const output = node && currentWorkflowRevision(node)?.outputs.find(output => output.type === 'motion');
  if (output?.type !== 'motion') throw new Error('Prepare this motion before previewing it.');
  const objectId = requireWorkflowMotionCharacter(project, nodeId);
  // A standalone motion preview must not be masked by the main edit's shots.
  const { shots: _shots, ...base } = project;
  return replaceCharacterMotion(base, node?.type === 'video-to-motion' ? inPlaceVideoMotion(output.animation, project, objectId, 0) : output.animation, objectId, 0);
}

function replaceCharacterMotion(project: Project, animation: import('./project').AnimationAsset, objectId: string, start: number): Project {
  const tracks = project.tracks.filter(track => track.objectId !== objectId), clips = project.clips?.filter(clip => clip.objectId !== objectId);
  const velocities = project.velocities?.filter(track => track.objectId !== objectId).map(track => ({ ...track, duration: track.duration ?? project.duration }));
  const duration = Math.max(2, project.duration, start + (animation.range?.duration ?? animation.duration), ...tracks.flatMap(track => track.keys.map(key => key.time)),
    ...clips?.map(clip => clip.start + clip.duration) ?? [], ...velocities?.flatMap(track => [track.duration ?? 0, ...track.keys.map(key => key.time)]) ?? []);
  return insertClip({ ...project, duration, tracks, clips, velocities }, animation, objectId, start);
}

function hasMotionCharacter(project: Project, objectId: string) {
  return project.objects.some(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden);
}

export type MotionApplicationTarget = { scope: 'scene' | 'shot'; shotId?: string };

/** Capture the intended shot before asynchronous preparation can move the playhead. */
export function resolveMotionApplicationTarget(editor: { project: Project; time: number; editingShotId: string | null; motionApplyScope: 'scene' | 'shot' }): MotionApplicationTarget {
  const document = projectDocument(editor.project);
  if (editor.motionApplyScope !== 'shot' || !document.shots?.length) return { scope: 'scene' };
  return { scope: 'shot', shotId: editor.editingShotId ?? shotAt(document, editor.time)?.shot.id };
}

/** Resolve the full edit even when the workflow is opened inside one precomp. */
export function workflowTextMotionTargets(project: Project, nodeId: string, application: MotionApplicationTarget = { scope: 'scene' }) {
  const objectId = requireWorkflowMotionCharacter(project, nodeId), document = projectDocument(project);
  if (application.scope === 'shot') {
    const shot = document.shots?.find(shot => shot.id === application.shotId);
    if (!shot) throw new Error('Choose an available shot before preparing motion.');
    if (!hasMotionCharacter(shot.composition, objectId)) throw new Error('Choose a humanoid that is visible in the selected shot before preparing motion.');
  } else if (document.shots?.length && !document.shots.some(shot => hasMotionCharacter(shot.composition, objectId))) throw new Error('Choose an available humanoid that appears in at least one shot before preparing motion.');
  return { document, objectId, application };
}

/** Check exactly the performer's authored motion that applying this result will replace. */
export function workflowTextMotionHasExistingMotion(project: Project, nodeId: string, application: MotionApplicationTarget = { scope: 'scene' }): boolean {
  const { document, objectId } = workflowTextMotionTargets(project, nodeId, application);
  const compositions = document.shots?.length
    ? document.shots.filter(shot => (application.scope === 'scene' || shot.id === application.shotId) && hasMotionCharacter(shot.composition, objectId)).map(shot => shot.composition)
    : [document];
  return compositions.some(composition => composition.clips?.some(clip => clip.objectId === objectId)
    || composition.tracks.some(track => track.objectId === objectId && track.keys.length > 0)
    || composition.velocities?.some(track => track.objectId === objectId && track.keys.length > 0));
}

/** Fit a performance's edit-time window into a precomp's unchanged source window. */
function replaceShotCharacterMotion(shot: ShotClip, animation: AnimationAsset, objectId: string, offset: number) {
  const length = animation.range?.duration ?? animation.duration, end = animation.range?.end ?? animation.duration;
  let motion: AnimationAsset;
  if (offset >= length - 1e-8) {
    // A later shot still needs a block: its final pose must not fall back to the
    // old animation or restart the performance after the generated motion ends.
    const time = velocityTime(animation.velocityKeys, end, animation.duration, animation.velocityWindow);
    motion = { ...animation, duration: shot.duration, range: undefined, velocityKeys: undefined, velocityWindow: undefined,
      tracks: animation.tracks.filter(track => track.keys.length).map(track => ({ ...track,
        keys: [{ id: uid(), time: 0, value: sampleTrack(track, time, [0, 0, 0]), ease: 'linear' }] })) };
  } else {
    const start = animation.range?.start ?? 0, sourcePerSecond = (end - start) / length;
    const duration = Math.min(shot.duration, length - offset);
    motion = { ...animation, range: { start: start + offset * sourcePerSecond, end: start + (offset + duration) * sourcePerSecond, duration } };
  }
  const applied = replaceCharacterMotion(shot.composition, motion, objectId, shot.sourceStart);
  // insertClip normally grows the scene to an integer second. A source precomp
  // already has enough room for its visible window and must retain its timing.
  return compositionSnapshot(validateProject({ ...applied, duration: shot.composition.duration }));
}

/** Apply a saved result without another provider request; replacing one performer is one undo step. */
export function applyWorkflowTextMotion(nodeId: string, application?: MotionApplicationTarget): string {
  const editor = studio.get(), project = editor.project, graph = project.workflow;
  if (editor.phoneControl || editor.preview || editor.exporting || editor.playing) throw new Error('Finish playback or capture before applying motion.');
  if (running.has(project.id) || graph?.nodes.some(node => node.execution || node.status === 'running')) throw new Error('Wait for this workflow run to finish before applying motion.');
  const node = graph?.nodes.find(node => node.id === nodeId), revision = node && currentWorkflowRevision(node);
  const output = revision?.outputs.find(output => output.type === 'motion');
  if (node?.type !== 'text-to-motion' || node.status !== 'completed' || !revision || revision.configRevision !== node.configRevision
    || JSON.stringify(revision.config) !== JSON.stringify(node.config) || output?.type !== 'motion') throw new Error('Prepare this motion with the current settings before applying it.');
  const { objectId, application: target, document: source } = workflowTextMotionTargets(project, nodeId, application ?? resolveMotionApplicationTarget(editor));
  const preferredShotId = target.shotId ?? editor.editingShotId ?? shotAt(source, editor.time)?.shot.id;
  let clipId = '';
  studio.editProjectDocument(document => {
    if (!document.shots?.length) {
      const applied = replaceCharacterMotion(document, output.animation, objectId, 0);
      clipId = applied.clips!.find(clip => clip.objectId === objectId)!.id;
      return applied;
    }
    let elapsed = 0;
    return { ...document, shots: document.shots.map(shot => {
      const offset = target.scope === 'scene' ? elapsed : 0;
      elapsed += shot.duration;
      if ((target.scope === 'shot' && target.shotId !== shot.id) || !hasMotionCharacter(shot.composition, objectId)) return shot;
      const composition = replaceShotCharacterMotion(shot, output.animation, objectId, offset);
      const appliedId = composition.clips!.find(clip => clip.objectId === objectId)!.id;
      if (!clipId || shot.id === preferredShotId) clipId = appliedId;
      return { ...shot, composition };
    }) };
  });
  studio.notifySceneApplied(project);
  return clipId;
}

/** Freeze placement at insertion time; video landmarks supply rotation, never scene translation. */
export function inPlaceVideoMotion(animation: import('./project').AnimationAsset, project: Project, objectId: string, time: number) {
  const tracks = animation.tracks.filter(track => track.target !== 'model' && !(track.target === 'hips' && track.channel === 'position'));
  for (const [target, channel] of [['model', 'position'], ['model', 'rotation'], ['model', 'scale'], ['hips', 'position']] as const) {
    const sampled = sample(project, target, channel, time, objectId);
    const value = target === 'model' && channel === 'position' ? relativePosition(project, objectId, sampled) : sampled;
    tracks.push({ objectId, target, channel, keys: [0, animation.duration].map(time => ({ id: uid(), time, value: [...value] as Vec3, ease: 'linear' })) });
  }
  return { ...animation, tracks };
}

export function addWorkflowVideoMotion(nodeId: string): string {
  const editor = studio.get(), project = editor.project, node = project.workflow?.nodes.find(node => node.id === nodeId);
  if (editor.phoneControl || editor.preview || editor.exporting || editor.playing) throw new Error('Finish playback or capture before adding motion.');
  const output = node && currentWorkflowRevision(node)?.outputs.find(output => output.type === 'motion');
  if (node?.type !== 'video-to-motion' || node.status !== 'completed' || output?.type !== 'motion') throw new Error('Extract this video motion first.');
  if (!project.objects.some(object => object.id === node.config.objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Choose an available humanoid.');
  const start = Math.max(editor.time, ...project.clips?.filter(clip => clip.objectId === node.config.objectId).map(clip => clip.start + clip.duration) ?? []);
  const clipId = studio.recordPhoneTake(inPlaceVideoMotion(output.animation, project, node.config.objectId, start), start, project, node.config.objectId);
  studio.notifySceneApplied(project);
  return clipId;
}

/** Optional Character connections select and override performers; Scene alone keeps all actors. */
function referenceCharacters(source: Project, graph: WorkflowGraph, nodeId: string, inputs: Record<string, WorkflowOutput[]>): Project {
  if (!inputs.characters?.length) return source;
  let result = { ...source };
  const characterIds = new Set((inputs.characters ?? []).flatMap(output => output.type === 'character' ? [output.objectId] : []));
  result.objects = result.objects.filter(object => object.kind !== 'humanoid' || characterIds.has(object.id));
  const visibleIds = new Set([...result.objects.map(object => object.id), CAMERA_ID, ...result.cameras?.map(camera => camera.id) ?? []]);
  result.tracks = result.tracks.filter(track => visibleIds.has(track.objectId));
  result.clips = result.clips?.filter(clip => visibleIds.has(clip.objectId));
  result.velocities = result.velocities?.filter(track => visibleIds.has(track.objectId));
  for (const edge of graph.connections.filter(edge => edge.toNodeId === nodeId && edge.toPortId === 'characters')) {
    const character = graph.nodes.find(value => value.id === edge.fromNodeId);
    if (character?.type !== 'character' || !result.objects.some(object => object.id === character.config.objectId && !object.hidden)) continue;
    let motion = motionForCharacter(graph, character.id);
    if (motion) {
      const motionSource = graph.connections.find(edge => edge.toNodeId === character.id && edge.toPortId === 'motion')?.fromNodeId;
      if (graph.nodes.find(node => node.id === motionSource)?.type === 'video-to-motion') motion = inPlaceVideoMotion(motion, result, character.config.objectId, 0);
      result = replaceCharacterMotion(result, motion, character.config.objectId, 0);
    }
    if (character.config.position) {
      const origin = sample(result, 'model', 'position', 0, character.config.objectId);
      result = translateObject(result, character.config.objectId, character.config.position.map((value, axis) => value - origin[axis]) as Vec3);
    }
    if (character.config.rotation) {
      const origin = sample(result, 'model', 'rotation', 0, character.config.objectId), delta = character.config.rotation.map((value, axis) => value - origin[axis]);
      const offset = (value: Vec3) => value.map((value, axis) => value + delta[axis]) as Vec3;
      const tracks = (tracks: Project['tracks']) => tracks.map(track => track.objectId === character.config.objectId && track.target === 'model' && track.channel === 'rotation'
        ? { ...track, keys: track.keys.map(key => ({ ...key, value: offset(key.value), ...(key.rotationPath ? { rotationPath: key.rotationPath.map(offset) } : {}) })) } : track);
      result.objects = result.objects.map(object => object.id === character.config.objectId ? { ...object, rotation: offset(object.rotation) } : object);
      result.tracks = tracks(result.tracks);
      result.clips = result.clips?.map(clip => ({ ...clip, tracks: tracks(clip.tracks) }));
    }
  }
  return result;
}

/** A padded sequence holds its exact final camera and pose, without retiming the edit. */
function referenceHold(source: Project, time: number, duration: number): Project {
  const tracks = new Map<string, Project['tracks'][number]>();
  for (const track of [...source.tracks, ...source.clips?.flatMap(clip => clip.tracks) ?? []]) {
    const value = isSceneCamera(source, track.objectId) && track.target === 'model' && track.channel !== 'scale'
      ? cameraPoseAt(source, time, track.objectId)![track.channel]
      : sample(source, track.target, track.channel, time, track.objectId);
    tracks.set(`${track.objectId}:${track.target}:${track.channel}`, { objectId: track.objectId, target: track.target, channel: track.channel,
      keys: [{ id: uid(), time: 0, value: track.target === 'model' && track.channel === 'position' ? relativePosition(source, track.objectId, value) : value, ease: 'linear' }] });
  }
  return { ...compositionSnapshot(source), duration: Math.max(2, duration), tracks: [...tracks.values()], clips: undefined, velocities: undefined,
    camera: cameraPoseAt(source, time) ?? makeCamera(),
    cameras: source.cameras?.map(camera => ({ id: camera.id, name: camera.name, ...cameraPoseAt(source, time, camera.id)! })) };
}

/** Cut the visible edit only; original source windows, easing and velocity stay intact. */
function referenceSequence(source: Project, duration: number): Project {
  const shots: ShotClip[] = [];
  let elapsed = 0;
  for (const shot of source.shots!) {
    const length = Math.min(shot.duration, duration - elapsed);
    if (length < 1 / 30 - 1e-8) break;
    shots.push({ ...shot, duration: length, sourceEnd: shot.sourceStart + length });
    elapsed += length;
  }
  if (elapsed < duration - 1e-8) {
    const final = shots.at(-1)!, length = duration - elapsed;
    shots.push({ id: uid(), name: 'Final pose', duration: length, sourceStart: 0, sourceEnd: length,
      composition: compositionSnapshot(referenceHold(final.composition, final.sourceEnd, length)), cameraId: CAMERA_ID });
  }
  return validateProject({ ...source, shots, duration });
}

export function referenceProject(project: Project, graph: WorkflowGraph, node: Extract<WorkflowNode, { type: 'reference-render' }>): Project {
  const inputs = workflowInputs(graph, node.id), camera = inputs.camera?.find(output => output.type === 'camera-trajectory');
  const source = sceneFromInput(inputs, project);
  let result: Project = structuredClone(source);
  if (camera?.type === 'camera-trajectory') {
    result = previewCameraTake({ ...source, cameraTakes: project.cameraTakes }, camera.takeId);
    const cameraNodeId = graph.connections.find(edge => edge.toNodeId === node.id && edge.toPortId === 'camera')?.fromNodeId;
    const cameraNode = graph.nodes.find(node => node.id === cameraNodeId), take = project.cameraTakes!.find(take => take.id === camera.takeId)!;
    if (cameraNode?.type === 'camera-take') {
      const scale = cameraNode.config.movementScale;
      if (scale !== undefined && scale !== take.movementScale) {
        const ratio = scale / take.movementScale, origin = take.startingTransform.position;
        result.clips = result.clips?.map(clip => clip.objectId === CAMERA_ID ? { ...clip, tracks: clip.tracks.map(track => track.channel === 'position' ? { ...track, keys: track.keys.map(key => ({ ...key, value: key.value.map((value, axis) => origin[axis] + (value - origin[axis]) * ratio) as [number, number, number] })) } : track) } : clip);
      }
      if (cameraNode.config.fieldOfView !== undefined && result.camera) {
        const focalLength = 35 / (16 / 9) / (2 * Math.tan(cameraNode.config.fieldOfView * Math.PI / 360));
        result.camera.lens = { ...take.lens ?? { focalLength: 35, focusDistance: 3, aperture: 8, exposure: 0 }, focalLength };
        result.clips = result.clips?.map(clip => clip.objectId === CAMERA_ID ? { ...clip, lens: result.camera!.lens } : clip);
      }
    }
  }
  result.camera ??= makeCamera();
  if (result.shots?.length) {
    if (inputs.characters?.length) result.shots = result.shots.map(shot => ({ ...shot, composition: compositionSnapshot(referenceCharacters(shot.composition, graph, node.id, inputs)) }));
    return referenceSequence(result, node.config.duration);
  }
  result = referenceCharacters(result, graph, node.id, inputs);
  // Preserve easing toward future keys and the original velocity integral when
  // shortening a shot. Its visible clip keeps the complete source animation.
  for (const objectId of new Set(result.tracks.map(track => track.objectId))) {
    const velocity = result.velocities?.find(track => track.objectId === objectId), tracks = result.tracks.filter(track => track.objectId === objectId);
    const firstClip = Math.min(result.duration, ...(result.clips ?? []).filter(clip => clip.objectId === objectId).map(clip => clip.start)), length = Math.min(node.config.duration, firstClip);
    if (length < 1 / 30 || !(velocity?.keys.length || tracks.some(track => track.keys.some(key => key.time > node.config.duration)))) continue;
    const sourceDuration = result.duration, velocityDuration = velocity?.duration ?? sourceDuration;
    result.clips = [...result.clips ?? [], { id: uid(), name: 'Saved scene movement', objectId, source: 'edited', start: 0, duration: length,
      sourceDuration, sourceStart: 0, sourceEnd: length, tracks,
      ...(velocity?.keys.length ? { velocityKeys: velocity.keys, velocityWindow: { start: 0, end: velocityDuration, from: 0, to: velocityDuration } } : {}) }];
    result.tracks = result.tracks.filter(track => track.objectId !== objectId);
  }
  result.velocities = undefined;
  // The render duration explicitly defines the shot; samples hold their final pose.
  result.duration = Math.max(2, node.config.duration);
  result.clips = result.clips?.filter(clip => clip.start < result.duration).map(clip => ({ ...clip, duration: Math.min(clip.duration, result.duration - clip.start), sourceEnd: clipTimelineTime(clip, result.duration) }));
  result.tracks = result.tracks.map(track => ({ ...track, keys: track.keys.filter(key => key.time <= result.duration) }));
  return validateProject(result);
}

/** Runs only the target's ancestors. Paid steps execute only after an explicit UI action. */
export async function runWorkflowNode(targetId: string, options: { force?: boolean; services?: Partial<WorkflowServices> } = {}) {
  const initial = studio.get().project, projectId = initial.id;
  if (running.has(projectId)) throw new Error('Wait for this workflow run to finish.');
  if (studio.get().phoneControl || studio.get().preview || studio.get().exporting) throw new Error('Finish phone control or preview before running a workflow.');
  running.add(projectId);
  const services = { ...defaults, ...options.services };
  const current = () => { const project = studio.get().project; if (project.id !== projectId) throw new Error('The project changed. Reopen the original project to resume its saved job.'); return project; };
  const change = (mutate: (graph: WorkflowGraph) => WorkflowGraph) => studio.editWorkflowProject(project => ({ ...project, workflow: mutate(project.workflow!) }), { history: false });
  try {
    studio.editWorkflowProject(synchronizeWorkflow, { history: false });
    const order = workflowExecutionOrder(current().workflow!, [targetId]);
    for (const id of order) {
      const project = current(), graph = project.workflow!, node = graph.nodes.find(node => node.id === id)!;
      if (node.status === 'completed' && !(id === targetId && options.force)) continue;
      const inputs = workflowInputs(graph, id), configRevision = node.configRevision;
      let output: WorkflowOutput[], snapshot: WorkflowSceneSnapshot | undefined;
      const pendingExecution = node.execution, pendingJobId = pendingExecution?.jobId ?? node.jobId;
      const inputRevisionIds = graph.connections.filter(edge => edge.toNodeId === id).map(edge => graph.nodes.find(node => node.id === edge.fromNodeId)!.activeRevisionId!);
      const execution = (kind: 'motion' | 'generation', jobId: string, snapshot?: WorkflowSceneSnapshot) => pendingExecution ?? { kind, jobId, configRevision, inputRevisionIds, projectSnapshot: snapshot, startedAt: new Date().toISOString() };
      const terminalFailure = (message: string): never => { change(graph => ({ ...graph, nodes: graph.nodes.map(node => node.id === id ? { ...node, execution: undefined, jobId: undefined } : node) })); throw new Error(message); };
      try {
        if (node.status === 'running') change(value => ({ ...value, nodes: value.nodes.map(value => value.id === id ? { ...value, status: 'pending' } : value) }));
        if (node.type === 'take') {
          const take = project.cameraTakes?.find(take => take.id === node.config.takeId);
          if (!take) throw new Error('This recorded take is no longer available.');
          const source = compositionTakeSource(project, take); snapshot = workflowSceneSnapshot(source.project);
          change(value => beginWorkflowNode(value, id)); studio.patch({ exporting: true, playing: false });
          try {
            const rendered = await services.render({ project: source.project, duration: take.duration, startTime: source.start, endTime: source.start + take.duration, fps: 30, aspectRatio: node.config.aspectRatio });
            const video = await services.upload(rendered.blob, 'guide', take.duration, { fps: 30, aspectRatio: node.config.aspectRatio });
            output = [{ portId: 'video', type: 'reference-video', assetId: video.id, format: 'mp4', duration: take.duration }];
          } finally { studio.patch({ exporting: false }); }
        } else if (node.type === 'generated') {
          change(value => beginWorkflowNode(value, id));
          const previous = (inputs.previous ?? []).flatMap(output => output.type === 'video-sequence' ? output.clips : []);
          const clips = [...previous, { assetId: node.config.assetId, duration: node.config.duration }];
          if (clips.length > 16 || clips.reduce((sum, clip) => sum + clip.duration, 0) > MAX_COMPOSITION_DURATION) throw new Error('A sequence supports up to 16 clips and 60 seconds.');
          output = [{ portId: 'video', type: 'generated-video', assetId: node.config.assetId, duration: node.config.duration, format: 'mp4' }, { portId: 'sequence', type: 'video-sequence', clips }];
        } else if (node.type === 'object') {
          if (!node.config.modelAssetId) throw new Error('Generate this object before using its output.');
          change(value => beginWorkflowNode(value, id)); output = [{ portId: 'object', type: 'object', modelAssetId: node.config.modelAssetId }];
        } else if (node.type === 'reference') {
          const inherited = (inputs.references ?? []).flatMap(output => output.type === 'reference-context' ? output.references : []);
          const references = mergeWorkflowReferences([...inherited, ...(node.config.assetIds.length || node.config.description.trim() ? [{ sourceNodeId: node.id, label: node.label, ...node.config }] : [])]);
          if (!references.length) throw new Error('Add a reference image, describe the reference, or connect an earlier Reference node.');
          change(value => beginWorkflowNode(value, id));
          output = [{ portId: 'references', type: 'reference-context', references }];
        } else if (node.type === 'scene' || node.type === 'splat-reference') {
          if (node.type === 'splat-reference' && !(node.config.projectSnapshot ?? project).environment) throw new Error('Generate a splat in Splat Reference before using its scene output.');
          snapshot = node.config.projectSnapshot ?? workflowSceneSnapshot(project);
          change(value => beginWorkflowNode(value, id));
          output = [{ portId: 'scene', type: 'scene', sceneId: projectId, projectSnapshot: snapshot }];
        } else if (node.type === 'camera-take') {
          if (!project.cameraTakes?.some(take => take.id === node.config.takeId)) throw new Error('Replace the missing camera take in this node.');
          change(value => beginWorkflowNode(value, id));
          output = [{ portId: 'trajectory', type: 'camera-trajectory', takeId: node.config.takeId }];
        } else if (node.type === 'character') {
          if (!project.objects.some(object => object.id === node.config.objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Select an available humanoid for this Character node.');
          change(value => beginWorkflowNode(value, id));
          output = [{ portId: 'character', type: 'character', objectId: node.config.objectId }];
        } else if (node.type === 'video-to-motion') {
          if (!node.config.videoAssetId) throw new Error('Upload a reference video before extracting motion.');
          change(value => beginWorkflowNode(value, id));
          const animation = await services.videoMotion(project, id, node.config.videoAssetId, node.config.objectId);
          output = [{ portId: 'motion', type: 'motion', animation }];
        } else if (node.type === 'text-to-motion') {
          const jobId = pendingJobId ?? uid();
          snapshot = pendingExecution?.projectSnapshot ?? workflowSceneSnapshot(project);
          const source = { ...snapshot, workflow: graph }, objectId = requireWorkflowMotionCharacter(source, id);
          change(value => beginWorkflowNode(value, id, node.config.model === 'prepared-clips' ? undefined : execution('motion', jobId, snapshot)));
          await services.save(current());
          let animation;
          if (node.config.model === 'prepared-clips') animation = preparedMotion((node.config.fallbackClipId ?? 'idle') as PreparedMotion, node.config.duration);
          else {
            if (!node.config.prompt.trim()) throw new Error('Describe the motion before generating.');
            let job: MotionJob;
            try { job = await services.motionJob(jobId); } catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; job = await services.motion(snapshot, node.config.prompt, node.config.duration, jobId, undefined, objectId); }
            while (job.status === 'running') { await services.wait(); current(); job = await services.motionJob(job.id); }
            if (job.status === 'failed' || !job.animation) terminalFailure(job.error ?? 'Motion generation returned no animation.');
            animation = job.animation!;
          }
          output = [{ portId: 'motion', type: 'motion', animation }];
        } else if (node.type === 'reference-render') {
          const renderProject = referenceProject(project, graph, node); snapshot = workflowSceneSnapshot(renderProject);
          change(value => beginWorkflowNode(value, id)); studio.patch({ exporting: true, playing: false });
          try {
            const rendered = await services.render({ project: renderProject, duration: node.config.duration, fps: node.config.fps, aspectRatio: node.config.aspectRatio, resolution: node.config.resolution });
            const video = await services.upload(rendered.blob, 'guide', node.config.duration, node.config);
            const dimensions = guideDimensions(node.config.resolution, node.config.aspectRatio);
            output = [{ portId: 'video', type: 'reference-video', assetId: video.id, format: 'mp4', duration: node.config.duration }, { portId: 'metadata', type: 'render-metadata', metadata: { fps: node.config.fps, aspectRatio: node.config.aspectRatio, width: video.width ?? dimensions.width, height: video.height ?? dimensions.height } }];
            const cameraOutput = inputs.camera?.[0];
            try { const frame = await services.frame(video.id); current(); if (cameraOutput?.type === 'camera-trajectory') studio.editWorkflowProject(project => ({ ...project, cameraTakes: project.cameraTakes?.map(take => take.id === cameraOutput.takeId ? { ...take, thumbnailAssetId: frame.id, referenceAssetIds: [...new Set([...take.referenceAssetIds ?? [], video.id])] } : take) }), { history: false }); } catch { /* The saved video remains usable when thumbnail extraction is unavailable. */ }
          } finally { studio.patch({ exporting: false }); }
        } else if (node.type === 'ai-generation') {
          const reference = inputs.reference?.find(output => output.type === 'reference-video');
          if (reference?.type !== 'reference-video') throw new Error('This MVP model needs a rendered reference video.');
          const appearance = workflowGenerationReferences(node, (inputs.appearance ?? []).flatMap(output => output.type === 'reference-context' ? output.references : []));
          if (!appearance.prompt) throw new Error('Enter a video prompt or connect a described reference before generating.');
          if (reference.duration !== node.config.duration) throw new Error('Video duration must match the connected reference. Render a whole 4–10 second shot.');
          const edge = graph.connections.find(edge => edge.toNodeId === id && edge.toPortId === 'reference')!, parent = graph.nodes.find(node => node.id === edge.fromNodeId)!;
          const revision = currentWorkflowRevision(parent);
          if (!revision?.projectSnapshot) throw new Error('Render this reference again to save its source scene.');
          snapshot = pendingExecution?.projectSnapshot ?? revision.projectSnapshot;
          const aspectRatio = parent.type === 'reference-render' ? parent.config.aspectRatio : '16:9';
          const source: Project = { ...snapshot, generation: { guideAssetId: reference.assetId, sourceSignature: sceneSignature(snapshot), referenceAssetIds: appearance.assetIds, excludedReferenceAssetIds: snapshot.objects.flatMap(object => object.referenceAssetIds).filter(id => !appearance.assetIds.includes(id)), videoModel: node.config.model as VideoModelId, videoResolution: node.config.resolution, aspectRatio } };
          const jobId = pendingJobId ?? uid();
          change(value => beginWorkflowNode(value, id, execution('generation', jobId, snapshot))); await services.save(current());
          let job: Job;
          try { job = await services.job(jobId); } catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; job = await services.generate(source, appearance.prompt, jobId); }
          while (!['completed', 'failed'].includes(job.status)) { await services.wait(); current(); job = await services.job(job.id); }
          if (job.status === 'failed' || !job.outputAssetId) terminalFailure(job.error ?? 'Video generation returned no output.');
          output = [{ portId: 'video', type: 'generated-video', assetId: job.outputAssetId!, format: 'mp4', duration: job.duration }, { portId: 'metadata', type: 'generation-metadata', metadata: { jobId: job.id, provider: node.config.provider, model: node.config.model, prompt: appearance.prompt, referenceAssetId: reference.assetId, costUsd: job.costEstimate?.totalUsd ?? null } }];
        } else if (node.type === 'video-output') {
          const clips = (inputs.clips ?? []).flatMap(output => output.type === 'video-sequence' ? output.clips : output.type === 'reference-video' || output.type === 'generated-video' ? [{ assetId: output.assetId, duration: output.duration }] : []);
          if (!clips.length || clips.length > 16) throw new Error('Connect between one and 16 rendered or generated videos.');
          if (clips.reduce((sum, clip) => sum + clip.duration, 0) > MAX_COMPOSITION_DURATION + 1e-6) throw new Error('The joined output must be 60 seconds or less.');
          change(value => beginWorkflowNode(value, id));
          const video = await services.assemble({ assetIds: clips.map(clip => clip.assetId), fps: node.config.fps, aspectRatio: node.config.aspectRatio, quality: node.config.quality, format: node.config.format });
          if (!video.duration) throw new Error('The joined video has no duration. Retry the Output node.');
          output = [{ portId: 'video', type: 'generated-video', assetId: video.id, format: node.config.format ?? 'mp4', duration: video.duration }];
        } else {
          change(value => beginWorkflowNode(value, id));
          const reference = inputs.reference?.find(output => output.type === 'reference-video');
          const outputAssetIds = (inputs.generated ?? []).flatMap(output => output.type === 'generated-video' ? [output.assetId] : []);
          output = [{ portId: 'comparison', type: 'comparison', referenceAssetId: reference?.type === 'reference-video' ? reference.assetId : undefined, outputAssetIds, selectedAssetId: node.config.selectedAssetId && outputAssetIds.includes(node.config.selectedAssetId) ? node.config.selectedAssetId : undefined }];
        }
        current(); change(graph => completeWorkflowNode(graph, id, output, { expectedConfigRevision: configRevision, expectedInputRevisionIds: pendingExecution?.inputRevisionIds ?? inputRevisionIds, projectSnapshot: snapshot }));
        await services.save(current());
      } catch (error) {
        if (studio.get().project.id === projectId && current().workflow!.nodes.find(node => node.id === id)?.status !== 'completed') { change(graph => failWorkflowNode(graph, id, error instanceof Error ? error : new Error(String(error)))); await services.save(current()).catch(() => undefined); }
        throw error;
      }
    }
  } finally { running.delete(projectId); }
}
