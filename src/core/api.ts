import type { SavedSet } from './sets';
import { projectDocument } from './projectDocument';
import type { VideoResolution, VideoModelId, VideoCostEstimate } from './videoModels';
import type { ObjectJob, ObjectJobInput } from './objectGeneration';
import type { CharacterJob, CharacterJobInput } from './characterGeneration';
import type { Environment, EnvironmentMeshJob, EnvironmentJob, EnvironmentRequest } from './environment';
import type { SceneKnowledge, SceneFact, SceneVideoUpload } from './sceneKnowledge';
import type { MotionPromptContext, PromptTarget, RefinedPrompt } from './outputPrompts';
import type { AnimationAsset, ImageRequest, Project, SceneObject } from './project';
import type { ObjectSpec } from './proposals';
import type { ProjectPreview } from './projectPreview';
import type { ReferenceScenePlan } from './referenceScene';
import type { DirectorDecision, DirectorExecution, DirectorInput, DirectorProposal, DirectorTurn } from './director';
import type { DirectorAgentProject, DirectorMemory } from './directorAgent';
export interface Asset { id: string; mimeType: string; size: number; role: 'reference' | 'scene-video' | 'guide' | 'output' | 'skybox' | 'model' | 'character' | 'texture' | 'environment' | 'collider' | 'environment-mesh'; createdAt: string; duration?: number; width?: number; height?: number; firstFrameAssetId?: string; lastFrameAssetId?: string }
export interface Job { id: string; projectId: string; status: 'preparing' | 'queued' | 'running' | 'completed' | 'failed'; mode: 'live'; guideAssetId: string; referenceAssetIds: string[]; prompt: string; duration: number; resolution: VideoResolution; aspectRatio?: '16:9' | '9:16'; videoModel?: VideoModelId; costEstimate?: VideoCostEstimate; createdAt: string; submittedAt?: string; runningAt?: string; providerCompletedAt?: string; finishedAt?: string; lastCheckedAt?: string; queuePosition?: number; outputAssetId?: string; error?: string; requestId?: string }
export interface SavedObject { id: string; object: ObjectSpec; createdAt: string }
export interface ImageJob extends ImageRequest { projectId: string; status: 'running' | 'completed' | 'failed'; createdAt: string; assetId?: string; assetIds?: string[]; imagePairs?: Record<string, string>; error?: string }
export interface MotionJob { id: string; projectId: string; objectId?: string; status: 'running' | 'completed' | 'failed'; createdAt: string; prompt: string; duration: number; model: 'fal-ai/hunyuan-motion'; baseSignature: string; animation?: AnimationAsset; error?: string }
export interface Capabilities { environments?: boolean; characters?: boolean; stableFast3d?: boolean; gemini: boolean; fal: boolean; hunyuanMotion: boolean; director: boolean; directorVoice: boolean; videoExport: boolean }
export interface ProjectSummary { id: string; name: string; updatedAt: string; duration: number; objectCount: number; hasMotion: boolean; preview?: ProjectPreview }
export const assetUrl = (id: string, download = false) => `/api/assets/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`;
export class ApiError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, { ...init, signal: init.signal ?? AbortSignal.timeout(180_000) });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, body?.error?.code ?? 'REQUEST_FAILED', body?.error?.message ?? `Request failed (${response.status}). Check the server connection.`);
  return body as T;
}
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const projectSaves = new Map<string, Promise<Project>>();
function saveProject(project: Project) {
  project = projectDocument(project);
  // Serialize writes from generation, reference tools and normal saves so an
  // older in-flight PUT cannot overwrite the scene saved before navigation.
  const id = project.id, init = { ...json(project), method: 'PUT' };
  const previous = projectSaves.get(id) ?? Promise.resolve();
  const saving = previous.catch(() => {}).then(() => request<Project>(`/projects/${id}`, init));
  projectSaves.set(id, saving);
  const cleanup = () => { if (projectSaves.get(id) === saving) projectSaves.delete(id); };
  void saving.then(cleanup, cleanup);
  return saving;
}
export const api = {
  assembleWorkflowVideo: (input: { assetIds: string[]; fps: 24 | 30; aspectRatio: '16:9' | '9:16'; quality?: 'standard' | 'high'; format?: 'mp4' | 'webm'; trimDurations?: number[] }, signal?: AbortSignal) => request<Asset>('/workflow/assemble', { ...json(input), signal }),
  importSceneFile: (file: File) => request<Project>('/scene-files/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }),
  exportSceneFile: async (project: Project) => {
    project = projectDocument(project);
    const response = await fetch('/api/scene-files/export', { ...json(project), signal: AbortSignal.timeout(180_000) });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new ApiError(response.status, body?.error?.code ?? 'REQUEST_FAILED', body?.error?.message ?? 'Could not save the scene file.');
    }
    return response.blob();
  },
  analyzeSceneKnowledge: (knowledge: SceneKnowledge, signal?: AbortSignal) => request<SceneFact[]>('/scene-knowledge/analyze', { ...json({ knowledge }), signal }),
  createReferenceScene: (assetId: string, description = '') => request<ReferenceScenePlan>('/scene-references', json({ assetId, description })),
  uploadSceneVideo: (file: Blob) => request<SceneVideoUpload>('/scene-knowledge/video', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file }),
  uploadMotionVideo: (file: Blob) => request<Asset>('/motion-reference', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file }),
  importEnvironment: (file: File, signal?: AbortSignal) => request<Environment>(`/environment-imports?filename=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal }),
  importMeshEnvironment: (file: File, signal?: AbortSignal) => request<Environment>(`/environments/mesh/import?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'model/gltf-binary' }, body: file, signal }),
  createEnvironmentJob: (id: string, projectId: string, input: EnvironmentRequest) => request<EnvironmentJob>('/environment-jobs', json({ id, projectId, ...input })),
  environmentJob: (id: string, signal?: AbortSignal) => request<EnvironmentJob>(`/environment-jobs/${encodeURIComponent(id)}`, { signal }),
  environmentJobStatus: (id: string, signal?: AbortSignal) => request<EnvironmentJob>(`/environment-jobs/${encodeURIComponent(id)}/status`, { signal }),
  sets: () => request<SavedSet[]>('/sets'),
  saveSet: (name: string, project: Project) => request<SavedSet>('/sets', json({ name, project })),
  shotFromSet: (id: string) => request<Project>(`/sets/${encodeURIComponent(id)}/shots`, json({})),
  createEnvironmentMeshJob: (project: Project) => request<EnvironmentMeshJob>('/environment-mesh-jobs', json({ project })),
  environmentMeshJob: (worldId: string, signal?: AbortSignal) => request<EnvironmentMeshJob>(`/environment-mesh-jobs/${encodeURIComponent(worldId)}`, { signal }),
  createCharacterJob: (input: CharacterJobInput) => request<CharacterJob>('/character-jobs', json(input)),
  resumeCharacterJob: (id: string) => request<CharacterJob>(`/character-jobs/${encodeURIComponent(id)}/resume`, json({})),
  characterJobs: (projectId: string) => request<CharacterJob[]>(`/character-jobs?projectId=${encodeURIComponent(projectId)}`),
  createObjectJob: (input: ObjectJobInput) => request<ObjectJob>('/object-jobs', json(input)),
  objectJob: (id: string) => request<ObjectJob>(`/object-jobs/${encodeURIComponent(id)}`),
  objectJobs: (projectId: string) => request<ObjectJob[]>(`/object-jobs?projectId=${encodeURIComponent(projectId)}`),
  capabilities: () => request<Capabilities>('/capabilities'),
  directorTurn: (input: DirectorInput, signal?: AbortSignal) => request<DirectorTurn>('/director/turns', { ...json(input), signal }),
  directorAgentProject: (id: string, signal?: AbortSignal) => request<DirectorAgentProject>(`/director/projects/${encodeURIComponent(id)}`, { signal }),
  directorRemember: (id: string, body: { id?: string; text: string; kind: DirectorMemory['kind']; locked: boolean }, signal?: AbortSignal) => request<DirectorAgentProject>(`/director/projects/${encodeURIComponent(id)}/memories`, { ...json(body), signal }),
  directorForget: (id: string, memoryId: string, signal?: AbortSignal) => request<DirectorAgentProject>(`/director/projects/${encodeURIComponent(id)}/memories/${encodeURIComponent(memoryId)}`, { method: 'DELETE', signal }),
  directorTakeFeedback: (id: string, takeId: string, body: { rating?: number; feedback?: string }, signal?: AbortSignal) => request<DirectorAgentProject>(`/director/projects/${encodeURIComponent(id)}/takes/${encodeURIComponent(takeId)}`, { ...json(body), method: 'PATCH', signal }),
  directorClearConversation: (id: string) => request<DirectorAgentProject>(`/director/projects/${encodeURIComponent(id)}/conversation`, { method: 'DELETE' }),
  directorAssessTake: (id: string, takeId: string, input: DirectorInput, signature: string, signal?: AbortSignal) => request<DirectorTurn>(`/director/projects/${encodeURIComponent(id)}/takes/${encodeURIComponent(takeId)}/assessment`, { ...json({ input, signature }), signal }),
  directorDecision: (proposal: DirectorProposal, decision: DirectorDecision, project: Project) => request<DirectorExecution>(`/director/proposals/${proposal.id}/decision`, json({ sessionId: proposal.sessionId, revision: proposal.revision, decision, project })),
  directorExecution: (id: string) => request<DirectorExecution>(`/director/executions/${id}`),
  upload: (blob: Blob, role: 'reference' | 'guide' | 'skybox' | 'texture', duration?: number, render?: { fps: 24 | 30; aspectRatio: '16:9' | '9:16'; resolution?: '720p' | '1080p' }) => request<Asset>(`/assets?role=${role}${duration ? `&duration=${duration}` : ''}${render ? `&fps=${render.fps}&aspectRatio=${encodeURIComponent(render.aspectRatio)}&resolution=${render.resolution ?? '720p'}` : ''}`, { method: 'POST', headers: { 'Content-Type': role === 'skybox' ? 'application/octet-stream' : blob.type }, body: blob }),
  saveProject,
  projects: () => request<ProjectSummary[]>('/projects'),
  project: (id: string) => request<Project>(`/projects/${id}`),
  deleteProject: (id: string) => request<void>(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveObject: (object: ObjectSpec | SceneObject) => request<SavedObject>('/objects', json({ name: object.name, kind: object.kind, dimensions: object.dimensions, scale: object.scale, referenceAssetIds: object.referenceAssetIds, appearance: object.appearance, geometry: object.geometry, modelAssetId: object.modelAssetId })),
  objects: () => request<SavedObject[]>('/objects'),
  generate: (project: Project, prompt: string, id: string) => request<Job>('/jobs', json({ project, prompt, id, mode: 'live' })),
  job: (id: string) => request<Job>(`/jobs/${id}`),
  guideFrame: (id: string, frame: 'first' | 'last' = 'first') => request<Asset>(`/assets/${id}/${frame}-frame`),
  refinePrompt: (project: Project, target: PromptTarget, prompt: string, previous?: string, signal?: AbortSignal) => request<RefinedPrompt>('/output-prompts', { ...json({ project, target, prompt, previous }), signal }),
  refineMotionPrompt: (project: Project, prompt: string, motion: MotionPromptContext, signal?: AbortSignal) => request<RefinedPrompt>('/output-prompts', { ...json({ project, target: 'motion', prompt, motion }), signal }),
  generateImage: (projectId: string, imageRequest: ImageRequest) => request<ImageJob>('/image-jobs', json({ projectId, ...imageRequest })),
  imageJob: (id: string) => request<ImageJob>(`/image-jobs/${id}`),
  generateMotion: (project: Project, prompt: string, duration: number, id: string, signal?: AbortSignal, objectId?: string) => request<MotionJob>('/motion-jobs', { ...json({ project, prompt, duration, id, objectId }), ...(signal ? { signal } : {}) }),
  motionJob: (id: string) => request<MotionJob>(`/motion-jobs/${id}`),
};
