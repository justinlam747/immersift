import { useSyncExternalStore } from 'react';
import { api, ApiError, type Job } from './api';
import { uid, type Generation, type Project } from './project';
import { sceneSignature } from './proposals';
import { studio } from './store';
import { exportGuide, guideViewSignature } from '../scene/guideExport';

export type OutputStage = 'loading' | 'rendering' | 'encoding' | 'uploading' | 'submitting' | 'queued' | 'processing' | 'downloading' | 'ready' | 'failed';
export interface OutputSession {
  id: string;
  project: Project;
  mode: 'generate' | 'prepare';
  stage: OutputStage;
  startedAt: string;
  stageStartedAt: string;
  finishedAt?: string;
  stages: Partial<Record<OutputStage, { startedAt: string; finishedAt?: string }>>;
  completed?: number;
  total?: number;
  job?: Job;
  previousJob?: Job;
  submitted?: boolean;
  missing?: boolean;
  lastSuccessfulCheck?: string;
  error?: string;
  monitor?: { minimized: boolean; dismissed: boolean };
}

const storageKey = 'immersift-output-session-v1';
const listeners = new Set<() => void>();
let session: OutputSession | null = readSession();
let polling: ReturnType<typeof setTimeout> | undefined;
let initialized = false, working = false;

function readSession(): OutputSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as OutputSession | null;
    return value?.id && value.project?.id && value.startedAt && value.stages ? value : null;
  } catch { return null; }
}
function update(next: OutputSession | null, persist = true) {
  session = next;
  if (persist) try { next ? localStorage.setItem(storageKey, JSON.stringify(next)) : localStorage.removeItem(storageKey); } catch { /* The saved project also retains the request ID. */ }
  listeners.forEach(listener => listener());
}
function patch(value: Partial<OutputSession>) { if (session) update({ ...session, ...value }); }
export function setOutputMonitorPreferences(value: Partial<NonNullable<OutputSession['monitor']>>) {
  if (session) patch({ monitor: { minimized: false, dismissed: false, ...session.monitor, ...value } });
}
function stage(next: OutputStage, value: Partial<OutputSession> = {}) {
  if (!session) return;
  const at = new Date().toISOString(), previous = session.stage;
  const stages = { ...session.stages };
  if (previous !== next) {
    stages[previous] = { startedAt: stages[previous]?.startedAt ?? session.stageStartedAt, finishedAt: at };
    stages[next] = { startedAt: at };
  }
  update({ ...session, ...value, stage: next, stageStartedAt: previous === next ? session.stageStartedAt : at, stages,
    ...(['ready', 'failed'].includes(next) ? { finishedAt: at } : {}) }, previous !== next || next !== 'rendering');
}
export function outputPending(value: OutputSession | null) { return !!value && !['ready', 'failed'].includes(value.stage); }
export function useOutputSession() { return useSyncExternalStore(callback => { listeners.add(callback); return () => { listeners.delete(callback); }; }, () => session); }

/** Re-check the active scene after fetching and after saving, as project navigation and editing remain available. */
async function updateGeneration(projectId: string, transform: (project: Project) => Generation | undefined) {
  let latest = studio.get().project;
  if (latest.id !== projectId) {
    const saved = await api.project(projectId), current = studio.get().project;
    latest = current.id === projectId ? current : saved;
  }
  for (;;) {
    const generation = transform(latest);
    if (!generation) return;
    let merged: Project = { ...latest, generation };
    if (studio.get().project === latest) {
      studio.generation(generation);
      merged = studio.get().project;
    }
    await api.saveProject(merged);
    const current = studio.get().project;
    if (current.id !== projectId || current === merged) return;
    latest = current;
  }
}
/** Output metadata is merged into the latest scene; the frozen export never replaces live edits. */
async function saveGeneration(projectId: string, generation: Generation) {
  await updateGeneration(projectId, latest => {
    const next = { ...latest.generation, ...generation };
    if (latest.generation?.guideAssetId !== generation.guideAssetId && !generation.baselineAssetId) delete next.baselineAssetId;
    return next;
  });
}
async function clearUnsubmittedRequest(projectId: string, id: string) {
  await updateGeneration(projectId, latest => {
    if (latest.generation?.jobId !== id) return;
    const { jobId: _jobId, ...generation } = latest.generation;
    return generation;
  });
}
function jobStage(job: Job): OutputStage {
  if (job.status === 'completed') return 'ready';
  if (job.status === 'failed') return 'failed';
  if (job.providerCompletedAt) return 'downloading';
  return job.status === 'queued' ? 'queued' : job.status === 'running' ? 'processing' : 'submitting';
}
async function poll(id: string) {
  if (!session || session.id !== id) return;
  clearTimeout(polling);
  try {
    const job = await api.job(id);
    if (session?.id !== id) return;
    const checkedAt = new Date().toISOString();
    stage(jobStage(job), { job, missing: false, error: job.error, lastSuccessfulCheck: checkedAt,
      ...(!session.stages.loading ? { startedAt: job.createdAt } : {}) });
    if (job.status === 'completed' && job.outputAssetId && session.project.generation) {
      const generation = { ...session.project.generation, jobId: id, outputAssetId: job.outputAssetId, outputGuideAssetId: job.guideAssetId };
      patch({ project: { ...session.project, generation } });
      await updateGeneration(job.projectId, latest => {
        if (latest.generation?.jobId !== id) return;
        return { ...latest.generation, outputAssetId: job.outputAssetId, outputGuideAssetId: job.guideAssetId };
      }).catch(error => { if (session?.id === id) patch({ error: `Video ready. Project update failed: ${error.message}` }); });
    }
    if (!['completed', 'failed'].includes(job.status)) polling = setTimeout(() => void poll(id), 3000);
  } catch (error) {
    if (session?.id !== id) return;
    patch({ missing: error instanceof ApiError && error.status === 404,
      error: error instanceof ApiError && error.status === 404 ? 'Submission has not been confirmed. Keep this request ID while checks continue.' : (error as Error).message });
    polling = setTimeout(() => void poll(id), 5000);
  }
}
export function initializeOutputSession() {
  if (initialized) return;
  initialized = true;
  if (!session || !outputPending(session)) return;
  if (session.submitted) void poll(session.id);
  else stage('failed', { error: 'Preparation was interrupted. Generate again to save a fresh composition; no video request was submitted.' });
}
export function watchOutputProject(project: Project) {
  initializeOutputSession();
  const id = project.generation?.jobId;
  if (!id || outputPending(session) || session?.id === id) return;
  clearTimeout(polling);
  const at = new Date().toISOString();
  update({ id, project: structuredClone(project), mode: 'generate', stage: 'submitting', startedAt: at, stageStartedAt: at,
    stages: { submitting: { startedAt: at } }, submitted: true });
  void poll(id);
}

