import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { selectorSnapshot, shallowEqual } from './selectorSnapshot';
import { buildReferenceScene, defaultReferenceAnchor, referenceSceneCamera, type ReferenceScenePlan } from './referenceScene';
import { sceneKnowledgeSchema, seedSceneKnowledge, sceneKnowledgeSignature, type SceneKnowledge } from './sceneKnowledge';
import { environmentSourceIds } from './environment';
import { type AnimationAsset, type Channel, type Project, type Vec3, type ShotCamera, CAMERA_ID, MAX_SCENE_CAMERAS, clipAt, clipSceneTime, clipSourceTime, getSceneCamera, hasTarget, isSceneCamera, sceneCameras, primaryTarget, makeCamera, HUMANOID_ID, makeObject, validateProject, type SceneObject, type Generation, makeProject, moveKey, parseProject, sample, snapTime, clipTimelineTime, clipTimelineSceneTime, motionTime, motionSceneTime, uid } from './project';
import { applyProposal, sceneSignature, type Proposal } from './proposals';
import { prepareDirectorActions, type DirectorExecution, type DirectorAction } from './director';
import { simplifyRotationPath } from './rotationPath';
import { editTransformKey } from './keyEditing';
import { clipPreview, clipProject, insertClip, replaceClipTracks, saveUnblockedKeyframes, splitClip, transformClip } from './clips';
import { MAX_SPEED, velocityAt, velocityTime, type VelocityKey } from './velocity';
import { type Axis, type HandleSide, type Influences } from './valueGraph';
import { objectPosition, translateObject } from './project';
import { cameraLensSchema, type CameraLens } from './cameraOptics';
import type { AnimationClip } from './project';
import { restoreRenderDistance, validRenderDistance, RENDER_DISTANCE_STORAGE } from './renderDistance';
import { MAX_COMPOSITION_DURATION } from './composition';
import { createCameraTake, previewCameraTake, retainBakedRotationArcs, type CreateCameraTakeOptions } from './cameraTakes';
import { cameraTake } from './phoneMotion';
import { deleteWorkflowNode, workflowDownstream, workflowExecutionOrder, type WorkflowGraph } from './workflow';
import { cameraLockSchema, orbitCameraPosition, resolveCameraLock, type CameraLock } from './cameraLock';
import { cameraFollowOffset, cameraLockTarget, cameraPoseAt } from './cameraPose';
import { replaceShotComposition, shotAt } from './shots';
import { bindProjectDocument, projectDocument } from './projectDocument';

