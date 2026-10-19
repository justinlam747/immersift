import { useEffect, useSyncExternalStore } from 'react';
import { api, ApiError } from './api';
import { uid } from './project';
import { studio, useStudioFields } from './store';
import { directorSession } from './directorSession';
import { canConditionScene, canConnectSceneNodes, canConnectSceneInput, sceneGraph, sceneInputs, sceneAnalysisSignature, sceneEnvironmentRequest, sceneGenerationPending, sceneJobMatchesRun, sceneKnowledgeSignature, seedSceneKnowledge, type SceneFact, type SceneKnowledge, type SceneSource, type SceneNodeKind } from './sceneKnowledge';
import type { EnvironmentJob } from './environment';
import { refinedScenePromptSchema } from './outputPrompts';
import { referenceScenePlanSchema } from './referenceScene';

type Work = 'upload' | 'analyze' | 'generate' | 'optimize' | 'reference';
interface SessionState { busy: Work | null; error: string; status: string }
let state: SessionState = { busy: null, error: '', status: '' };
let projectId = studio.get().project.id;
let seed: { projectId: string; environmentId?: string; knowledge: SceneKnowledge } | undefined;
let revision = 0;
let polling: ReturnType<typeof setTimeout> | undefined;
let active = false;
const consumers = new Set<symbol>();
let savedProject: ReturnType<typeof studio.get>['project'] | undefined;
let pendingReferenceSave: { projectId: string; sourceId: string; workflowNodeId?: string; objectIds: string[] } | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getState = () => state;
function notify(patch: Partial<SessionState>) { state = { ...state, ...patch }; listeners.forEach(listener => listener()); }
function currentKnowledge() {
  const project = studio.get().project;
  if (project.sceneKnowledge) return project.sceneKnowledge;
  if (seed?.projectId !== project.id || seed.environmentId !== project.environment?.assetId) seed = { projectId: project.id, environmentId: project.environment?.assetId, knowledge: seedSceneKnowledge(project.environment, project.id) };
  return seed.knowledge;
}
const unsubscribeStudio = studio.subscribe(() => {
  if (studio.get().project.id === projectId) return;
  projectId = studio.get().project.id; revision++; clearTimeout(polling);
  notify({ busy: null, error: '', status: '' });
});
function write(knowledge: SceneKnowledge) { studio.setSceneKnowledge(knowledge); }
function sameProject(id: string, token: number) { return studio.get().project.id === id && revision === token; }
async function work(kind: Work, action: (id: string, token: number) => Promise<void>) {
  if (state.busy) return;
  clearTimeout(polling);
  const id = studio.get().project.id, token = ++revision;
  notify({ busy: kind, error: '', status: '' });
  try { await action(id, token); }
  catch (error) { if (sameProject(id, token)) notify({ error: (error as Error).message }); }
  finally { if (sameProject(id, token)) { notify({ busy: null }); watch(); } }
}
async function save(id: string) {
  const project = studio.get().project;
  if (project.id !== id) return;
  studio.persistNow();
  if (project === savedProject) return;
  await api.saveProject(project);
  savedProject = project;
}
function watch() {
  clearTimeout(polling);
  const run = currentKnowledge().run;
  if (active && !state.error && run && run.job?.status !== 'completed' && run.job?.status !== 'failed') polling = setTimeout(() => { void sceneKnowledgeSession.refresh(); }, 1800);
}
async function receive(job: EnvironmentJob, id: string, token: number) {
  if (!sameProject(id, token)) return;
  const knowledge = currentKnowledge(), run = knowledge.run;
  if (!run || !sceneJobMatchesRun(job, run) || job.projectId !== id) throw new Error('The returned scene does not match this saved request.');
  const next: SceneKnowledge = { ...knowledge, run: { ...run, job } };
  write(next);
  if (job.status === 'completed' && job.environment && !run.applied) {
    studio.applyKnowledgeEnvironment({ ...next, run: { ...next.run!, applied: true } }, job.environment);
    notify({ status: 'Scene ready. Open Scene Editor to explore and record.' });
  } else if (job.status === 'failed') notify({ error: job.error || 'World Labs could not finish this scene.' });
  else notify({ status: job.status === 'completed' ? 'Scene ready.' : 'World Labs is generating your scene.' });
  await save(id);
}