/** Persist before dispatch. Ambiguous failures retain the exact saved payload and ID. */
async function submitSavedRequest(value: OutputSession) {
  const generation = value.project.generation;
  if (!generation) throw new Error('Prepare a motion guide before submitting this request.');
  stage('submitting', { submitted: false, missing: false, error: undefined });
  try {
    await saveGeneration(value.project.id, generation);
  } catch (error) {
    stage('failed', { error: `Composition could not be saved: ${(error as Error).message}. No video request was submitted.` });
    await clearUnsubmittedRequest(value.project.id, value.id).catch(() => {});
    return;
  }
  patch({ submitted: true });
  try {
    const job = await api.generate(value.project, generation.instructions ?? '', value.id);
    if (session?.id === value.id) stage(jobStage(job), { job, missing: false, error: undefined });
  } catch (error) {
    const rejected = error instanceof ApiError && (error.status >= 400 && error.status < 500 && error.status !== 409 || ['FAL_NOT_CONFIGURED', 'GEMINI_NOT_CONFIGURED'].includes(error.code));
    if (rejected) {
      stage('failed', { submitted: false, error: `${(error as Error).message} No video request was submitted.` });
      await clearUnsubmittedRequest(value.project.id, value.id).catch(() => {});
      return;
    }
    patch({ error: (error as Error).message });
  }
  if (outputPending(session)) void poll(value.id);
}
export async function retryOutputSubmission() {
  if (working || !session?.missing || !session.project.generation || session.project.generation.sourceSignature !== sceneSignature(session.project)) return;
  working = true;
  clearTimeout(polling);
  try { await submitSavedRequest(session); } finally { working = false; }
}
export function canRetryOutput(value: OutputSession | null) { return !!value?.missing && !!value.project.generation && value.project.generation.sourceSignature === sceneSignature(value.project); }

export async function startOutput(project: Project, mode: 'generate' | 'prepare', settings: Partial<Generation> = {}) {
  initializeOutputSession();
  if (working || outputPending(session)) return;
  working = true; clearTimeout(polling);
  const frozen = structuredClone(project), at = new Date().toISOString(), id = uid();
  const previousJob = [session?.job, session?.previousJob].find(job => !!job && (job.id === frozen.generation?.jobId || !!frozen.generation?.outputAssetId && job.outputAssetId === frozen.generation.outputAssetId));
  update({ id, project: frozen, mode, stage: 'loading', startedAt: at, stageStartedAt: at, stages: { loading: { startedAt: at } }, previousJob });
  try {
    const view = guideViewSignature();
    const reusable = mode !== 'prepare' && frozen.generation?.sourceSignature === sceneSignature(frozen) && (view === undefined || frozen.generation.guideViewSignature === view);
    let generation = frozen.generation ? { ...frozen.generation, ...settings } : undefined;
    if (!reusable) {
      let renderedProgressAt = 0;
      const result = await exportGuide({ project: frozen, onProgress: progress => {
        if (session?.id !== id) return;
        if (progress.stage === 'rendering') {
          const now = performance.now();
          if (session.stage === 'rendering' && progress.completed !== progress.total && now - renderedProgressAt < 100) return;
          renderedProgressAt = now;
        }
        stage(progress.stage, { completed: progress.completed, total: progress.total });
      } });
      stage('uploading', { completed: undefined, total: undefined });
      const asset = await api.upload(result.blob, 'guide', frozen.duration);
      // Existing image pairs retain their gallery entries, but cannot anchor a different scene.
      const { baselineAssetId: _baseline, ...retained } = frozen.generation ?? {};
      generation = { ...retained, ...settings, guideAssetId: asset.id, sourceSignature: sceneSignature(frozen), guideViewSignature: result.viewSignature };
    }
    if (!generation) throw new Error('The motion guide could not be prepared.');
    if (frozen.generation?.outputAssetId && !generation.outputGuideAssetId) {
      generation = { ...generation, outputGuideAssetId: frozen.generation.outputGuideAssetId ?? frozen.generation.guideAssetId };
    }
    if (mode === 'generate') generation = { ...generation, jobId: id };
    const snapshot = { ...frozen, generation };
    patch({ project: snapshot });
    if (mode === 'prepare') {
      await saveGeneration(frozen.id, generation);
      stage('ready');
    } else await submitSavedRequest(session!);
  } catch (error) {
    if (session?.id === id) stage('failed', { error: `${(error as Error).message}${!session.submitted ? ' No video request was submitted.' : ''}` });
  } finally { working = false; }
}