const STORAGE = 'take-one-scene-v1';
const MOTION_APPLY_SCOPE_STORAGE = 'immersift-motion-apply-scope';
export type MotionApplyScope = 'scene' | 'shot';
function restoreMotionApplyScope(): MotionApplyScope { try { return localStorage.getItem(MOTION_APPLY_SCOPE_STORAGE) === 'shot' ? 'shot' : 'scene'; } catch { return 'scene'; } }
function restore(): Project | undefined { try { const raw = localStorage.getItem(STORAGE); return raw ? parseProject(raw) : undefined; } catch { return undefined; } }
export interface EditorState {
  editingShotId: string | null; editingShotName?: string;
  workflowPlaybackDuration?: number;
  project: Project; preview: Project | null; exporting: boolean; objectId: string; time: number; playing: boolean; loop: boolean; selected: string; channel: Channel;
  selectedKey: string | null; mode: 'translate' | 'rotate' | 'scale'; space: 'world' | 'local';
  showRig: boolean; showGrid: boolean; renderDistance: number; selectionActive: boolean; camera: 'orbit' | 'shot'; frameRequest: number;
  status: string; undoCount: number; redoCount: number;
  sceneApplication: { id: string; expiresAt: number } | null;
  motionApplyScope: MotionApplyScope;
  selectedClip: string | null; editingClip: string | null;
  phoneControl: boolean;
  directorPlacement: Vec3 | null; directorPreviewPlacement: Vec3 | null; directorPicking: boolean;
  timelineMode: 'keys' | 'velocity' | 'value'; selectedVelocityKey: string | null;
  positionMode: 'global' | 'keyframe';
  cameraTargetEditing: boolean;
}
const draft = restore();
let hasDraft = !!draft;
const restoredProject = draft ?? makeProject();
let state: EditorState = {
  editingShotId: null,
  project: restoredProject, preview: null, exporting: false, objectId: primaryTarget(restoredProject), time: 0, playing: false, loop: true, selected: 'model', channel: 'position', selectedKey: null,
  mode: 'translate', space: 'world', showRig: false, showGrid: true, renderDistance: restoreRenderDistance(), selectionActive: false, camera: 'orbit', frameRequest: 0,
  status: 'Ready. Start with a pose.', undoCount: 0, redoCount: 0, sceneApplication: null, motionApplyScope: restoreMotionApplyScope(),
  selectedClip: null, editingClip: null, phoneControl: false,
  directorPlacement: null, directorPreviewPlacement: null, directorPicking: false,
  timelineMode: 'keys', selectedVelocityKey: null,
  positionMode: 'global', cameraTargetEditing: false,
};
const listeners = new Set<() => void>();
const past: Project[] = [], future: Project[] = [];
let directorStage: { id: string; signature: string; project: Project } | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let transaction: Project | null = null;
let shotSession: { project: Project; document: Project; shotId: string; returnTime: number; past: Project[]; future: Project[] } | undefined;
let arrangingShots = false;
type ApplicationHistory = { before: Project; projectId: string; shotId: string | null };
let latestApplicationCommit: ApplicationHistory | undefined;
let applicationUndo: ApplicationHistory | undefined;
function invalidateApplicationNotice() {
  latestApplicationCommit = undefined; applicationUndo = undefined;
}
function blocksMainMotionEdit(project: Project) {
  return !shotSession && !arrangingShots && !!state.project.shots?.length && !!project.shots?.length && project.id === state.project.id
    && (['objects', 'tracks', 'clips', 'velocities', 'camera', 'cameras'] as const).some(key => JSON.stringify(project[key]) !== JSON.stringify(state.project[key]));
}
function emit(patch: Partial<EditorState>) {
  if (patch.project && blocksMainMotionEdit(patch.project)) patch = { ...patch, project: state.project, status: 'Open a shot precomp to edit its camera or motion.' };
  if ((patch.project && patch.project.id !== state.project.id) || (patch.editingShotId !== undefined && patch.editingShotId !== state.editingShotId)
    || (state.sceneApplication && patch.project && sceneSignature(patch.project) !== sceneSignature(state.project))) {
    invalidateApplicationNotice(); patch = { ...patch, sceneApplication: null };
  }
  if (patch.sceneApplication === null) applicationUndo = undefined;
  if (patch.project && shotSession && patch.project.id === shotSession.project.id) {
    const draft = patch.project, session = shotSession;
    bindProjectDocument(draft, () => replaceShotComposition({ ...session.document, workflow: draft.workflow, generation: draft.generation,
      cameraTakes: draft.cameraTakes, selectedCameraTakeId: draft.selectedCameraTakeId, sceneTheme: draft.sceneTheme, sceneKnowledge: draft.sceneKnowledge,
      environment: draft.environment, skybox: draft.skybox, name: draft.name }, session.shotId, draft));
  }
  const previousObjectId = state.objectId;
  state = { ...state, ...patch };
  if (!state.preview) state.directorPreviewPlacement = null;
  const visibleProject = state.preview ?? state.project;
  if (!hasTarget(visibleProject, state.objectId)) {
    state = { ...state, objectId: primaryTarget(state.project), selected: 'model', channel: 'position', mode: 'translate', selectionActive: false };
  }
  if (state.camera === 'shot' && !isSceneCamera(visibleProject, state.objectId) && !visibleProject.camera) state = { ...state, camera: 'orbit' };
  if (state.cameraTargetEditing && (previousObjectId !== state.objectId || !state.selectionActive || !getSceneCamera(visibleProject, state.objectId)?.cameraLock
    || state.playing || state.preview || state.exporting || state.phoneControl || state.mode !== 'translate')) state = { ...state, cameraTargetEditing: false };
  for (const key of ['selectedClip', 'editingClip'] as const) if (state[key] && !state.project.clips?.some(clip => clip.id === state[key] && clip.objectId === state.objectId)) state = { ...state, [key]: null };
  listeners.forEach(fn => fn());
}
function flushPersistence() {
  clearTimeout(saveTimer);
  if (!hasDraft) return true;
  try { localStorage.setItem(STORAGE, JSON.stringify(projectDocument(state.project))); return true; }
  catch { emit({ status: 'Browser storage is unavailable. Use Save scene to keep your work.' }); return false; }
}
function persist() { hasDraft = true; clearTimeout(saveTimer); saveTimer = setTimeout(flushPersistence, 350); }
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPersistence);
  import.meta.hot?.dispose(() => { window.removeEventListener('pagehide', flushPersistence); clearTimeout(saveTimer); });
}
function commit(project: Project, message?: string, selection?: Partial<Pick<EditorState, 'selectedKey' | 'selectedVelocityKey' | 'time'>>) {
  if (blocksMainMotionEdit(project)) { emit({ status: 'Open a shot precomp to edit its camera or motion.' }); return; }
  const before = state.project;
  invalidateApplicationNotice();
  if (!transaction) { past.push(state.project); if (past.length > 60) past.shift(); future.length = 0; }
  emit({ project, preview: null, playing: false, selectedKey: null, selectedVelocityKey: null, sceneApplication: null, undoCount: past.length, redoCount: future.length, ...(message ? { status: message } : {}), ...selection });
  if (!transaction) latestApplicationCommit = { before, projectId: state.project.id, shotId: state.editingShotId };
  persist();
}
function restoreHistory(snapshot: Project): Project {
  if (snapshot.id !== state.project.id) return snapshot;
  // Output is an external resource, not an editable scene action. Keep its request
  // reachable while undoing motion; its signature will mark the guide as stale.
  const { generation: _historicalGeneration, ...scene } = snapshot;
  const restored = state.project.generation ? { ...scene, generation: state.project.generation } : scene;
  if (restored.workflow && state.project.workflow?.id === restored.workflow.id) {
    const latest = state.project.workflow, historical = restored.workflow;
    const incoming = (graph: WorkflowGraph, id: string) => graph.connections.filter(edge => edge.toNodeId === id)
      .map(edge => `${edge.fromNodeId}/${edge.fromPortId}/${edge.toPortId}`).sort();
    const invalid = new Set<string>();
    let graph: WorkflowGraph = { ...historical, nodes: historical.nodes.map(node => {
      const current = latest.nodes.find(value => value.id === node.id);
      if (!current) return node;
      const revisions = [...node.revisions, ...current.revisions.filter(revision => !node.revisions.some(value => value.id === revision.id))];
      const sameSettings = JSON.stringify(node.config) === JSON.stringify(current.config)
        && JSON.stringify(incoming(historical, node.id)) === JSON.stringify(incoming(latest, node.id));
      const maximumRevision = Math.max(node.configRevision, current.configRevision, ...revisions.map(revision => revision.configRevision));
      if (!sameSettings) invalid.add(node.id);
      return { ...node, revisions, configRevision: maximumRevision + (sameSettings ? 0 : 1),
        ...(sameSettings ? { status: current.status, activeRevisionId: current.activeRevisionId, error: current.error,
          execution: current.execution, jobId: current.jobId } : { execution: undefined, jobId: undefined }) };
    }) };
    const invalidate = (id: string) => { invalid.add(id); workflowDownstream(graph, id).forEach(id => invalid.add(id)); };
    [...invalid].forEach(invalidate);
    for (const id of workflowExecutionOrder(graph)) {
      const node = graph.nodes.find(value => value.id === id)!;
      const edges = graph.connections.filter(edge => edge.toNodeId === id);
      const parents = edges.map(edge => graph.nodes.find(value => value.id === edge.fromNodeId)!);
      const inputs: Record<string, string[]> = {};
      for (const edge of edges) (inputs[edge.toPortId] ??= []).push(graph.nodes.find(value => value.id === edge.fromNodeId)!.activeRevisionId!);
      const sameInputs = (saved: Record<string, string[]>) => {
        const keys = Object.keys(inputs).sort();
        return JSON.stringify(keys) === JSON.stringify(Object.keys(saved).sort())
          && keys.every(key => JSON.stringify([...inputs[key]].sort()) === JSON.stringify([...saved[key]].sort()));
      };
      const revision = node.revisions.find(value => value.id === node.activeRevisionId);
      if (node.status === 'completed' && (!revision || revision.configRevision !== node.configRevision
        || JSON.stringify(revision.config) !== JSON.stringify(node.config) || !sameInputs(revision.inputRevisionIds) || parents.some(parent => parent.status !== 'completed'))) invalidate(id);
      if (node.execution && (node.execution.configRevision !== node.configRevision || parents.some(parent => parent.status !== 'completed')
        || JSON.stringify([...node.execution.inputRevisionIds].sort()) !== JSON.stringify(Object.values(inputs).flat().sort()))) invalidate(id);
      if (invalid.has(id)) graph = { ...graph, nodes: graph.nodes.map(value => value.id === id ? { ...value,
        status: value.revisions.length ? 'stale' : 'pending', execution: undefined, jobId: undefined, error: undefined } : value) };
    }
    restored.workflow = graph;
  }
  // Knowledge edits have their own saved draft and do not belong to scene undo.
  if (state.project.sceneKnowledge) {
    const knowledge = state.project.sceneKnowledge, run = knowledge.run;
    restored.sceneKnowledge = { ...knowledge, ...(run ? {
      run: { ...run, applied: !!run.job?.environment && restored.environment?.assetId === run.job.environment.assetId && restored.environment?.provenance.worldId === run.job.environment.provenance.worldId },
    } : {}) };
  }
  // An isolated history entry also owns the sibling shots visible when it was
  // created. Restore that background before binding the next editable draft.
  if (shotSession) shotSession = { ...shotSession, document: projectDocument(snapshot) };
  return restored;
}
function keyScope() {
  const clip = state.project.clips?.find(value => value.id === state.editingClip) ?? clipAt(state.project, state.time, state.objectId);
  if (!clip || clip.objectId !== state.objectId || state.time > clip.start + clip.duration + 1e-8) return undefined;
  return clip;
}
function poseTime(clip: ReturnType<typeof keyScope>, objectId = state.objectId, target = state.selected, channel = state.channel) {
  const selected = (clip?.tracks ?? state.project.tracks).find(track => track.objectId === objectId && track.target === target && track.channel === channel)?.keys.find(key => key.id === state.selectedKey);
  const selectedSceneTime = selected ? clip ? clipSceneTime(clip, selected.time) : motionSceneTime(state.project, selected.time, objectId) : -1;
  if (selected && Math.abs(snapTime(selectedSceneTime, state.project.duration) - state.time) < 1e-8) return { time: selected.time, selected };
  return { time: clip ? clipSourceTime(clip, state.time) : motionTime(state.project, state.time, objectId), selected: undefined };
}
function editKeys(operation: (project: Project, time: number, baseline?: Project) => Project, message?: string) {
  const clip = keyScope();
  if (!clip && state.project.clips?.some(value => value.objectId === state.objectId)) { emit({ status: 'Open an animation block to edit its keys.' }); return; }
  const { time, selected } = poseTime(clip);
  const baselineClip = transaction?.clips?.find(value => value.id === clip?.id);
  const project = operation(clip ? clipProject(state.project, clip) : { ...state.project, velocities: undefined }, time,
    transaction ? baselineClip ? clipProject(transaction, baselineClip) : { ...transaction, velocities: undefined } : undefined);
  commit(clip ? replaceClipTracks(state.project, clip.id, project.tracks) : { ...project, velocities: state.project.velocities }, message,
    selected && project.tracks.some(track => track.keys.some(key => key.id === selected.id)) ? { selectedKey: selected.id } : undefined);
}
function velocityScope() {
  const clip = state.project.clips?.find(value => value.id === state.editingClip);
  return { clip, keys: clip ? clip.velocityKeys ?? [] : state.project.velocities?.find(track => track.objectId === state.objectId)?.keys ?? [],
    time: clip ? clipTimelineTime(clip, state.time) : state.time };
}
function editVelocity(keys: VelocityKey[], selected: string | null, sceneTime = state.time) {
  if (state.exporting || !hasTarget(state.project, state.objectId)) return;
  const { clip } = velocityScope();
  const current = state.project.velocities?.find(track => track.objectId === state.objectId);
  // Once a split is edited, pin its original boundary poses while reshaping the
  // speed inside that window. Unedited splits retain their parent's exact map.
  const start = clip ? Math.max(clip.sourceStart, clip.velocityWindow?.start ?? 0) : 0;
  const end = clip ? Math.min(clip.sourceEnd, clip.velocityWindow?.end ?? clip.sourceDuration) : 0;
  const window = clip && end > start && (start !== (clip.velocityWindow?.start ?? 0) || end !== (clip.velocityWindow?.end ?? clip.sourceDuration))
    ? { start, end, from: velocityTime(clip.velocityKeys, start, clip.sourceDuration, clip.velocityWindow), to: velocityTime(clip.velocityKeys, end, clip.sourceDuration, clip.velocityWindow) } : clip?.velocityWindow;
  const project = clip ? { ...state.project, clips: state.project.clips?.map(value => value.id === clip.id ? { ...value, velocityKeys: keys, velocityWindow: window } : value) }
    : { ...state.project, velocities: [...state.project.velocities?.filter(track => track.objectId !== state.objectId) ?? [],
      ...(keys.length ? [{ objectId: state.objectId, keys, duration: Math.max(current?.duration ?? state.project.duration, ...keys.map(key => key.time)) }] : [])] };
  commit(project, undefined, { selectedVelocityKey: selected, time: snapTime(sceneTime, state.project.duration) });
}
function tryClipEdit(operation: () => Project, message: string) {
  try { commit(operation(), message); return true; }
  catch (error) { emit({ status: (error as Error).message }); return false; }
}
function requireCameraLockEdit(cameraId: string, allowTransaction = false) {
  if (state.exporting || state.preview || state.phoneControl || state.playing || transaction && !allowTransaction) throw new Error('Finish capture, playback or the current edit before changing the relative camera.');
  const camera = getSceneCamera(state.project, cameraId);
  if (!camera) throw new Error('Choose an available camera.');
  return camera;
}
function withCameraLock(project: Project, cameraId: string, cameraLock: CameraLock | undefined): Project {
  const update = <T extends ShotCamera>(camera: T): T => {
    const { cameraLock: _old, ...rest } = camera;
    return { ...rest, ...(cameraLock ? { cameraLock } : {}) } as T;
  };
  return cameraId === CAMERA_ID ? { ...project, camera: update(project.camera!) }
    : { ...project, cameras: project.cameras?.map(camera => camera.id === cameraId ? update(camera) : camera) };
}
function withCameraTransform(project: Project, cameraId: string, channel: 'position' | 'rotation', value: Vec3): Project {
  const clip = clipAt(project, state.time, cameraId);
  const edited = editTransformKey(clip ? clipProject(project, clip) : { ...project, velocities: undefined }, { objectId: cameraId, target: 'model', channel,
    time: clip ? clipSourceTime(clip, state.time) : motionTime(project, state.time, cameraId), value });
  return clip ? replaceClipTracks(project, clip.id, edited.tracks) : { ...edited, velocities: project.velocities };
}
function isolatedShotProject(document: Project, id: string): Project {
  const shot = document.shots?.find(shot => shot.id === id);
  if (!shot) throw new Error('Choose an available shot.');
  return validateProject(structuredClone({ ...shot.composition, environment: document.environment, skybox: document.skybox,
    sceneTheme: document.sceneTheme, sceneKnowledge: document.sceneKnowledge, workflow: document.workflow, generation: document.generation,
    cameraTakes: document.cameraTakes, selectedCameraTakeId: document.selectedCameraTakeId }));
}
export const studio = {
  projectDocument: () => projectDocument(state.project),
  setMotionApplyScope: (scope: MotionApplyScope) => {
    if (scope !== 'scene' && scope !== 'shot' || scope === state.motionApplyScope || transaction || state.phoneControl || state.exporting || state.preview
      || state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) return;
    emit({ motionApplyScope: scope });
    try { localStorage.setItem(MOTION_APPLY_SCOPE_STORAGE, scope); } catch { /* Keep the scope for this session when storage is unavailable. */ }
  },
  /** Apply one scene change throughout the document while retaining an open precomp. */
  editProjectDocument: (operation: (document: Project) => Project) => {
    if (transaction || state.exporting || state.phoneControl || state.preview || state.playing || state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) throw new Error('Finish the current edit, playback or capture before updating the scene.');
    const document = projectDocument(state.project), changed = operation(document);
    if (changed === document) return;
    const layout = (value: Project) => value.shots?.map(({ composition: _composition, ...shot }) => shot);
    if (changed.id !== document.id || JSON.stringify(layout(changed)) !== JSON.stringify(layout(document))) throw new Error('Keep the current project and shot layout when updating the scene.');
    const project = validateProject(changed);
    if (!shotSession) {
      if (project.shots?.length) studio.editShots(() => project);
      else studio.editWorkflowProject(() => project);
      return;
    }
    const draft = isolatedShotProject(project, shotSession.shotId);
    // Keep the original main edit for closing/undo, and freeze each draft's own
    // background document so sibling changes participate in local history.
    shotSession = { ...shotSession, document: project };
    commit(draft, 'Scene updated across shots.', { time: Math.min(state.time, draft.duration) });
  },
  editShots: (operation: (project: Project) => Project) => {
    if (shotSession || state.exporting || state.phoneControl || state.preview || state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) throw new Error('Finish the current edit or capture before arranging shots.');
    const changed = operation(state.project);
    if (changed === state.project) return;
    const project = validateProject(changed);
    arrangingShots = true;
    try { commit(project, 'Shots updated.'); } finally { arrangingShots = false; }
    emit({ time: Math.min(state.time, project.duration), camera: 'shot', objectId: CAMERA_ID, selectedClip: null, editingClip: null });
  },
  openShot: (id: string) => {
    if (shotSession || transaction || state.exporting || state.phoneControl || state.preview || state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) throw new Error('Finish the current edit or capture before opening a shot.');
    const shot = state.project.shots?.find(shot => shot.id === id);
    if (!shot) throw new Error('Choose an available shot.');
    const active = shotAt(state.project, state.time);
    const project = isolatedShotProject(state.project, id);
    shotSession = { project: state.project, document: state.project, shotId: id, returnTime: state.time, past: [...past], future: [...future] };
    past.length = 0; future.length = 0;
    emit({ project, editingShotId: id, editingShotName: shot.name, preview: null, time: active?.shot.id === id ? active.time : shot.sourceStart, playing: false, camera: 'shot',
      objectId: CAMERA_ID, selectedClip: null, editingClip: null, selectedKey: null, selectedVelocityKey: null, selectionActive: false, timelineMode: 'keys', positionMode: 'global', undoCount: 0, redoCount: 0 });
  },
  closeShot: () => {
    if (!shotSession) return;
    if (transaction || state.exporting || state.phoneControl || state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) throw new Error('Finish the current edit, generation or capture before returning to the main edit.');
    const session = shotSession, project = projectDocument(state.project);
    shotSession = undefined;
    past.splice(0, past.length, ...session.past); future.splice(0, future.length, ...session.future);
    const changed = JSON.stringify(project) !== JSON.stringify(session.project);
    if (changed) { past.push(session.project); if (past.length > 60) past.shift(); future.length = 0; }
    emit({ project: changed ? project : session.project, editingShotId: null, editingShotName: undefined, preview: null, time: Math.min(session.returnTime, project.duration), playing: false,
      camera: 'shot', objectId: CAMERA_ID, selectedClip: null, editingClip: null, selectedKey: null, selectedVelocityKey: null, selectionActive: false, undoCount: past.length, redoCount: future.length });
    persist();
  },
  editWorkflowProject: (operation: (latest: Project) => Project, options: { history?: boolean } = {}) => {
    if (transaction) throw new Error('Finish the current edit before changing the workflow.');
    const changed = operation(state.project);
    if (changed === state.project) return;
    const project = validateProject(changed);
    if (options.history === false) { emit({ project }); persist(); }
    else commit(project, 'Workflow saved.');
  },
  saveCurrentCameraTake: (name?: string, cameraId = isSceneCamera(state.project, state.objectId) ? state.objectId : CAMERA_ID, window?: { start: number; duration: number; project?: Project }): string => {
    if (state.project.shots?.length) throw new Error('Open a shot precomp to save its camera take. Export the main edit as a reference video to keep all cuts.');
    if (state.exporting || state.phoneControl || transaction) throw new Error('Finish recording or rendering before saving a take.');
    const source = window?.project ?? state.project;
    if (source.id !== state.project.id) throw new Error('The project changed during recording.');
    const project = source.camera || cameraId !== CAMERA_ID ? source : { ...source, camera: makeCamera() };
    const duration = window?.duration ?? project.duration, start = window?.start ?? 0;
    if (!Number.isFinite(duration) || !Number.isFinite(start) || duration < 1 / 30 || start < 0 || start + duration > project.duration + 1e-6) throw new Error('Choose a take within the composition timeline.');
    if (!isSceneCamera(project, cameraId)) throw new Error('Choose an available camera.');
    const constrained = !!getSceneCamera(project, cameraId)?.cameraLock;
    const poses = Array.from({ length: Math.round(duration * 30) + 1 }, (_, frame) => cameraPoseAt(project, start + frame / 30, cameraId)!);
    const tracks = (['position', 'rotation'] as const).map(channel => ({ objectId: CAMERA_ID, target: 'model', channel,
      keys: poses.map((pose, frame) => ({ id: uid(), time: frame / 30, value: pose[channel], ease: 'linear' as const })) }));
    if (constrained) retainBakedRotationArcs(tracks[1]);
    const take = createCameraTake(project, { id: uid(), name: name?.trim() || `Take ${(state.project.cameraTakes?.length ?? 0) + 1}`, kind: 'camera', source: 'edited', duration, tracks,
      lens: getSceneCamera(project, cameraId)?.lens }, { cameraId, source: 'desktop', sourceStart: start });
    commit(validateProject({ ...state.project, cameraTakes: [...state.project.cameraTakes ?? [], take], selectedCameraTakeId: take.id }), 'Composition take saved.');
    return take.id;
  },
  renameCameraTake: (id: string, name: string) => {
    if (!state.project.cameraTakes?.some(take => take.id === id)) throw new Error('Choose a saved camera take.');
    if (state.project.cameraTakes.find(take => take.id === id)!.name === name.trim()) return;
    commit(validateProject({ ...state.project, cameraTakes: state.project.cameraTakes.map(take => take.id === id ? { ...take, name: name.trim() } : take) }), 'Camera take renamed.');
  },
  duplicateCameraTake: (id: string): string => {
    const original = state.project.cameraTakes?.find(take => take.id === id);
    if (!original) throw new Error('Choose a saved camera take.');
    const take = { ...structuredClone(original), id: uid(), name: `${original.name.slice(0, 114)} copy`, createdAt: new Date().toISOString(), referenceAssetIds: [] };
    commit(validateProject({ ...state.project, cameraTakes: [...state.project.cameraTakes!, take], selectedCameraTakeId: take.id }), 'Camera take duplicated.');
    return take.id;
  },
  selectCameraTake: (id: string) => {
    if (!state.project.cameraTakes?.some(take => take.id === id)) throw new Error('Choose a saved camera take.');
    if (state.project.selectedCameraTakeId === id) return;
    commit({ ...state.project, selectedCameraTakeId: id }, 'Camera take selected.');
  },
  previewCameraTake: (id: string) => {
    if (state.exporting || state.phoneControl || transaction) throw new Error('Finish recording or rendering before previewing a take.');
    const preview = previewCameraTake(state.project, id);
    emit({ preview, camera: 'shot', objectId: CAMERA_ID, time: 0, playing: true, loop: true, status: 'Previewing saved camera take.' });
  },
  applyCameraTake: (id: string) => {
    if (state.project.shots?.length) throw new Error('Open a shot precomp before applying a camera take.');
    if (state.exporting || state.phoneControl || transaction) throw new Error('Finish recording or rendering before applying a take.');
    const previous = state.project;
    commit(previewCameraTake(state.project, id), 'Camera take applied. The saved recording is preserved.');
    emit({ camera: 'shot', objectId: CAMERA_ID, time: 0 });
    studio.notifySceneApplied(previous);
  },
  deleteCameraTake: (id: string, confirmed = false) => {
    const take = state.project.cameraTakes?.find(value => value.id === id);
    if (!take) throw new Error('Choose a saved camera take.');
    const graph = state.project.workflow;
    const referencingNodes = graph?.nodes.filter(node => (node.type === 'camera-take' || node.type === 'take') && node.config.takeId === id) ?? [];
    if (!confirmed && (state.project.clips?.some(clip => clip.cameraTakeId === id) || referencingNodes.length || take.referenceAssetIds?.length)) throw new Error('This take is used in the workflow. Confirm removal before deleting it.');
    const project = { ...state.project, cameraTakes: state.project.cameraTakes!.filter(value => value.id !== id),
      clips: state.project.clips?.map(clip => { if (clip.cameraTakeId !== id) return clip; const { cameraTakeId: _id, ...retained } = clip; return retained; }) };
    if (project.workflow) for (const node of referencingNodes) project.workflow = deleteWorkflowNode(project.workflow, node.id, true);
    if (project.selectedCameraTakeId === id) delete project.selectedCameraTakeId;
    commit(validateProject(project), 'Camera take deleted. Undo is available.');
  },
  applySceneLook: (actions: Extract<DirectorAction, { kind: 'set_scene_theme' | 'set_character_lighting' }>[]) => {
    if (studio.directorBusy() || state.preview) throw new Error('Finish capture, dragging or preview before changing the scene look.');
    if (!actions.length || actions.some(action => action.kind !== 'set_scene_theme' && action.kind !== 'set_character_lighting')) throw new Error('Choose a theme or lighting adjustment.');
    const project = prepareDirectorActions(state.project, actions).project;
    if (sceneSignature(project) === sceneSignature(state.project)) return;
    const previous = state.project;
    commit(project, 'Scene look updated. Geometry and animation preserved.');
    studio.notifySceneApplied(previous);
  },
  setSceneKnowledge: (knowledge: SceneKnowledge) => {
    const parsed = sceneKnowledgeSchema.parse(knowledge);
    if (JSON.stringify(parsed) === JSON.stringify(state.project.sceneKnowledge)) return;
    hasDraft = true; emit({ project: { ...state.project, sceneKnowledge: parsed } }); persist();
  },
  applyKnowledgeEnvironment: (knowledge: SceneKnowledge, environment: NonNullable<Project['environment']>) => {
    if (studio.directorBusy() || state.preview) throw new Error('Finish the current capture or preview, then apply the generated scene.');
    const previous = state.project;
    commit(validateProject({ ...state.project, environment, sceneKnowledge: sceneKnowledgeSchema.parse(knowledge) }), 'Generated scene applied.');
    studio.notifySceneApplied(previous);
  },
  addReferenceScene: (plan: ReferenceScenePlan, sourceAssetId: string) => {
    if (studio.directorBusy() || state.preview || state.playing) throw new Error('Finish capture, playback or the current edit before creating a reference scene.');
    const actor = state.project.objects.find(object => object.id === state.objectId && object.kind === 'humanoid' && !object.hidden)
      ?? state.project.objects.find(object => object.kind === 'humanoid' && !object.hidden);
    const anchor = defaultReferenceAnchor();
    if (actor) {
      const scale = sample(state.project, 'model', 'scale', state.time, actor.id);
      const position = sample(state.project, 'model', 'position', state.time, actor.id);
      // Follow the actor's current stage position, but don't lift the floor
      // into an animated jump. Its authored base remains the ground level.
      anchor.position = [position[0], objectPosition(actor)[1], position[2]];
      anchor.heading = sample(state.project, 'model', 'rotation', state.time, actor.id)[1];
      anchor.height = actor.dimensions[1] * scale[1];
      anchor.radius = Math.hypot(actor.dimensions[0] * scale[0], actor.dimensions[2] * scale[2]) / 2;
    }
    const objects = buildReferenceScene(plan, sourceAssetId, anchor);
    if (state.project.objects.length + objects.length > 32) throw new Error('This reference would exceed the scene limit of 32 objects. Remove some existing objects and try again.');
    const needsCamera = !state.project.camera;
    const camera = state.project.camera ?? referenceSceneCamera(objects, plan.layout === 'surround' ? anchor : undefined);
    const project = validateProject({ ...state.project, objects: [...state.project.objects, ...objects], camera });
    const previous = state.project;
    commit(project, `${objects.length} editable gray reference objects added. Undo is available.`);
    emit({ objectId: objects[0].id, selectionActive: false, ...(needsCamera ? { camera: 'shot' as const } : {}) });
    studio.notifySceneApplied(previous);
    return objects;
  },
  previewDirector: (id: string, project: Project) => {
    const signature = sceneSignature(state.project);
    if (directorStage?.id !== id || directorStage.signature !== signature) directorStage = { id, signature, project };
    emit({ preview: directorStage.project });
  },
  clearDirectorStage: () => { directorStage = undefined; },
  updateDirectorStage: (patch: { environment?: Project['environment']; objectId?: string; position?: Vec3; rotation?: Vec3; scale?: Vec3 }) => {
    if (!directorStage || state.preview !== directorStage.project || state.exporting || state.phoneControl) return;
    const { environment, objectId, ...transforms } = patch;
    const changed = objectId ? prepareDirectorActions(state.preview, [{ kind: 'update_object', objectId, ...transforms }]).project : state.preview;
    const project = validateProject({ ...changed, ...(environment ? { environment } : {}) });
    directorStage = { ...directorStage, project }; emit({ preview: project });
  },
  setEnvironment: (environment: Project['environment']) => {
    if (state.exporting || state.phoneControl || state.preview) throw new Error('Finish capture or preview before changing the environment.');
    const project = { ...state.project }; if (environment) project.environment = environment; else delete project.environment;
    if (project.sceneKnowledge?.run) {
      const run = project.sceneKnowledge.run;
      project.sceneKnowledge = { ...project.sceneKnowledge, run: { ...run, applied: !!run.job?.environment && environment?.assetId === run.job.environment.assetId && environment?.provenance.worldId === run.job.environment.provenance.worldId } };
    }
    const previous = state.project;
    commit(validateProject(project), environment ? 'Environment updated.' : 'Environment removed.');
    if (environment && environment.assetId !== previous.environment?.assetId) studio.notifySceneApplied(previous);
  },
  setSkybox: (skybox: Project['skybox']) => {
    if (state.exporting) throw new Error('Wait for capture to finish before changing the skybox.');
    const project = { ...state.project }; if (skybox) project.skybox = skybox; else delete project.skybox;
    const previous = state.project;
    commit(validateProject(project), skybox ? 'Skybox updated.' : 'Skybox removed.');
    if (skybox && skybox.assetId !== previous.skybox?.assetId) studio.notifySceneApplied(previous);
  },
  get: () => state,
  /** Announce only an actual scene application and its own undo entry. */
  notifySceneApplied: (previousProject: Project): boolean => {
    const checkpoint = latestApplicationCommit;
    if (!checkpoint || transaction || checkpoint.before !== previousProject || past.at(-1) !== previousProject
      || checkpoint.projectId !== state.project.id || checkpoint.shotId !== state.editingShotId
      || sceneSignature(previousProject) === sceneSignature(state.project)) return false;
    applicationUndo = checkpoint; latestApplicationCommit = undefined;
    emit({ sceneApplication: { id: uid(), expiresAt: Date.now() + 3000 } });
    return true;
  },
  dismissSceneApplication: (id: string) => {
    if (state.sceneApplication?.id === id) emit({ sceneApplication: null });
  },
  canUndoSceneApplication: (id: string): boolean => {
    const notice = state.sceneApplication, checkpoint = applicationUndo;
    return !!notice && notice.id === id && notice.expiresAt > Date.now() && !!checkpoint
      && checkpoint.projectId === state.project.id && checkpoint.shotId === state.editingShotId && checkpoint.before === past.at(-1)
      && !transaction && !state.exporting && !state.phoneControl && !state.preview
      && !state.project.workflow?.nodes.some(node => node.execution || node.status === 'running');
  },
  undoSceneApplication: (id: string): boolean => {
    if (!studio.canUndoSceneApplication(id)) return false;
    studio.undo();
    return true;
  },
  subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  patch: emit,
  setRenderDistance: (distance: number) => {
    if (!validRenderDistance(distance)) return;
    emit({ renderDistance: distance });
    try { localStorage.setItem(RENDER_DISTANCE_STORAGE, String(distance)); } catch { /* Keep the setting for this session when storage is unavailable. */ }
  },
  directorBusy: () => !!transaction || state.exporting || state.phoneControl,
  applyDirector: (execution: DirectorExecution) => {
    if (execution.proposal.projectId !== state.project.id) throw new Error('Return to the project that requested these changes.');
    if (execution.status !== 'ready' || execution.proposal.status !== 'approved') throw new Error('Approve the current proposal before applying it.');
    if (studio.directorBusy()) throw new Error('Finish the current drag, capture or phone control before applying.');
    const prepared = prepareDirectorActions(state.project, execution.proposal.actions, execution.animations, false, execution.generatedObjects, execution.snapshot, state.time);
    const placement = prepared.placement;
    let project = execution.proposal.actions.some(action => action.kind === 'generate_environment') && directorStage?.id === execution.id && directorStage.signature === sceneSignature(state.project) ? directorStage.project : prepared.project;
    const environmentAction = execution.proposal.actions.find(action => action.kind === 'generate_environment');
    if (environmentAction && project.environment) {
      const { kind: _kind, ...request } = environmentAction;
      const original = state.project.sceneKnowledge ?? project.sceneKnowledge ?? seedSceneKnowledge(project.environment);
      const submitted = environmentSourceIds(request);
      const sources = original.sources.map(source => source.role === 'composition' ? { ...source, enabled: source.kind === 'image' ? submitted.includes(source.assetId) : !!source.frames?.some(frame => submitted.includes(frame.assetId)),
        ...(source.frames ? { frames: source.frames.map(frame => ({ ...frame, enabled: submitted.includes(frame.assetId) })) } : {}) } : source);
      for (const assetId of submitted) if (!sources.some(source => source.assetId === assetId || source.frames?.some(frame => frame.assetId === assetId))) sources.push({ id: uid(), assetId, label: `Director reference ${sources.length + 1}`, kind: 'image', role: 'composition', enabled: true });
      const submittedKnowledge = { ...original, sources, promptOverride: request.prompt, quality: request.quality,
        anchorSourceId: sources.find(source => source.assetId === submitted[0] || source.frames?.some(frame => frame.assetId === submitted[0]))?.id };
      const knowledge = state.project.sceneKnowledge ?? submittedKnowledge;
      project = { ...project, sceneKnowledge: { ...knowledge, run: { id: execution.id, request, signature: sceneKnowledgeSignature(submittedKnowledge), applied: true,
        job: { ...request, id: execution.id, projectId: project.id, createdAt: new Date().toISOString(), status: 'completed', environment: project.environment } } } };
    }
    const previous = state.project;
    directorStage = undefined;
    if (execution.proposal.actions.some(action => action.kind !== 'set_placement')) commit(project);
    if (placement) emit({ directorPlacement: placement, directorPicking: false, preview: null, status: 'Placement point set by Director.' });
    const created = [...execution.proposal.actions].reverse().find(a => a.kind === 'generate_character' || a.kind === 'generate_object')
      ?? execution.proposal.actions.find(a => a.kind === 'create_object');
    if (created) studio.selectObject(created.objectId);
    studio.notifySceneApplied(previous);
  },
  persistNow: () => { hasDraft = true; return flushPersistence(); },
  getDraft: () => hasDraft ? projectDocument(state.project) : undefined,
  forgetProject: (id: string) => {
    if (state.project.id !== id) return;
    studio.openProject(makeProject());
    clearTimeout(saveTimer); hasDraft = false;
    try { localStorage.removeItem(STORAGE); } catch { /* Browser storage may be disabled. The deleted project is already replaced in memory. */ }
    emit({ status: 'Project deleted.' });
  },
  openProject: (input: Project) => {
    const project = validateProject(input);
    shotSession = undefined; invalidateApplicationNotice();
    directorStage = undefined; past.length = 0; future.length = 0; transaction = null; hasDraft = true;
    arrangingShots = true;
    try { emit({ project, editingShotId: null, editingShotName: undefined, preview: null, playing: false, time: 0, objectId: primaryTarget(project), selected: 'model',
      channel: 'position', mode: 'translate', space: 'world', selectedKey: null, selectedClip: null, editingClip: null, positionMode: 'global',
      selectionActive: false, cameraTargetEditing: false, camera: 'orbit', undoCount: 0, redoCount: 0, sceneApplication: null, directorPlacement: null, directorPicking: false, status: 'Project opened.' }); } finally { arrangingShots = false; }
    emit({ timelineMode: 'keys', selectedVelocityKey: null });
    flushPersistence();
  },
  begin: () => { if (!transaction) { invalidateApplicationNotice(); transaction = state.project; emit({ sceneApplication: null }); } },
  end: () => {
    if (transaction && transaction !== state.project) {
      if (state.channel === 'rotation' && state.timelineMode !== 'velocity') {
        const clip = keyScope(), tracks = clip?.tracks ?? state.project.tracks;
        const { time } = poseTime(clip);
        const track = tracks.find(t => t.objectId === state.objectId && t.target === state.selected && t.channel === 'rotation');
        const index = track?.keys.findIndex(k => Math.abs(k.time - time) < 1 / 60) ?? -1;
        if (track && index >= 0) {
          const keys = track.keys.map((key, i) => (i === index || i === index + 1) && key.rotationPath
            ? { ...key, rotationPath: simplifyRotationPath(key.rotationPath) } : key);
          const updated = tracks.map(t => t === track ? { ...t, keys } : t);
          emit({ project: clip ? replaceClipTracks(state.project, clip.id, updated) : { ...state.project, tracks: updated } });
          persist();
        }
      }
      past.push(transaction); if (past.length > 60) past.shift(); future.length = 0;
    }
    transaction = null; emit({ undoCount: past.length, redoCount: future.length });
  },
  seek: (time: number) => {
    const playbackProject = state.preview ?? state.project;
    const clip = state.preview ? undefined : playbackProject.clips?.find(value => value.id === state.editingClip);
    emit({ time: snapTime(clip ? Math.max(clip.start, Math.min(clip.start + clip.duration, time)) : time, state.workflowPlaybackDuration ?? playbackProject.duration), playing: false });
  },
  togglePlay: () => {
    if (state.exporting) return;
    const playbackProject = state.preview ?? state.project;
    const clip = state.preview ? undefined : playbackProject.clips?.find(value => value.id === state.editingClip), start = clip?.start ?? 0, end = clip ? clip.start + clip.duration : state.workflowPlaybackDuration ?? playbackProject.duration;
    emit({ playing: !state.playing, time: state.time >= end || state.time < start ? start : state.time,
      ...(!state.playing && !state.preview && state.project.shots?.length ? { camera: 'shot' as const, objectId: CAMERA_ID, selectionActive: false } : {}) });
  },
  tick: (delta: number) => {
    if (!state.playing || state.exporting) return;
    const playbackProject = state.preview ?? state.project;
    const clip = state.preview ? undefined : playbackProject.clips?.find(value => value.id === state.editingClip), start = clip?.start ?? 0, duration = clip?.duration ?? state.workflowPlaybackDuration ?? playbackProject.duration;
    const t = state.time + Math.min(delta, .1), end = start + duration;
    emit({ time: t >= end ? (state.loop ? start + (t - start) % duration : end) : t, playing: t >= end ? state.loop : true });
  },
  select: (selected: string, channel?: Channel, positionMode: EditorState['positionMode'] = 'global') => emit({ selected, positionMode, selectionActive: true, cameraTargetEditing: false, channel: channel ?? (selected === 'model' ? state.channel : 'rotation'),
    mode: selected === 'model' ? (channel === 'rotation' ? 'rotate' : channel === 'scale' ? 'scale' : 'translate') : 'rotate', selectedKey: null, playing: false }),
  setMode: (mode: EditorState['mode']) => {
    if (isSceneCamera(state.project, state.objectId) && mode === 'scale') return;
    emit({ mode, selectionActive: true, selected: mode !== 'rotate' ? 'model' : state.selected,
      channel: mode === 'translate' ? 'position' : mode === 'rotate' ? 'rotation' : 'scale', selectedKey: null, playing: false });
  },
  setValue: (value: Vec3, rotationPath?: Vec3[]) => {
    if (state.exporting || !hasTarget(state.project, state.objectId) || isSceneCamera(state.project, state.objectId) && state.channel === 'scale') return;
    const keyTime = snapTime(state.time, state.project.duration);
    editKeys((project, time, baseline) => editTransformKey(project, { objectId: state.objectId, target: state.selected, channel: state.channel,
      time, value, rotationPath, gestureStart: baseline }), `Key saved at ${keyTime.toFixed(2)}s. Undo is available.`);
    emit({ time: keyTime });
  },
  setTransformValue: (value: Vec3, rotationPath?: Vec3[], fromGizmo = false) => {
    const object = state.project.objects.find(value => value.id === state.objectId && !value.hidden);
    if (object && state.selected === 'model' && state.channel === 'position') {
      if (state.positionMode === 'global') {
        if (state.exporting || state.phoneControl || state.preview) return;
        const origin = fromGizmo ? sample(clipPreview(state.project, state.editingClip), 'model', 'position', state.time, object.id) : objectPosition(object);
        tryClipEdit(() => translateObject(state.project, object.id, value.map((v, axis) => v - origin[axis]) as Vec3), 'Object moved. Its entire animation moves with it.');
        return;
      }
      if (!fromGizmo) value = value.map((v, axis) => v + (object.globalPosition?.[axis] ?? 0)) as Vec3;
    }
    studio.setValue(value, rotationPath);
  },
  addKey: () => studio.setValue(sample(clipPreview(state.project, state.editingClip), state.selected, state.channel, state.time, state.objectId)),
  moveKey: (id: string, time: number) => {
    const clip = keyScope();
    const sourceTime = clip ? clipSourceTime(clip, time) : motionTime(state.project, time, state.objectId);
    editKeys(project => moveKey(project, id, sourceTime));
    emit({ selectedKey: id, time: snapTime(clip ? clipSceneTime(clip, snapTime(sourceTime, clip.sourceDuration)) : motionSceneTime(state.project, snapTime(sourceTime, state.project.duration), state.objectId), state.project.duration) });
  },
  selectValueKey: (id: string) => {
    const clip = keyScope(), tracks = clip?.tracks ?? state.project.tracks;
    const track = tracks.find(t => t.objectId === state.objectId && t.target === state.selected && t.channel === state.channel);
    const key = track?.keys.find(k => k.id === id);
    if (!key) return false;
    const time = snapTime(clip ? clipSceneTime(clip, key.time) : motionSceneTime(state.project, key.time, state.objectId), state.project.duration);
    if (state.selectedKey !== id || state.selectedVelocityKey !== null || state.positionMode !== 'keyframe' || state.playing || state.time !== time) {
      emit({ selectedKey: id, selectedVelocityKey: null, positionMode: 'keyframe', playing: false, time });
    }
    return true;
  },
  setValueHandle: (id: string, axis: Axis, side: HandleSide, influence: number) => {
    if (state.exporting || !Number.isFinite(influence) || ![0, 1, 2].includes(axis) || !['in', 'out'].includes(side)) return;
    if (!studio.selectValueKey(id)) return;
    const clamped = Math.max(.01, Math.min(1, influence));
    const existing = (keyScope()?.tracks ?? state.project.tracks).flatMap(track => track.keys).find(key => key.id === id);
    if (!existing || existing.valueHandles?.[side]?.[axis] === clamped) return;
    editKeys(project => ({ ...project, tracks: project.tracks.map(track => ({ ...track, keys: track.keys.map(key => {
      if (key.id !== id) return key;
      const values: Influences = [...key.valueHandles?.[side] ?? [null, null, null]];
      values[axis] = clamped;
      return { ...key, valueHandles: { ...key.valueHandles, [side]: values } };
    }) })) }));
  },
  resetValueHandles: (id: string, axis: Axis) => {
    if (state.exporting || ![0, 1, 2].includes(axis)) return;
    if (!studio.selectValueKey(id)) return;
    if (!(keyScope()?.tracks ?? state.project.tracks).some(track => track.keys.some(key => key.id === id))) return;
    editKeys(project => ({ ...project, tracks: project.tracks.map(track => ({ ...track, keys: track.keys.map(key => {
      if (key.id !== id) return key;
      const valueHandles = { ...key.valueHandles };
      for (const side of ['in', 'out'] as const) if (valueHandles[side]) {
        const values: Influences = [...valueHandles[side]!]; values[axis] = null;
        if (values.every(value => value === null)) delete valueHandles[side]; else valueHandles[side] = values;
      }
      const next: typeof key = { ...key, valueHandles }; if (!Object.keys(valueHandles).length) delete next.valueHandles;
      return next;
    }) })) }));
  },
  updateValueKey: (id: string, sceneTime: number, axis: Axis, value: number) => {
    if (state.exporting || ![sceneTime, value].every(Number.isFinite) || ![0, 1, 2].includes(axis)) return;
    if (!studio.selectValueKey(id)) return;
    const clip = keyScope();
    const at = snapTime(clip ? Math.max(clip.start, Math.min(clip.start + clip.duration, sceneTime)) : sceneTime, state.project.duration);
    const existing = (clip?.tracks ?? state.project.tracks).flatMap(track => track.keys).find(key => key.id === id);
    if (!existing) return;
    const existingTime = clip ? clipSceneTime(clip, existing.time) : motionSceneTime(state.project, existing.time, state.objectId);
    const original = (clip ? transaction?.clips?.find(value => value.id === clip.id)?.tracks : transaction?.tracks)?.flatMap(track => track.keys).find(key => key.id === id);
    const originalTime = original ? clip ? clipSceneTime(clip, original.time) : motionSceneTime(state.project, original.time, state.objectId) : undefined;
    const sourceTime = original && originalTime !== undefined && Math.abs(sceneTime - originalTime) < 1e-8 ? original.time
      : Math.abs(sceneTime - existingTime) < 1e-8 ? existing.time : clip ? clipSourceTime(clip, at) : motionTime(state.project, at, state.objectId);
    editKeys((project, _time, baseline) => {
      const next = moveKey(baseline ?? project, id, sourceTime);
      const track = next.tracks.find(t => t.keys.some(key => key.id === id))!, key = track.keys.find(key => key.id === id)!;
      const updated = [...key.value] as Vec3;
      updated[axis] = Math.max(track.channel === 'scale' ? .05 : -10000, Math.min(track.channel === 'scale' ? 10 : 10000, value));
      return editTransformKey(next, { objectId: track.objectId, target: track.target, channel: track.channel, time: key.time, value: updated });
    });
    const key = (keyScope()?.tracks ?? state.project.tracks).flatMap(track => track.keys).find(key => key.id === id);
    if (key) emit({ selectedKey: id, time: snapTime(clip ? clipSceneTime(clip, key.time) : motionSceneTime(state.project, key.time, state.objectId), state.project.duration) });
  },
  addVelocityKey: () => {
    const { keys, time } = velocityScope();
    const existing = keys.find(key => Math.abs(key.time - time) < 1e-8);
    if (existing) { emit({ selectedVelocityKey: existing.id }); return; }
    if (keys.length >= 1000) return;
    const key = { id: uid(), time, speed: velocityAt(keys, time) };
    editVelocity([...keys, key].sort((a, b) => a.time - b.time), key.id);
  },
  selectVelocityKey: (id: string) => {
    const { keys, clip } = velocityScope(), key = keys.find(value => value.id === id);
    if (key) emit({ selectedVelocityKey: id, selectedKey: null, playing: false,
      time: snapTime(clip ? clipTimelineSceneTime(clip, key.time) : key.time, state.project.duration) });
  },
  updateVelocityKey: (id: string, sceneTime: number, speed: number) => {
    if (!Number.isFinite(sceneTime) || !Number.isFinite(speed)) return;
    const { keys, clip } = velocityScope();
    if (!keys.some(key => key.id === id)) return;
    const baseline = clip ? transaction?.clips?.find(value => value.id === clip.id)?.velocityKeys : transaction?.velocities?.find(track => track.objectId === state.objectId)?.keys;
    const source = baseline?.some(key => key.id === id) ? baseline : keys;
    const at = snapTime(clip ? Math.max(clip.start, Math.min(clip.start + clip.duration, sceneTime)) : sceneTime, state.project.duration);
    const time = clip ? clipTimelineTime(clip, at) : at;
    const updated = source.filter(key => key.id === id || Math.abs(key.time - time) > 1e-8)
      .map(key => key.id === id ? { ...key, time, speed: Math.max(0, Math.min(MAX_SPEED, speed)) } : key).sort((a, b) => a.time - b.time);
    if (keys.length !== updated.length || keys.some((key, index) => key.id !== updated[index].id || key.time !== updated[index].time || key.speed !== updated[index].speed)) editVelocity(updated, id, at);
  },
  deleteVelocityKey: () => {
    const { keys } = velocityScope();
    if (keys.some(key => key.id === state.selectedVelocityKey)) editVelocity(keys.filter(key => key.id !== state.selectedVelocityKey), null);
  },
  deleteKey: () => {
    if (!state.selectedKey) return;
    editKeys(project => ({ ...project, tracks: project.tracks.map(t => ({ ...t, keys: t.keys.filter(k => k.id !== state.selectedKey).map(k => {
      if (t.keys[t.keys.indexOf(k) - 1]?.id !== state.selectedKey) return k;
      const updated = { ...k }; delete updated.rotationPath; return updated;
    }) })).filter(t => t.keys.length) }), 'Keyframe deleted.');
  },
  clear: () => { commit({ ...state.project, tracks: [], clips: [], velocities: undefined }, 'All motion cleared. The character is now in its static rest pose.'); emit({ time: 0 }); },
  selectClip: (id: string, edit = false) => {
    const clip = state.project.clips?.find(value => value.id === id); if (!clip) return;
    emit({ selectedClip: id, editingClip: edit ? id : null, positionMode: edit ? 'keyframe' : 'global', selectedKey: null, selectedVelocityKey: null, objectId: clip.objectId, selected: 'model', channel: 'position', mode: 'translate',
      time: Math.max(clip.start, Math.min(clip.start + clip.duration, state.time)), playing: false, selectionActive: false });
  },
  addAnimation: (asset: AnimationAsset, start?: number) => {
    const selected = state.project.objects.find(object => object.id === state.objectId);
    const objectId = asset.kind === 'humanoid' && selected?.kind === 'humanoid' ? selected.id : asset.kind === 'humanoid' ? HUMANOID_ID : asset.kind === 'camera' ? isSceneCamera(state.project, state.objectId) ? state.objectId : CAMERA_ID : state.objectId;
    const at = start ?? Math.max(state.time, ...state.project.clips?.filter(clip => clip.objectId === objectId).map(clip => clip.start + clip.duration) ?? []);
    const existing = new Set(state.project.clips?.map(clip => clip.id));
    if (tryClipEdit(() => insertClip(state.project, asset, objectId, at), `${asset.name} added to the timeline.`)) {
      const clip = state.project.clips!.find(value => !existing.has(value.id))!;
      studio.selectClip(clip.id);
    }
  },
  saveBodyPose: (objectId: string, joints: Record<string, Vec3>, expectedProject: Project) => {
    if (state.project !== expectedProject || state.preview || state.exporting || state.phoneControl) throw new Error('Finish capture and keep the same scene before saving this pose.');
    if (!state.project.objects.some(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('The body capture character is no longer available.');
    studio.selectObject(objectId);
    if (!keyScope() && state.project.clips?.some(clip => clip.objectId === objectId)) throw new Error('Open an animation block at the playhead to save the body pose.');
    editKeys((project, time) => {
      for (const [target, value] of Object.entries(joints)) project = editTransformKey(project, { objectId, target, channel: 'rotation', time, value });
      return validateProject(project);
    }, 'Full-body pose saved at the playhead.');
  },
  transformClip: (id: string, start: number, duration: number) => {
    const current = state.project.clips?.find(clip => clip.id === id);
    if (current && Math.abs(current.start - start) < 1 / 60 && Math.abs(current.duration - duration) < 1 / 60) return;
    tryClipEdit(() => transformClip(state.project, id, start, duration), 'Animation timing updated.');
  },
  splitClip: () => { if (state.selectedClip) tryClipEdit(() => splitClip(state.project, state.selectedClip!, state.time), 'Block split. Both parts keep the original motion.'); },
  deleteClip: () => { if (state.selectedClip) commit({ ...state.project, clips: state.project.clips?.filter(clip => clip.id !== state.selectedClip) }, 'Animation block deleted.'); },
  selectObject: (objectId: string) => { emit({ objectId, selectedVelocityKey: null }); studio.select('model', 'position'); },
  addCamera: (pose: ShotCamera = makeCamera()) => {
    if (!state.project.camera) commit(validateProject({ ...state.project, camera: pose }), 'Camera added. Move it in the scene or enter Camera view.');
    studio.selectObject(CAMERA_ID);
  },
  addSceneCamera: (name?: string): string => {
    if (state.exporting || state.preview || transaction) throw new Error('Finish capture, preview or the current edit before adding a camera.');
    const cameras = sceneCameras(state.project);
    if (cameras.length >= MAX_SCENE_CAMERAS) throw new Error(`A scene supports up to ${MAX_SCENE_CAMERAS} cameras.`);
    const id = uid(), source = getSceneCamera(state.project, CAMERA_ID);
    const pose = source ? cameraPoseAt(state.project, state.time, source.id)! : makeCamera();
    const names = new Set(cameras.map(camera => camera.name));
    let number = state.project.camera ? 2 : 1;
    while (names.has(`Camera ${number}`)) number++;
    const camera = { id, name: name?.trim().slice(0, 120) || `Camera ${number}`, ...pose };
    commit(validateProject({ ...state.project, cameras: [...state.project.cameras ?? [], camera] }), `${camera.name} added.`);
    studio.selectObject(id);
    return id;
  },
  renameSceneCamera: (id: string, name: string) => {
    if (state.exporting || state.preview || transaction) throw new Error('Finish capture, preview or the current edit before renaming a camera.');
    if (!state.project.cameras?.some(camera => camera.id === id)) throw new Error('Select an added camera to rename.');
    commit(validateProject({ ...state.project, cameras: state.project.cameras.map(camera => camera.id === id ? { ...camera, name: name.trim().slice(0, 120) } : camera) }), 'Camera renamed.');
  },
  cameraPose: (pose: ShotCamera, objectId = CAMERA_ID, sceneTime?: number) => {
    if (state.exporting || state.playing || state.preview || !isSceneCamera(state.project, objectId)) return;
    const at = sceneTime === undefined ? state.time : snapTime(sceneTime, state.project.duration);
    const clip = clipAt(state.project, at, objectId);
    if (clip && at > clip.start + clip.duration) { emit({ status: 'Open the camera block to edit its motion.' }); return; }
    let project = clip ? clipProject(state.project, clip) : { ...state.project, velocities: undefined };
    const baselineClip = transaction?.clips?.find(value => value.id === clip?.id);
    const baseline = transaction ? baselineClip ? clipProject(transaction, baselineClip) : transaction : undefined;
    const { time, selected } = sceneTime === undefined ? poseTime(clip, objectId, 'model')
      : { time: clip ? clipSourceTime(clip, at) : motionTime(state.project, at, objectId), selected: undefined };
    for (const channel of ['position', 'rotation'] as const) {
      if (channel === 'position' && getSceneCamera(state.project, objectId)?.cameraLock?.mode === 'target') continue;
      project = editTransformKey(project, { objectId, target: 'model', channel, time,
        value: pose[channel], gestureStart: baseline });
    }
    commit(clip ? replaceClipTracks(state.project, clip.id, project.tracks) : { ...project, velocities: state.project.velocities }, undefined, selected ? { selectedKey: selected.id } : undefined);
  },
  cameraLens: (lens: CameraLens, objectId = CAMERA_ID) => {
    if (state.exporting || state.preview || transaction || !isSceneCamera(state.project, objectId)) throw new Error('Finish capture or preview before changing the camera lens.');
    const value = cameraLensSchema.parse(lens);
    const project = objectId === CAMERA_ID ? { ...state.project, camera: { ...state.project.camera!, lens: value } }
      : { ...state.project, cameras: state.project.cameras?.map(camera => camera.id === objectId ? { ...camera, lens: value } : camera) };
    commit(validateProject(project), 'Camera lens updated.');
  },
  setCameraLock: (cameraId: string, lock: CameraLock | undefined) => {
    const camera = requireCameraLockEdit(cameraId);
    let cameraLock = lock ? cameraLockSchema.parse(lock) : undefined;
    const targetId = cameraLock?.targetId;
    if (targetId && !state.project.objects.some(object => object.id === targetId && object.kind === 'humanoid' && !object.hidden)) throw new Error('Choose a visible character to lock onto.');
    const visible = cameraPoseAt(state.project, state.time, cameraId)!;
    if (cameraLock?.mode === 'target' && (camera.cameraLock?.mode !== 'target' || camera.cameraLock.targetId !== cameraLock.targetId)) {
      const target = cameraLockTarget(state.project, state.time, cameraLock)!;
      cameraLock = { ...cameraLock, positionOffset: visible.position.map((value, axis) => value - target[axis]) as Vec3 };
    } else if (cameraLock?.mode === 'target' && !cameraLock.positionOffset) {
      cameraLock = { ...cameraLock, positionOffset: cameraFollowOffset(state.project, cameraId, camera.cameraLock!) };
    }
    if (cameraLock) cameraLock = cameraLockSchema.parse(cameraLock);
    if (JSON.stringify(camera.cameraLock) === JSON.stringify(cameraLock)) return;
    let project = withCameraLock(state.project, cameraId, cameraLock);
    if (camera.cameraLock?.mode === 'target' && cameraLock?.mode !== 'target') {
      project = withCameraTransform(project, cameraId, 'position', visible.position);
    }
    // Mode changes and released aim axes retain the visible framing.
    if (camera.cameraLock && (!cameraLock || camera.cameraLock.mode !== cameraLock.mode || camera.cameraLock.yaw && !cameraLock.yaw || camera.cameraLock.pitch && !cameraLock.pitch)) {
      project = withCameraTransform(project, cameraId, 'rotation', visible.rotation);
    }
    commit(validateProject(project), cameraLock ? 'Relative camera updated.' : 'Camera lock released.');
  },
  moveCameraLockPoint: (cameraId: string, offset: Vec3) => {
    const camera = requireCameraLockEdit(cameraId, true);
    if (!camera.cameraLock) throw new Error('Lock the camera onto a character first.');
    const lock = cameraLockSchema.parse({ ...camera.cameraLock, offset });
    if (lock.offset.every((value, index) => value === camera.cameraLock!.offset[index])) return;
    commit(validateProject(withCameraLock(state.project, cameraId, lock)), 'Camera lock point moved.');
  },
  orbitSceneCamera: (cameraId: string, angleDegrees: number) => {
    const camera = requireCameraLockEdit(cameraId);
    const clip = clipAt(state.project, state.time, cameraId);
    if (clip && state.time > clip.start + clip.duration) throw new Error('Open the camera block to edit its motion.');
    if (!camera.cameraLock || camera.cameraLock.mode !== 'orbit') throw new Error('Choose Orbit character mode first.');
    if (!Number.isFinite(angleDegrees) || Math.abs(angleDegrees) > 3600) throw new Error('Choose a finite orbit angle.');
    if (!angleDegrees) return;
    const target = cameraLockTarget(state.project, state.time, camera.cameraLock);
    if (!target) throw new Error('Choose a visible character to orbit.');
    const pose = cameraPoseAt(state.project, state.time, cameraId)!;
    const position = orbitCameraPosition(pose.position, target, camera.cameraLock.orbitAxis, angleDegrees * Math.PI / 180);
    const moved = resolveCameraLock({ ...pose, position }, target, camera.cameraLock);
    studio.begin();
    try { studio.cameraPose(moved, cameraId); }
    finally { studio.end(); }
  },
  setCameraOrbitRadius: (cameraId: string, radius: number) => {
    const camera = requireCameraLockEdit(cameraId);
    const clip = clipAt(state.project, state.time, cameraId);
    if (clip && state.time > clip.start + clip.duration) throw new Error('Open the camera block to edit its motion.');
    if (!camera.cameraLock || camera.cameraLock.mode !== 'orbit') throw new Error('Choose Orbit character mode first.');
    if (!Number.isFinite(radius) || radius < .05 || radius > 10000) throw new Error('Choose an orbit radius between 0.05 and 10000 meters.');
    const target = cameraLockTarget(state.project, state.time, camera.cameraLock);
    if (!target) throw new Error('Choose a visible character to orbit.');
    const pose = cameraPoseAt(state.project, state.time, cameraId)!;
    const delta = pose.position.map((value, axis) => value - target[axis]) as Vec3, distance = Math.hypot(...delta);
    if (Math.abs(distance - radius) < 1e-8) return;
    const direction: Vec3 = distance > 1e-8 ? delta.map(value => value / distance) as Vec3 : [0, 0, 1];
    const position = target.map((value, axis) => value + direction[axis] * radius) as Vec3;
    studio.begin();
    try { studio.cameraPose(resolveCameraLock({ ...pose, position }, target, camera.cameraLock), cameraId); }
    finally { studio.end(); }
  },
  recordCameraTake: (asset: AnimationAsset, start: number, expectedProject: Project) => {
    studio.recordPhoneTake(asset, start, expectedProject, CAMERA_ID);
  },
  recordPhoneTake: (asset: AnimationAsset, start: number, expectedProject: Project, objectId: string, recording: CreateCameraTakeOptions & { replaceTimeline?: boolean; objectTakes?: { objectId: string; asset: AnimationAsset }[] } = {}): string => {
    if (state.project !== expectedProject) throw new Error('The scene changed during recording. The take was not applied.');
    const camera = isSceneCamera(state.project, objectId);
    if (asset.kind === 'camera' && !camera) throw new Error('The phone camera is no longer available.');
    if (!camera && !state.project.objects.some(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden)) throw new Error('The POV character is no longer available.');
    const objectIds = new Set<string>();
    for (const take of recording.objectTakes ?? []) {
      if (objectIds.has(take.objectId) || take.asset.kind !== 'box' || !state.project.objects.some(object => object.id === take.objectId && object.kind === 'box' && !object.hidden)) throw new Error('A captured prop is no longer available.');
      if (Math.abs((take.asset.range?.duration ?? take.asset.duration) - (asset.range?.duration ?? asset.duration)) > 1e-8) throw new Error('Captured prop motion must match the character take duration.');
      objectIds.add(take.objectId);
    }
    const timeline = recording.replaceTimeline ? { ...state.project, clips: state.project.clips?.filter(clip => clip.objectId !== objectId || clip.start >= start + asset.duration || clip.start + clip.duration <= start) } : state.project;
    const base = camera ? timeline : saveUnblockedKeyframes(timeline, objectId, start, start + asset.duration);
    const existing = new Set(base.clips?.map(clip => clip.id));
    let project = insertClip(base, asset, objectId, start);
    const capturedClip = project.clips!.find(clip => !existing.has(clip.id))!, id = capturedClip.id;
    for (const take of recording.objectTakes ?? []) {
      project = insertClip(saveUnblockedKeyframes(project, take.objectId, capturedClip.start, capturedClip.start + capturedClip.duration), take.asset, take.objectId, capturedClip.start);
    }
    const trajectory = asset.kind === 'camera' ? asset : recording.samples?.length ? cameraTake(recording.samples, recording.settings) : undefined;
    if (trajectory) {
      const take = createCameraTake(project, trajectory, { ...recording, cameraId: camera ? objectId : CAMERA_ID, source: 'phone',
        name: `Take ${(project.cameraTakes?.length ?? 0) + 1}`, originalClipId: id, sourceStart: capturedClip.start });
      project = validateProject({ ...project, cameraTakes: [...project.cameraTakes ?? [], take], selectedCameraTakeId: take.id,
        clips: project.clips?.map(clip => clip.id === id ? { ...clip, cameraTakeId: take.id } : clip) });
    }
    commit(project, camera ? 'Phone camera take saved. Drag its block to move or slow it down.' : 'Phone POV take saved. Open Animate to replay the character performance.');
    emit({ objectId, selectedClip: id, editingClip: null, time: start, selectionActive: false });
    return id;
  },
  discardPhoneTake: (expectedClip: AnimationClip, expectedProjectId: string, relatedClips: AnimationClip[] = []) => {
    const expected = [expectedClip, ...relatedClips];
    if (state.project.id !== expectedProjectId || expected.some(saved => {
      const current = state.project.clips?.find(value => value.id === saved.id);
      return !current || JSON.stringify(current) !== JSON.stringify(saved);
    })) throw new Error('The saved take changed. Keep it or review its current timeline block.');
    if (state.exporting || state.preview || transaction) throw new Error('Finish capture or preview before trying another take.');
    const clipIds = new Set(expected.map(clip => clip.id)), takeIds = new Set(expected.map(clip => clip.cameraTakeId));
    const project = { ...state.project, clips: state.project.clips!.filter(value => !clipIds.has(value.id)),
      cameraTakes: state.project.cameraTakes?.filter(take => !takeIds.has(take.id)) };
    if (takeIds.has(project.selectedCameraTakeId)) delete project.selectedCameraTakeId;
    commit(validateProject(project), 'Phone take removed. Undo is available.');
    emit({ objectId: expectedClip.objectId, time: expectedClip.start, selectedClip: null, editingClip: null });
  },
  removeObject: (objectId = state.objectId) => {
    if (shotSession && objectId === CAMERA_ID) { emit({ status: 'Keep the shot output camera. You can reposition it or choose another camera in the main edit.' }); return; }
    let project = state.project;
    for (const camera of sceneCameras(project)) if (camera.cameraLock?.targetId === objectId) {
      const effective = cameraPoseAt(project, state.time, camera.id)!;
      project = withCameraTransform(withCameraLock(project, camera.id, undefined), camera.id, 'rotation', effective.rotation);
      project = withCameraTransform(project, camera.id, 'position', effective.position);
    }
    project = { ...project, objects: project.objects.filter(o => o.id !== objectId), cameras: project.cameras?.filter(camera => camera.id !== objectId), tracks: project.tracks.filter(t => t.objectId !== objectId), clips: project.clips?.filter(clip => clip.objectId !== objectId), velocities: project.velocities?.filter(track => track.objectId !== objectId) };
    if (objectId === CAMERA_ID) delete project.camera;
    commit(project, 'Object deleted. Undo is available.');
    emit({ objectId: primaryTarget(state.project), selected: 'model', selectionActive: false });
  },
  remove: () => studio.removeObject(HUMANOID_ID),
  add: () => {
    const existing = state.project.objects.find(o => o.id === HUMANOID_ID);
    if (existing) { commit({ ...state.project, objects: state.project.objects.map(o => o.id === HUMANOID_ID ? { ...o, hidden: false } : o) }); studio.selectObject(HUMANOID_ID); }
    else studio.spawn(makeObject('humanoid'));
  },
  addBox: () => studio.spawn(makeObject('box', state.project.objects.filter(o => o.kind === 'box').length)),
  spawn: (object: SceneObject) => {
    const project = validateProject({ ...state.project, objects: [...state.project.objects, object] });
    commit(project, `${object.name} added. It starts static.`); studio.selectObject(object.id);
  },
  object: (patch: Partial<Pick<SceneObject, 'name' | 'dimensions' | 'referenceAssetIds' | 'appearance' | 'modelAssetId'>>) => {
    commit(validateProject({ ...state.project, objects: state.project.objects.map(o => o.id === state.objectId ? { ...o, ...patch } : o) }), 'Object updated.');
  },
  applyProposal: (proposal: Proposal) => {
    const project = applyProposal(state.project, proposal);
    const previous = state.project;
    commit(project, 'AI suggestion applied. Undo is available.');
    if (proposal.content.kind === 'object') studio.selectObject(project.objects.at(-1)!.id);
    studio.notifySceneApplied(previous);
  },
  generation: (generation: Generation) => { hasDraft = true; emit({ project: { ...state.project, generation } }); flushPersistence(); },
  videoInstructions: (instructions: string) => {
    const generation = state.project.generation;
    if (!generation || generation.instructions === instructions) return;
    emit({ project: { ...state.project, generation: { ...generation, instructions } } });
    persist();
  },
  rename: (name: string) => commit({ ...state.project, name: name.slice(0, 120) || 'Untitled take' }),
  duration: (duration: number) => {
    if (shotSession && duration < (shotSession.project.shots?.find(shot => shot.id === shotSession!.shotId)?.sourceEnd ?? 0)) { emit({ status: 'Trim the shot in the main edit before shortening its source.' }); return; }
    if (state.project.shots?.length) { emit({ status: 'Trim or add shots to change the main edit duration.' }); return; }
    if (!Number.isFinite(duration) || duration < 2 || duration > MAX_COMPOSITION_DURATION || duration === state.project.duration) return;
    const highest = Math.max(0, ...state.project.tracks.flatMap(t => t.keys.map(k => k.time)), ...state.project.clips?.map(clip => clip.start + clip.duration) ?? [], ...state.project.velocities?.flatMap(track => [track.duration ?? 0, ...track.keys.map(key => key.time)]) ?? []);
    if (duration < highest) { emit({ status: `Move or delete keys after ${duration}s before shortening the timeline.` }); return; }
    commit({ ...state.project, duration, velocities: state.project.velocities?.map(track => ({ ...track, duration: track.duration ?? state.project.duration })) }); emit({ time: Math.min(state.time, duration) });
  },
  import: (raw: string) => { const project = parseProject(raw); commit(project, 'Scene loaded.'); emit({ time: 0, positionMode: 'global', objectId: primaryTarget(project), selectionActive: false, selected: 'model', channel: 'position', mode: 'translate' }); },
  undo: () => {
    if (state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) { emit({ status: 'Finish or resume the workflow request before undoing changes.' }); return; }
    const snapshot = past.pop(); if (!snapshot) return; const project = restoreHistory(snapshot);
    invalidateApplicationNotice();
    future.push(state.project);
    arrangingShots = true;
    try { emit({ project, preview: null, playing: false, time: Math.min(state.time, project.duration), selectedKey: null, selectedVelocityKey: null, sceneApplication: null, undoCount: past.length, redoCount: future.length, status: 'Change undone.' }); } finally { arrangingShots = false; }
    persist();
  },
  redo: () => {
    if (state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) { emit({ status: 'Finish or resume the workflow request before redoing changes.' }); return; }
    const snapshot = future.pop(); if (!snapshot) return; const project = restoreHistory(snapshot);
    invalidateApplicationNotice();
    past.push(state.project);
    arrangingShots = true;
    try { emit({ project, preview: null, playing: false, time: Math.min(state.time, project.duration), selectedKey: null, selectedVelocityKey: null, sceneApplication: null, undoCount: past.length, redoCount: future.length, status: 'Change restored.' }); } finally { arrangingShots = false; }
    persist();
  },
};
const selectState = (value: EditorState) => value;
export function useStudio<T = EditorState>(selector: (value: EditorState) => T = selectState as (value: EditorState) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const committed = useRef<{ value: T } | undefined>(undefined);
  const snapshot = useMemo(() => selectorSnapshot(studio.get, selector, equal, () => committed.current), [selector, equal]);
  const value = useSyncExternalStore(studio.subscribe, snapshot);
  useEffect(() => { committed.current = { value }; }, [value]);
  return value;
}

/** Subscribe to the fields a panel displays without subscribing to the animation clock. */
export function useStudioFields<K extends keyof EditorState>(...keys: K[]): Pick<EditorState, K> {
  return useStudio(value => {
    const selected = {} as Pick<EditorState, K>;
    for (const key of keys) selected[key] = value[key];
    return selected;
  }, shallowEqual);
}