export const sceneKnowledgeSession = {
  get: getState,
  addNode(kind: SceneNodeKind, position: { x: number; y: number }) {
    const knowledge = currentKnowledge(), graph = sceneGraph(knowledge);
    if (!graph.nodes.includes(kind)) this.update({ graph: { ...graph, nodes: [...graph.nodes, kind] }, layout: { ...knowledge.layout, [kind]: position } });
  },
  removeNode(id: string) {
    if (id.startsWith('source-')) { this.removeSource(id.slice(7)); return; }
    const knowledge = currentKnowledge(), graph = sceneGraph(knowledge);
    const { [id]: _removed, ...layout } = knowledge.layout;
    this.update({ graph: { nodes: graph.nodes.filter(node => node !== id), edges: graph.edges.filter(edge => edge.source !== id && edge.target !== id) }, layout });
  },
  connect(source: string, target: string) {
    const knowledge = currentKnowledge(), graph = sceneGraph(knowledge);
    if (!canConnectSceneNodes(source, target) || !graph.nodes.includes(source) || !graph.nodes.includes(target)) return;
    if (!canConnectSceneInput(knowledge, source, target)) { notify({ error: 'Product and style references connect to Scene understanding. Use composition views for World Labs.' }); return; }
    if (!graph.edges.some(edge => edge.source === source && edge.target === target)) this.update({ graph: { ...graph, edges: [...graph.edges, { source, target }] } });
  },
  disconnect(source: string, target: string) {
    const graph = sceneGraph(currentKnowledge());
    this.update({ graph: { ...graph, edges: graph.edges.filter(edge => edge.source !== source || edge.target !== target) } });
  },
  update(patch: Partial<SceneKnowledge>) {
    try { write({ ...currentKnowledge(), ...patch }); notify({ error: '' }); }
    catch (error) { notify({ error: (error as Error).message }); }
  },
  updateSource(id: string, patch: Partial<SceneSource>) {
    const knowledge = currentKnowledge();
    const sources = knowledge.sources.map(source => source.id === id ? { ...source, ...patch, label: patch.label === '' ? 'Reference' : patch.label ?? source.label } : source);
    const anchor = sources.find(source => source.id === knowledge.anchorSourceId && canConditionScene(source));
    const graph = sceneGraph(knowledge);
    this.update({ sources, graph: { ...graph, edges: patch.role && patch.role !== 'composition' ? graph.edges.filter(edge => edge.source !== `source-${id}` || edge.target !== 'request') : graph.edges }, anchorSourceId: anchor?.id ?? sources.find(canConditionScene)?.id });
  },
  removeSource(id: string) {
    const knowledge = currentKnowledge(), sources = knowledge.sources.filter(source => source.id !== id);
    const { [`source-${id}`]: _removed, ...layout } = knowledge.layout;
    const graph = sceneGraph(knowledge), nodeId = `source-${id}`;
    this.update({ sources, layout, graph: { nodes: graph.nodes.filter(node => node !== nodeId), edges: graph.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId) }, facts: knowledge.facts.filter(fact => fact.locked || !fact.sourceIds.includes(id) || fact.sourceIds.some(sourceId => sourceId !== id)).map(fact => ({ ...fact, sourceIds: fact.sourceIds.filter(sourceId => sourceId !== id) })),
      anchorSourceId: knowledge.anchorSourceId === id ? sources.find(canConditionScene)?.id : knowledge.anchorSourceId });
  },
  updateFact(id: string, patch: Partial<SceneFact>) {
    this.update({ facts: currentKnowledge().facts.map(fact => fact.id === id ? { ...fact, ...patch, ...(patch.text !== undefined ? { locked: true } : {}) } : fact) });
  },
  addFact() { const knowledge = currentKnowledge(); if (knowledge.facts.length < 32) this.update({ facts: [...knowledge.facts, { id: uid(), text: '', sourceIds: [], certainty: 'observed', locked: true }] }); },
  removeFact(id: string) { this.update({ facts: currentKnowledge().facts.filter(fact => fact.id !== id) }); },
  moveNode(id: string, position: { x: number; y: number }) { this.update({ layout: { ...currentKnowledge().layout, [id]: position } }); },
  addSources(files: File[], position = { x: 0, y: 0 }) {
    return work('upload', async (id, token) => {
      if (currentKnowledge().sources.length + files.length > 16) throw new Error('Add up to 16 references to this scene.');
      if (files.some(file => !['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'].includes(file.type))) throw new Error('Choose PNG, JPEG, WebP, MP4, WebM or MOV files.');
      if (files.some(file => file.size > (file.type.startsWith('video/') ? 50_000_000 : 30_000_000))) throw new Error('Images must be under 30 MB and videos under 50 MB.');
      const uploaded = await Promise.all(files.map(async file => {
        if (file.type.startsWith('video/')) { const result = await api.uploadSceneVideo(file); return { id: uid(), assetId: result.asset.id, kind: 'video' as const, frames: result.frames, label: file.name.slice(0, 255), role: 'composition' as const, enabled: true }; }
        const asset = await api.upload(file, 'reference'); return { id: uid(), assetId: asset.id, kind: 'image' as const, label: file.name.slice(0, 255), role: 'composition' as const, enabled: true };
      }));
      if (!sameProject(id, token)) return;
      const knowledge = currentKnowledge();
      const unique = uploaded.filter(source => !knowledge.sources.some(existing => existing.assetId === source.assetId));
      const graph = sceneGraph(knowledge), layout = { ...knowledge.layout };
      unique.forEach((source, index) => { layout[`source-${source.id}`] = { x: position.x + index * 340, y: position.y }; });
      write({ ...knowledge, sources: [...knowledge.sources, ...unique], graph: { ...graph, nodes: [...graph.nodes, ...unique.map(source => `source-${source.id}`)] }, layout, anchorSourceId: knowledge.anchorSourceId ?? unique[0]?.id });
      await save(id); if (sameProject(id, token)) notify({ status: 'References saved. Analyze them to build scene knowledge.' });
    });
  },
  async createReferenceScene(sourceId: string, workflowNodeId?: string) {
    let created = false;
    await work('reference', async (id, token) => {
      const currentSource = () => {
        if (!workflowNodeId) return currentKnowledge().sources.find(source => source.id === sourceId);
        const node = studio.get().project.workflow?.nodes.find(node => node.id === workflowNodeId);
        return node?.type === 'reference' && node.config.assetIds.includes(sourceId) ? { enabled: true, kind: 'image' as const, assetId: sourceId, description: node.config.description } : undefined;
      };
      const source = currentSource();
      if (!source?.enabled || source.kind !== 'image') throw new Error('Choose an enabled photo to create a reference scene.');
      const director = directorSession(id).get();
      if (studio.directorBusy() || studio.get().preview || studio.get().playing || director.busy || director.execution?.status === 'running') throw new Error('Finish capture, playback or the current edit before creating a reference scene.');
      const pending = pendingReferenceSave;
      if (pending?.projectId === id && pending.sourceId === sourceId && pending.workflowNodeId === workflowNodeId
        && pending.objectIds.every(objectId => studio.get().project.objects.some(object => object.id === objectId))) {
        await save(id);
        if (sameProject(id, token)) { if (pendingReferenceSave === pending) pendingReferenceSave = undefined; created = true; notify({ status: 'Reference scene saved. Open Scene Editor to edit its gray shapes.' }); }
        return;
      }
      await save(id);
      if (!sameProject(id, token)) return;
      const description = 'description' in source ? source.description : '';
      const result = referenceScenePlanSchema.safeParse(await api.createReferenceScene(source.assetId, description));
      if (!result.success) throw new Error('The scene reference was invalid. Your scene has not changed; try again.');
      if (!sameProject(id, token)) return;
      const latest = currentSource();
      if (!latest?.enabled || latest.kind !== 'image' || latest.assetId !== source.assetId) throw new Error('The reference changed while creating the scene. Choose the current photo and try again.');
      if (('description' in latest ? latest.description : '') !== description) throw new Error('The reference description changed while creating the scene. Try again with the current description.');
      const objects = studio.addReferenceScene(result.data, source.assetId);
      const pendingSave = { projectId: id, sourceId, workflowNodeId, objectIds: objects.map(object => object.id) };
      pendingReferenceSave = pendingSave;
      try { await save(id); }
      catch { throw new Error('The reference scene is in your browser draft, but the server save failed. Choose Create reference scene again to retry saving without regenerating.'); }
      if (pendingReferenceSave === pendingSave) pendingReferenceSave = undefined;
      if (sameProject(id, token)) { created = true; notify({ status: 'Reference scene saved. Its gray shapes are editable in Scene Editor.' }); }
    });
    return created;
  },
  analyze() {
    return work('analyze', async (id, token) => {
      const knowledge = structuredClone(currentKnowledge()), signature = sceneAnalysisSignature(knowledge);
      const facts = await api.analyzeSceneKnowledge(sceneInputs(knowledge, 'understanding'));
      if (!sameProject(id, token)) return;
      const latest = currentKnowledge();
      if (sceneAnalysisSignature(latest) !== signature) throw new Error('References or scene text changed during analysis. Analyze the updated inputs.');
      const locked = latest.facts.filter(fact => fact.locked);
      write({ ...latest, facts: [...locked, ...facts.filter(fact => !locked.some(saved => saved.text.trim() === fact.text.trim()))].slice(0, 32), analysisSignature: signature });
      await save(id); if (sameProject(id, token)) notify({ status: 'Scene understanding updated. Your locked details were preserved.' });
    });
  },
  optimizeDescription() {
    return work('optimize', async (id, token) => {
      const knowledge = currentKnowledge(), prompt = knowledge.brief.trim(), signature = sceneKnowledgeSignature(knowledge);
      if (!prompt) throw new Error('Describe your scene before optimizing the prompt.');
      const result = refinedScenePromptSchema.parse(await api.refinePrompt(studio.get().project, 'scene', prompt));
      if (!sameProject(id, token)) return;
      const latest = currentKnowledge();
      if (sceneKnowledgeSignature(latest) !== signature) throw new Error('Scene inputs changed during optimization. Your text was kept; optimize the updated description.');
      write({ ...latest, brief: result.prompt });
      await save(id);
      if (sameProject(id, token)) notify({ status: 'Scene description optimized. You can edit it before generating.' });
    });
  },
  generate() {
    return work('generate', async (id, token) => {
      const knowledge = currentKnowledge(), run = knowledge.run;
      if (sceneGenerationPending(run)) throw new Error('Check the saved generation before starting another request.');
      const director = directorSession(id).get();
      if (director.busy || director.execution?.status === 'running') throw new Error('Wait for Director to finish the current request.');
      const request = sceneEnvironmentRequest(knowledge, studio.get().project.name), requestId = uid();
      write({ ...knowledge, run: { id: requestId, request, signature: sceneKnowledgeSignature(knowledge) } });
      await save(id);
      if (!sameProject(id, token)) return;
      const job = await api.createEnvironmentJob(requestId, id, request);
      await receive(job, id, token);
    });
  },
  refresh() {
    return work('generate', async (id, token) => {
      const run = currentKnowledge().run;
      if (!run) return;
      if (run.job?.status === 'completed') { if (!run.applied) await receive(run.job, id, token); return; }
      try {
        let job;
        try { job = await api.environmentJob(run.id); }
        catch (error) {
          if (!(error instanceof ApiError && error.status === 404) || !sameProject(id, token)) throw error;
          // The server persists a submission marker before contacting World Labs.
          // A missing marker can safely resume under the same idempotent job ID.
          await save(id);
          if (!sameProject(id, token)) return;
          job = await api.createEnvironmentJob(run.id, id, run.request);
        }
        await receive(job, id, token);
      }
      catch (error) { if (sameProject(id, token)) notify({ error: `${(error as Error).message} The saved request is retained; check it again.` }); return; }
    });
  },
  retain() {
    const owner = Symbol();
    consumers.add(owner);
    sceneKnowledgeSession.activate(true);
    return () => {
      if (consumers.delete(owner) && consumers.size === 0) sceneKnowledgeSession.activate(false);
    };
  },
  activate(value: boolean) {
    active = value;
    if (value) { const knowledge = currentKnowledge(); if (!knowledge.graph) write({ ...knowledge, graph: sceneGraph(knowledge) }); watch(); }
    else clearTimeout(polling);
  },
};

export function useSceneKnowledge() {
  const { project } = useStudioFields('project');
  const transient = useSyncExternalStore(subscribe, getState, getState);
  useEffect(() => sceneKnowledgeSession.retain(), [project.id]);
  return { ...transient, knowledge: currentKnowledge() };
}
import.meta.hot?.dispose(() => { unsubscribeStudio(); clearTimeout(polling); listeners.clear(); });
