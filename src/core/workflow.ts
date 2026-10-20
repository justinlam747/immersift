import { z } from 'zod';
import { MAX_COMPOSITION_DURATION } from './composition';
import { validateAnimation } from './clips';
import { validateProject, type AnimationAsset, type Project } from './project';
import { DEFAULT_VIDEO_MODEL, DEFAULT_VIDEO_RESOLUTION, VIDEO_MODELS, videoModelConditioning } from './videoModels';
import type { ImageProvider } from './imageProviders';

export const WORKFLOW_NODE_TYPES = ['take', 'generated', 'object', 'scene', 'splat-reference', 'character', 'text-to-motion', 'video-to-motion', 'camera-take', 'reference-render', 'reference', 'ai-generation', 'output', 'video-output'] as const;
export type WorkflowNodeType = typeof WORKFLOW_NODE_TYPES[number];
export type WorkflowPortType = 'scene' | 'character' | 'motion' | 'camera-trajectory' | 'reference-video' | 'reference-context' | 'render-metadata' | 'generated-video' | 'generation-metadata' | 'comparison' | 'video' | 'video-sequence' | 'object';
export interface WorkflowPort { id: string; label: string; type: WorkflowPortType; required?: boolean; multiple?: boolean }
export interface WorkflowConfigMap {
  take: { takeId: string; prompt: string; imageProvider: ImageProvider; firstFrameAssetId?: string; videoModel: string; resolution: '480p' | '720p'; aspectRatio: '16:9' | '9:16' };
  generated: { assetId: string; duration: number; sourceTakeId: string };
  object: { prompt: string; imageProvider: ImageProvider; sourceAssetId?: string; modelAssetId?: string };
  reference: { assetIds: string[]; description: string };
  'splat-reference': WorkflowConfigMap['scene'];
  scene: { environmentAssetId?: string; sceneSignature?: string; projectSnapshot?: WorkflowSceneSnapshot };
  character: { objectId: string; position?: [number, number, number]; rotation?: [number, number, number] };
  'text-to-motion': { prompt: string; model: 'fal-ai/hunyuan-motion' | 'prepared-clips'; duration: number; fallbackClipId?: string; objectId?: string };
  'video-to-motion': { videoAssetId?: string; objectId: string };
  'camera-take': { takeId: string; fieldOfView?: number; movementScale?: number };
  'reference-render': { fps: 24 | 30; aspectRatio: '16:9' | '9:16'; resolution: '720p' | '1080p'; duration: number };
  'ai-generation': { provider: string; model: string; prompt: string; resolution: '480p' | '720p'; duration: number; appearanceAssetIds: string[] };
  output: { selectedAssetId?: string };
  'video-output': { clipOrder: string[]; fps: 24 | 30; aspectRatio: '16:9' | '9:16'; fileName?: string; quality?: 'standard' | 'high'; format?: 'mp4' | 'webm' };
}
export type WorkflowConfig = WorkflowConfigMap[WorkflowNodeType];
export type WorkflowSceneSnapshot = Omit<Project, 'workflow' | 'generation' | 'cameraTakes' | 'selectedCameraTakeId'>;
type VideoOutput = { portId: string; type: 'reference-video' | 'generated-video'; assetId: string; format: 'mp4' | 'webm'; duration: number };
export type WorkflowOutput =
  | { portId: string; type: 'video-sequence'; clips: { assetId: string; duration: number }[] }
  | { portId: string; type: 'object'; modelAssetId: string }
  | { portId: string; type: 'reference-context'; references: WorkflowReference[] }
  | { portId: string; type: 'scene'; sceneId: string; projectSnapshot?: WorkflowSceneSnapshot }
  | { portId: string; type: 'character'; objectId: string }
  | { portId: string; type: 'motion'; animation: AnimationAsset }
  | { portId: string; type: 'camera-trajectory'; takeId: string }
  | VideoOutput
  | { portId: string; type: 'render-metadata' | 'generation-metadata'; metadata: Record<string, string | number | boolean | null> }
  | { portId: string; type: 'comparison'; referenceAssetId?: string; outputAssetIds: string[]; selectedAssetId?: string };
export interface WorkflowRevision {
  id: string; createdAt: string; configRevision: number; config: WorkflowConfig;
  inputRevisionIds: Record<string, string[]>; inputOutputs?: Record<string, WorkflowOutput[]>; outputs: WorkflowOutput[];
  projectSnapshot?: WorkflowSceneSnapshot;
}
export interface WorkflowReference { sourceNodeId: string; label: string; assetIds: string[]; description: string }
export interface WorkflowNodeError { code: string; message: string; remediation: string }
export interface WorkflowExecution { jobId: string; kind: 'motion' | 'generation' | 'image' | 'concept' | 'mesh'; configRevision: number; inputRevisionIds: string[]; projectSnapshot?: WorkflowSceneSnapshot; startedAt: string; guideAssetId?: string; direct?: boolean }
export type WorkflowNode<T extends WorkflowNodeType = WorkflowNodeType> = T extends WorkflowNodeType ? {
  id: string; type: T; label: string; configVersion: 1; configRevision: number; config: WorkflowConfigMap[T];
  inputs: WorkflowPort[]; outputs: WorkflowPort[]; dependencies: string[];
  status: 'pending' | 'running' | 'completed' | 'stale' | 'failed'; revisions: WorkflowRevision[];
  activeRevisionId?: string; error?: WorkflowNodeError; jobId?: string; execution?: WorkflowExecution;
  position?: { x: number; y: number };
} : never;
export interface WorkflowConnection { id: string; fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }
export interface WorkflowGraph { version: 1; id: string; nodes: WorkflowNode[]; connections: WorkflowConnection[] }
export interface WorkflowProviderCapability {
  provider: string; model: string; conditioning: ('text' | 'reference-video' | 'appearance-image')[];
  referenceVideoFormats?: ('mp4')[];
}
export class WorkflowError extends Error {
  constructor(public code: string, message: string, public remediation: string) { super(message); this.name = 'WorkflowError'; }
}
function fail(code: string, message: string, remediation = 'Review the node settings and connections.'): never { throw new WorkflowError(code, message, remediation); }
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const workflowReferencesSchema = z.array(z.object({ sourceNodeId: id, label: z.string().min(1).max(120), assetIds: z.array(id).max(9), description: z.string().max(1000) }).strict()).max(32);
const duration = z.number().finite().min(1 / 30).max(MAX_COMPOSITION_DURATION);
const animationDuration = z.number().finite().min(.5).max(10).refine(value => Math.abs(value * 30 - Math.round(value * 30)) < 1e-5, 'Choose a duration aligned to 30 FPS.');
const vec = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
const sceneConfigSchema = z.object({ environmentAssetId: id.optional(), sceneSignature: z.string().max(100).optional(), projectSnapshot: z.custom<WorkflowSceneSnapshot>(value => { validateSnapshot(value); return true; }).optional() }).strict();
const configSchemas = {
  take: z.object({ takeId: id, prompt: z.string().max(4000), imageProvider: z.enum(['gemini', 'flux']), firstFrameAssetId: id.optional(), videoModel: z.enum(['seedance-mini', 'seedance-fast', 'seedance']), resolution: z.enum(['480p', '720p']), aspectRatio: z.enum(['16:9', '9:16']) }).strict(),
  generated: z.object({ assetId: id, duration, sourceTakeId: id }).strict(),
  object: z.object({ prompt: z.string().max(4000), imageProvider: z.enum(['gemini', 'flux']), sourceAssetId: id.optional(), modelAssetId: id.optional() }).strict(),
  reference: z.object({ assetIds: z.array(id).max(9), description: z.string().max(1000) }).strict(),
  'splat-reference': sceneConfigSchema,
  scene: sceneConfigSchema,
  character: z.object({ objectId: id, position: vec.optional(), rotation: vec.optional() }).strict(),
  'text-to-motion': z.object({ prompt: z.string().max(4000), model: z.enum(['fal-ai/hunyuan-motion', 'prepared-clips']), duration: animationDuration, fallbackClipId: id.optional(), objectId: id.optional() }).strict(),
  'video-to-motion': z.object({ videoAssetId: id.optional(), objectId: id }).strict(),
  'camera-take': z.object({ takeId: id, fieldOfView: z.number().finite().min(1).max(179).optional(), movementScale: z.number().finite().positive().max(100).optional() }).strict(),
  'reference-render': z.object({ fps: z.union([z.literal(24), z.literal(30)]), aspectRatio: z.enum(['16:9', '9:16']), resolution: z.enum(['720p', '1080p']), duration: duration.refine(value => Math.abs(value * 30 - Math.round(value * 30)) < 1e-5, 'Choose a reference duration aligned to 30 FPS.') }).strict(),
  'ai-generation': z.object({ provider: z.string().trim().min(1).max(80), model: z.string().trim().min(1).max(200), prompt: z.string().max(4000), resolution: z.enum(['480p', '720p']), duration: z.number().int().min(4).max(10), appearanceAssetIds: z.array(id).max(9) }).strict(),
  output: z.object({ selectedAssetId: id.optional() }).strict(),
  'video-output': z.object({ clipOrder: z.array(id).max(16).refine(values => new Set(values).size === values.length, 'Each clip must appear only once.'), fps: z.union([z.literal(24), z.literal(30)]), aspectRatio: z.enum(['16:9', '9:16']), fileName: z.string().trim().min(1).max(120).optional(), quality: z.enum(['standard', 'high']).optional(), format: z.enum(['mp4', 'webm']).optional() }).strict(),
};
export const WORKFLOW_NODE_LABELS: Record<WorkflowNodeType, string> = { take: 'Take', generated: 'Generated', object: 'Object', scene: 'Scene', 'splat-reference': 'Splat Reference', character: 'Character', 'text-to-motion': 'Text to Motion', 'video-to-motion': 'Video to Motion', 'camera-take': 'Camera Take', 'reference-render': 'Reference Render', reference: 'Reference', 'ai-generation': 'Generate Video', output: 'Compare Outputs', 'video-output': 'Final Output' };
export const defaultWorkflowConfig = <T extends WorkflowNodeType>(type: T): WorkflowConfigMap[T] => ({
  take: { takeId: 'unassigned', prompt: '', imageProvider: 'gemini', videoModel: DEFAULT_VIDEO_MODEL, resolution: DEFAULT_VIDEO_RESOLUTION, aspectRatio: '16:9' },
  generated: { assetId: 'unassigned', duration: 5, sourceTakeId: 'unassigned' },
  object: { prompt: '', imageProvider: 'gemini' },
  reference: { assetIds: [], description: '' },
  'splat-reference': {}, scene: {}, character: { objectId: 'humanoid' },
  'text-to-motion': { prompt: '', model: 'prepared-clips', duration: 5 },
  'video-to-motion': { objectId: 'humanoid' },
  'camera-take': { takeId: 'unassigned' },
  'reference-render': { fps: 30, aspectRatio: '16:9', resolution: '720p', duration: 5 },
  'ai-generation': { provider: 'fal', model: DEFAULT_VIDEO_MODEL, prompt: '', resolution: DEFAULT_VIDEO_RESOLUTION, duration: 5, appearanceAssetIds: [] },
  output: {},
  'video-output': { clipOrder: [], fps: 30, aspectRatio: '16:9' },
}[type] as WorkflowConfigMap[T]);

export function workflowPorts(type: WorkflowNodeType): { inputs: WorkflowPort[]; outputs: WorkflowPort[] } {
  const port = (id: string, label: string, type: WorkflowPortType, required = false, multiple = false): WorkflowPort => ({ id, label, type, ...(required ? { required } : {}), ...(multiple ? { multiple } : {}) });
  switch (type) {
    case 'take': return { inputs: [], outputs: [port('video', 'Reference video', 'reference-video')] };
    case 'generated': return { inputs: [port('source', 'Take', 'reference-video'), port('previous', 'Previous clip', 'video-sequence')], outputs: [port('video', 'This clip', 'generated-video'), port('sequence', 'Next clip / Output', 'video-sequence')] };
    case 'object': return { inputs: [], outputs: [port('object', '3D object', 'object')] };
    case 'reference': return { inputs: [port('references', 'References', 'reference-context', false, true)], outputs: [port('references', 'References + descriptions', 'reference-context')] };
    case 'splat-reference':
    case 'scene': return { inputs: [], outputs: [port('scene', 'Scene', 'scene')] };
    case 'character': return { inputs: [port('motion', 'Motion', 'motion')], outputs: [port('character', 'Character', 'character')] };
    case 'text-to-motion': return { inputs: [], outputs: [port('motion', 'Motion', 'motion')] };
    case 'video-to-motion': return { inputs: [], outputs: [port('motion', 'Motion', 'motion')] };
    case 'camera-take': return { inputs: [], outputs: [port('trajectory', 'Camera movement', 'camera-trajectory')] };
    case 'reference-render': return { inputs: [port('scene', 'Scene', 'scene'), port('characters', 'Characters (optional)', 'character', false, true), port('camera', 'Camera take (optional)', 'camera-trajectory')], outputs: [port('video', 'Reference video', 'reference-video'), port('metadata', 'Render metadata', 'render-metadata')] };
    case 'ai-generation': return { inputs: [port('reference', 'Reference video', 'reference-video'), port('appearance', 'References + descriptions', 'reference-context', false, true)], outputs: [port('video', 'Generated video', 'generated-video'), port('metadata', 'Generation metadata', 'generation-metadata')] };
    case 'output': return { inputs: [port('reference', 'Reference video', 'reference-video'), port('generated', 'Generated outputs', 'generated-video', true, true)], outputs: [port('comparison', 'Comparison', 'comparison')] };
    case 'video-output': return { inputs: [port('clips', 'Videos', 'video', true, true)], outputs: [port('video', 'Joined video', 'generated-video')] };
  }
}
export function workflowPortsCompatible(source: WorkflowPortType, target: WorkflowPortType): boolean {
  return source === target || target === 'video' && (source === 'reference-video' || source === 'generated-video' || source === 'video-sequence');
}
/** Explicit clip order survives graph layout changes and appends newly connected shots. */
export function workflowVideoConnections(graph: WorkflowGraph, nodeId: string): WorkflowConnection[] {
  const node = findNode(graph, nodeId), edges = graph.connections.filter(edge => edge.toNodeId === nodeId);
  if (node.type !== 'video-output') return edges;
  const ranks = new Map(node.config.clipOrder.map((id, index) => [id, index]));
  return edges.sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
}
/** Show the same flattened clip order that execution sends to the encoder. */
export function workflowSequenceNodes(graph: WorkflowGraph, nodeId: string): WorkflowNode[] {
  const expand = (edge: WorkflowConnection): WorkflowNode[] => {
    const source = findNode(graph, edge.fromNodeId);
    return source.type === 'generated' && edge.fromPortId === 'sequence'
      ? [...graph.connections.filter(edge => edge.toNodeId === source.id && edge.toPortId === 'previous').flatMap(expand), source]
      : [source];
  };
  return workflowVideoConnections(graph, nodeId).filter(edge => edge.toPortId === 'clips').flatMap(expand);
}
export function createWorkflow(idValue: string = crypto.randomUUID()): WorkflowGraph { return { version: 1, id: idValue, nodes: [], connections: [] }; }
export function createWorkflowNode<T extends WorkflowNodeType>(type: T, config: Partial<WorkflowConfigMap[T]> = {}, options: { id?: string; label?: string; position?: { x: number; y: number } } = {}): WorkflowNode<T> {
  const parsed = configSchemas[type].parse({ ...defaultWorkflowConfig(type), ...config });
  return { id: options.id ?? crypto.randomUUID(), type, label: options.label ?? WORKFLOW_NODE_LABELS[type], configVersion: 1, configRevision: 1, config: parsed,
    ...workflowPorts(type), dependencies: [], status: 'pending', revisions: [], ...(options.position ? { position: options.position } : {}) } as unknown as WorkflowNode<T>;
}
export function workflowProviderCapabilities(): WorkflowProviderCapability[] {
  return VIDEO_MODELS.map(model => ({ provider: 'fal', model: model.id, ...videoModelConditioning(model.id) }));
}
function findNode(graph: WorkflowGraph, nodeId: string) {
  return graph.nodes.find(node => node.id === nodeId) ?? fail('NODE_NOT_FOUND', 'This workflow node no longer exists.', 'Select an existing node.');
}
export function workflowDownstream(graph: WorkflowGraph, nodeId: string): string[] {
  const found = new Set<string>();
  const visit = (parent: string) => { for (const edge of graph.connections.filter(edge => edge.fromNodeId === parent)) if (!found.has(edge.toNodeId)) { found.add(edge.toNodeId); visit(edge.toNodeId); } };
  visit(nodeId); return [...found];
}
export function currentWorkflowRevision(node: WorkflowNode): WorkflowRevision | undefined { return node.revisions.find(revision => revision.id === node.activeRevisionId); }
function validateWorkflowReferences(references: WorkflowReference[]) {
  return workflowReferencesSchema.parse(references);
}
export function mergeWorkflowReferences(references: WorkflowReference[]): WorkflowReference[] {
  return validateWorkflowReferences([...new Map(references.map(reference => [reference.sourceNodeId, reference])).values()]);
}
/** Preview live connected reference drafts; execution uses frozen input outputs. */
export function workflowReferenceDraft(graph: WorkflowGraph, nodeId: string): WorkflowReference[] {
  const visited = new Set<string>(), references: WorkflowReference[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return; visited.add(id);
    const node = findNode(graph, id);
    for (const edge of graph.connections.filter(edge => edge.toNodeId === id && node.inputs.find(port => port.id === edge.toPortId)?.type === 'reference-context')) visit(edge.fromNodeId);
    if (node.type === 'reference' && (node.config.assetIds.length || node.config.description.trim())) references.push({ sourceNodeId: node.id, label: node.label, ...node.config });
  };
  visit(nodeId); return mergeWorkflowReferences(references);
}
export function workflowGenerationReferences(node: WorkflowNode<'ai-generation'>, references: WorkflowReference[]) {
  references = mergeWorkflowReferences(references);
  const assetIds = [...new Set([...node.config.appearanceAssetIds, ...references.flatMap(reference => reference.assetIds)])];
  if (assetIds.length > 9) fail('REFERENCE_LIMIT', 'Choose up to nine appearance images across the connected references.', 'Remove images or disconnect a reference.');
  if (assetIds.length && !workflowProviderCapabilities().find(capability => capability.provider === node.config.provider && capability.model === node.config.model)?.conditioning.includes('appearance-image')) fail('UNSUPPORTED_CONDITIONING', 'This model cannot use appearance images.');
  const prompt = [node.config.prompt.trim(), ...references.filter(reference => reference.description.trim()).map(reference => `Reference direction (${reference.label}): ${reference.description.trim()}`)].filter(Boolean).join('\n');
  if (prompt.length > 4000) fail('PROMPT_LIMIT', 'The prompt and connected reference descriptions exceed 4,000 characters.', 'Shorten the prompt or reference descriptions.');
  return { assetIds, prompt };
}
export function attachWorkflowReferenceImage(graph: WorkflowGraph, nodeId: string, assetId: string): WorkflowGraph {
  if (graph.nodes.some(node => node.execution || node.status === 'running')) fail('WORKFLOW_RUNNING', 'The workflow started running during upload. Finish the run, then choose the image again.');
  const node = graph.nodes.find(node => node.id === nodeId);
  if (node?.type === 'reference') return updateWorkflowNode(graph, nodeId, { assetIds: [...new Set([...node.config.assetIds, assetId])] });
  if (node?.type === 'ai-generation') return updateWorkflowNode(graph, nodeId, { appearanceAssetIds: [...new Set([...node.config.appearanceAssetIds, assetId])] });
  return graph;
}
function invalidate(graph: WorkflowGraph, nodeIds: string[]): WorkflowGraph {
  const ids = new Set(nodeIds);
  return { ...graph, nodes: graph.nodes.map(node => ids.has(node.id) ? { ...node, status: node.revisions.length ? 'stale' : 'pending', error: undefined, jobId: undefined } : node) };
}
function withDependencies(graph: WorkflowGraph): WorkflowGraph {
  return { ...graph, nodes: graph.nodes.map(node => ({ ...node, dependencies: [...new Set(graph.connections.filter(edge => edge.toNodeId === node.id).map(edge => edge.fromNodeId))] })) };
}
export function addWorkflowNode(graph: WorkflowGraph, node: WorkflowNode): WorkflowGraph {
  return validateWorkflow({ ...graph, nodes: [...graph.nodes, node] });
}
export function connectWorkflow(graph: WorkflowGraph, connection: Omit<WorkflowConnection, 'id'> & { id?: string }, capabilities = workflowProviderCapabilities()): WorkflowGraph {
  const edge = { ...connection, id: connection.id ?? crypto.randomUUID() };
  const updated = withDependencies({ ...graph, connections: [...graph.connections, edge] });
  const next = invalidate(updated, [edge.toNodeId, ...workflowDownstream(updated, edge.toNodeId)]);
  return validateWorkflow(next, capabilities);
}
export function disconnectWorkflow(graph: WorkflowGraph, connectionId: string): WorkflowGraph {
  const edge = graph.connections.find(edge => edge.id === connectionId);
  if (!edge) return graph;
  const next = withDependencies({ ...graph, connections: graph.connections.filter(edge => edge.id !== connectionId) });
  return invalidate(next, [edge.toNodeId, ...workflowDownstream(next, edge.toNodeId)]);
}
export function updateWorkflowNode<T extends WorkflowNodeType>(graph: WorkflowGraph, nodeId: string, config: Partial<WorkflowConfigMap[T]>, capabilities = workflowProviderCapabilities()): WorkflowGraph {
  const node = findNode(graph, nodeId), parsed = configSchemas[node.type].parse({ ...node.config, ...config });
  if (JSON.stringify(parsed) === JSON.stringify(node.config)) return graph;
  const updated = { ...graph, nodes: graph.nodes.map(value => value.id === nodeId ? { ...value, config: parsed, configRevision: value.configRevision + 1 } as WorkflowNode : value) };
  const next = invalidate(updated, [nodeId, ...workflowDownstream(updated, nodeId)]);
  return validateWorkflow(next, capabilities);
}
export function renameWorkflowNode(graph: WorkflowGraph, nodeId: string, label: string): WorkflowGraph {
  const name = z.string().trim().min(1).max(120).parse(label), node = findNode(graph, nodeId);
  if (name === node.label) return graph;
  const next = { ...graph, nodes: graph.nodes.map(node => node.id === nodeId ? { ...node, label: name } : node) };
  return node.type === 'reference' ? invalidate(next, [nodeId, ...workflowDownstream(next, nodeId)]) : next;
}
export function branchWorkflowNode(graph: WorkflowGraph, nodeId: string, options: { id?: string; label?: string } = {}): WorkflowGraph {
  const source = findNode(graph, nodeId), incoming = graph.connections.filter(edge => edge.toNodeId === nodeId);
  const edgeIds = new Map(incoming.map(edge => [edge.id, crypto.randomUUID()]));
  const config = source.type === 'video-output' ? { ...source.config, clipOrder: source.config.clipOrder.flatMap(id => edgeIds.has(id) ? [edgeIds.get(id)!] : []) } : structuredClone(source.config);
  const position = { x: (source.position?.x ?? 0) + 480, y: source.position?.y ?? 0 };
  for (let attempt = 0; attempt <= graph.nodes.length && graph.nodes.some(node => node.position && Math.abs(node.position.x - position.x) < 480 && Math.abs(node.position.y - position.y) < 860); attempt++) position.y += 860;
  const node = createWorkflowNode(source.type, config, { id: options.id, label: options.label ?? `${source.label} variation`, position });
  let next = addWorkflowNode(graph, node);
  for (const edge of incoming) next = connectWorkflow(next, { id: edgeIds.get(edge.id), fromNodeId: edge.fromNodeId, fromPortId: edge.fromPortId, toNodeId: node.id, toPortId: edge.toPortId });
  return next;
}
export function deleteWorkflowNode(graph: WorkflowGraph, nodeId: string, confirmReferenced = false): WorkflowGraph {
  findNode(graph, nodeId); const affected = workflowDownstream(graph, nodeId);
  if (affected.length && !confirmReferenced) fail('NODE_REFERENCED', 'Other workflow nodes use this node.', 'Confirm deletion to disconnect dependent nodes.');
  return invalidate(withDependencies({ ...graph, nodes: graph.nodes.filter(node => node.id !== nodeId), connections: graph.connections.filter(edge => edge.fromNodeId !== nodeId && edge.toNodeId !== nodeId) }), affected);
}
export function workflowExecutionOrder(graph: WorkflowGraph, targetNodeIds = graph.nodes.map(node => node.id)): string[] {
  const result: string[] = [], active = new Set<string>(), done = new Set<string>();
  const visit = (nodeId: string) => {
    findNode(graph, nodeId);
    if (active.has(nodeId)) fail('WORKFLOW_CYCLE', 'Workflow connections must not form a cycle.', 'Remove the connection that loops back to an earlier node.');
    if (done.has(nodeId)) return;
    active.add(nodeId); for (const edge of graph.connections.filter(edge => edge.toNodeId === nodeId)) visit(edge.fromNodeId);
    active.delete(nodeId); done.add(nodeId); result.push(nodeId);
  };
  targetNodeIds.forEach(visit); return result;
}
export function workflowExecutionPlan(graph: WorkflowGraph, targetNodeIds?: string[]): string[] {
  return workflowExecutionOrder(graph, targetNodeIds).filter(nodeId => findNode(graph, nodeId).status !== 'completed');
}
export function workflowInputs(graph: WorkflowGraph, nodeId: string): Record<string, WorkflowOutput[]> {
  const node = findNode(graph, nodeId), inputs: Record<string, WorkflowOutput[]> = {};
  for (const edge of workflowVideoConnections(graph, nodeId)) {
    const parent = findNode(graph, edge.fromNodeId), revision = currentWorkflowRevision(parent);
    if (parent.status !== 'completed' || !revision) fail('DEPENDENCY_NOT_READY', `${parent.label} needs to run first.`, 'Run the upstream node, then retry.');
    const output = revision.outputs.find(output => output.portId === edge.fromPortId);
    if (!output) fail('OUTPUT_MISSING', `${parent.label} has no cached output for this connection.`);
    (inputs[edge.toPortId] ??= []).push(structuredClone(output));
  }
  for (const port of node.inputs) if (port.required && !inputs[port.id]?.length) fail('INPUT_REQUIRED', `${node.label} needs a ${port.label.toLowerCase()} input.`, 'Connect a compatible upstream node.');
  return inputs;
}
export function beginWorkflowNode(graph: WorkflowGraph, nodeId: string, execution?: WorkflowExecution | string): WorkflowGraph {
  const node = findNode(graph, nodeId);
  if (node.status === 'running') fail('NODE_RUNNING', 'This node is already running.', 'Wait for the current run to finish.');
  workflowInputs(graph, nodeId);
  const next: WorkflowGraph = { ...graph, nodes: graph.nodes.map(node => node.id === nodeId ? { ...node, status: 'running', error: undefined, jobId: typeof execution === 'string' ? execution : execution?.jobId, execution: typeof execution === 'string' ? undefined : execution } : node) };
  return invalidate(next, workflowDownstream(next, nodeId));
}
export function completeWorkflowNode(graph: WorkflowGraph, nodeId: string, outputs: WorkflowOutput[], options: { revisionId?: string; createdAt?: string; expectedConfigRevision?: number; expectedInputRevisionIds?: string[]; projectSnapshot?: WorkflowSceneSnapshot } = {}): WorkflowGraph {
  const node = findNode(graph, nodeId);
  const expectedConfigRevision = options.expectedConfigRevision ?? node.execution?.configRevision;
  if (expectedConfigRevision !== undefined && expectedConfigRevision !== node.configRevision) fail('STALE_EXECUTION', 'This node changed while its output was being prepared.', 'Run the node again with the current settings.');
  const inputOutputs = workflowInputs(graph, nodeId);
  const inputRevisionIds: Record<string, string[]> = {};
  for (const edge of workflowVideoConnections(graph, nodeId)) (inputRevisionIds[edge.toPortId] ??= []).push(findNode(graph, edge.fromNodeId).activeRevisionId!);
  const expectedInputs = options.expectedInputRevisionIds ?? node.execution?.inputRevisionIds;
  if (expectedInputs !== undefined && JSON.stringify([...expectedInputs].sort()) !== JSON.stringify(Object.values(inputRevisionIds).flat().sort())) fail('STALE_EXECUTION', 'An upstream output changed while this node was running.', 'Run the node again using the current reference.');
  const revision: WorkflowRevision = { id: options.revisionId ?? crypto.randomUUID(), createdAt: options.createdAt ?? new Date().toISOString(), configRevision: node.configRevision, config: structuredClone(node.config), inputRevisionIds, inputOutputs, outputs: structuredClone(outputs), ...(options.projectSnapshot ? { projectSnapshot: structuredClone(options.projectSnapshot) } : {}) };
  const next = { ...graph, nodes: graph.nodes.map(value => value.id === nodeId ? { ...value, status: 'completed' as const, revisions: [...value.revisions, revision], activeRevisionId: revision.id, error: undefined, jobId: undefined, execution: undefined } : value) };
  return validateWorkflow(invalidate(next, workflowDownstream(next, nodeId)));
}
export function failWorkflowNode(graph: WorkflowGraph, nodeId: string, error: WorkflowNodeError | Error): WorkflowGraph {
  findNode(graph, nodeId);
  const detail = error instanceof WorkflowError ? { code: error.code, message: error.message, remediation: error.remediation } : error instanceof Error ? { code: 'EXECUTION_FAILED', message: error.message, remediation: 'Review the error and retry this node.' } : error;
  const next: WorkflowGraph = { ...graph, nodes: graph.nodes.map(node => node.id === nodeId ? { ...node, status: 'failed', error: detail, jobId: undefined } : node) };
  return invalidate(next, workflowDownstream(next, nodeId));
}

function validateSnapshot(value: unknown): WorkflowSceneSnapshot {
  const snapshot = value as Record<string, unknown>;
  if (!snapshot || typeof snapshot !== 'object' || ['workflow', 'generation', 'cameraTakes', 'selectedCameraTakeId'].some(key => snapshot[key] !== undefined)) fail('INVALID_SNAPSHOT', 'Saved node scenes must contain only scene data.');
  return validateProject(snapshot);
}
function validateOutput(value: WorkflowOutput, ports: WorkflowPort[]) {
  if (!value || !ports.some(port => port.id === value.portId && workflowPortsCompatible(value.type, port.type))) fail('OUTPUT_TYPE_MISMATCH', 'A cached output does not match its declared port.');
  switch (value.type) {
    case 'reference-context': validateWorkflowReferences(value.references); break;
    case 'scene': id.parse(value.sceneId); if (value.projectSnapshot !== undefined) validateSnapshot(value.projectSnapshot); break;
    case 'character': id.parse(value.objectId); break;
    case 'motion': validateAnimation(value.animation); break;
    case 'camera-trajectory': id.parse(value.takeId); break;
    case 'reference-video': case 'generated-video': id.parse(value.assetId); duration.parse(value.duration); if (!['mp4', 'webm'].includes(value.format)) fail('VIDEO_FORMAT_UNSUPPORTED', 'Workflow videos must use MP4 or WebM.'); break;
    case 'video-sequence': z.array(z.object({ assetId: id, duration }).strict()).min(1).max(16).parse(value.clips); break;
    case 'object': id.parse(value.modelAssetId); break;
    case 'render-metadata': case 'generation-metadata': z.record(z.string().max(120), z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()])).parse(value.metadata); break;
    case 'comparison': z.array(id).max(100).parse(value.outputAssetIds); id.optional().parse(value.referenceAssetId); id.optional().parse(value.selectedAssetId); if (value.selectedAssetId && !value.outputAssetIds.includes(value.selectedAssetId)) fail('INVALID_SELECTION', 'The selected result must be one of the comparison outputs.'); break;
    default: fail('OUTPUT_TYPE_MISMATCH', 'A cached output must contain a supported media type.');
  }
}
export function validateWorkflow(input: unknown, capabilities = workflowProviderCapabilities()): WorkflowGraph {
  const graph = structuredClone(input) as WorkflowGraph;
  if (!graph || graph.version !== 1 || !id.safeParse(graph.id).success || !Array.isArray(graph.nodes) || graph.nodes.length > 256 || !Array.isArray(graph.connections) || graph.connections.length > 1024) fail('INVALID_WORKFLOW', 'Invalid or unsupported workflow graph.');
  const nodes = new Set<string>(), revisionIds = new Set<string>();
  for (const node of graph.nodes) {
    if (!node || !id.safeParse(node.id).success || nodes.has(node.id) || !WORKFLOW_NODE_TYPES.includes(node.type) || node.configVersion !== 1 || !Number.isSafeInteger(node.configRevision) || node.configRevision < 1 || !['pending', 'running', 'completed', 'stale', 'failed'].includes(node.status) || !Array.isArray(node.revisions) || node.revisions.length > 1000) fail('INVALID_NODE', 'Invalid or unsupported workflow node.');
    z.string().trim().min(1).max(120).parse(node.label); node.config = configSchemas[node.type].parse(node.config) as WorkflowNode['config'];
    const expectedPorts = workflowPorts(node.type);
    // Older generation nodes predate reusable appearance-reference inputs.
    if (node.type === 'ai-generation' && JSON.stringify(node.inputs) === JSON.stringify(expectedPorts.inputs.slice(0, 1))) node.inputs = expectedPorts.inputs;
    // Saved workflows used to require a separate camera take, even for a complete scene.
    if (node.type === 'reference-render' && JSON.stringify(node.inputs) === JSON.stringify([
      { id: 'scene', label: 'Scene', type: 'scene', required: true },
      { id: 'characters', label: 'Characters', type: 'character', multiple: true },
      { id: 'camera', label: 'Camera trajectory', type: 'camera-trajectory', required: true },
    ])) node.inputs = expectedPorts.inputs;
    if (node.type === 'camera-take' && JSON.stringify(node.outputs) === JSON.stringify([
      { id: 'trajectory', label: 'Camera trajectory', type: 'camera-trajectory' },
    ])) node.outputs = expectedPorts.outputs;
    if (JSON.stringify(node.inputs) !== JSON.stringify(expectedPorts.inputs) || JSON.stringify(node.outputs) !== JSON.stringify(expectedPorts.outputs)) fail('INVALID_PORTS', 'Node ports do not match its declared type.');
    if (!Array.isArray(node.dependencies) || !node.dependencies.every(dependency => id.safeParse(dependency).success)) fail('INVALID_DEPENDENCIES', 'Invalid workflow dependency references.');
    if (node.position !== undefined) z.object({ x: z.number().finite(), y: z.number().finite() }).strict().parse(node.position);
    id.optional().parse(node.jobId);
    if (node.execution !== undefined) {
      const execution = node.execution;
      id.parse(execution.jobId); z.enum(['motion', 'generation', 'image', 'concept', 'mesh']).parse(execution.kind); z.number().int().min(1).max(node.configRevision).parse(execution.configRevision);
      id.optional().parse(execution.guideAssetId); z.boolean().optional().parse(execution.direct);
      z.array(id).max(256).parse(execution.inputRevisionIds); z.iso.datetime().parse(execution.startedAt);
      if (execution.projectSnapshot !== undefined) validateSnapshot(execution.projectSnapshot);
    }
    if (node.error !== undefined) z.object({ code: z.string().min(1).max(120), message: z.string().min(1).max(4000), remediation: z.string().min(1).max(4000) }).strict().parse(node.error);
    for (const revision of node.revisions) {
      if (!revision || !id.safeParse(revision.id).success || revisionIds.has(revision.id) || !Number.isSafeInteger(revision.configRevision) || revision.configRevision < 1 || revision.configRevision > node.configRevision || !Array.isArray(revision.outputs)) fail('INVALID_REVISION', 'Invalid saved workflow revision.');
      z.iso.datetime().parse(revision.createdAt); revision.config = configSchemas[node.type].parse(revision.config);
      z.record(id, z.array(id).max(256)).parse(revision.inputRevisionIds);
      const outputPorts = new Set<string>();
      for (const output of revision.outputs) { validateOutput(output, node.outputs); if (outputPorts.has(output.portId)) fail('DUPLICATE_OUTPUT', 'A revision has duplicate cached outputs.'); outputPorts.add(output.portId); }
      if (node.outputs.some(port => !outputPorts.has(port.id))) fail('OUTPUT_MISSING', 'A saved revision is missing a declared output.');
      if (revision.inputOutputs !== undefined) {
        if (!revision.inputOutputs || typeof revision.inputOutputs !== 'object' || Array.isArray(revision.inputOutputs)) fail('INVALID_REVISION', 'Invalid saved revision inputs.');
        for (const [portId, values] of Object.entries(revision.inputOutputs)) {
          const port = node.inputs.find(port => port.id === portId);
          if (!port || !Array.isArray(values) || values.length > 256 || (!port.multiple && values.length > 1)) fail('INVALID_REVISION', 'Saved revision inputs do not match declared ports.');
          for (const value of values) { if (!value || !workflowPortsCompatible(value.type, port.type)) fail('OUTPUT_TYPE_MISMATCH', 'A saved input has an incompatible media type.'); validateOutput(value, [{ ...port, id: value.portId }]); }
        }
      }
      if (revision.projectSnapshot !== undefined) validateSnapshot(revision.projectSnapshot);
      revisionIds.add(revision.id);
    }
    const active = currentWorkflowRevision(node);
    if (node.activeRevisionId !== undefined && !active || node.status === 'completed' && (!active || active.configRevision !== node.configRevision)) fail('INVALID_ACTIVE_REVISION', 'This node has no current saved output.');
    nodes.add(node.id);
  }
  // Check cycles before individual ports so malformed imports cannot hide loops.
  workflowExecutionOrder(graph);
  const connections = new Set<string>(), occupied = new Set<string>(), links = new Set<string>();
  for (const edge of graph.connections) {
    if (!edge || !id.safeParse(edge.id).success || connections.has(edge.id)) fail('INVALID_CONNECTION', 'Invalid or duplicate workflow connection.');
    const from = findNode(graph, edge.fromNodeId), to = findNode(graph, edge.toNodeId), output = from.outputs.find(port => port.id === edge.fromPortId), port = to.inputs.find(port => port.id === edge.toPortId);
    if (!output || !port || !workflowPortsCompatible(output.type, port.type)) fail('PORT_TYPE_MISMATCH', 'These workflow ports are not compatible.', 'Connect compatible media outputs.');
    const destination = `${to.id}:${port.id}`, link = `${from.id}:${output.id}:${destination}`;
    if (links.has(link) || occupied.has(destination) && !port.multiple) fail('INPUT_OCCUPIED', 'This input already has a connection.', 'Disconnect the existing input before replacing it.');
    if (to.type === 'ai-generation' && output.type === 'reference-video') {
      const capability = capabilities.find(value => value.provider === to.config.provider && value.model === to.config.model);
      if (!capability?.conditioning.includes('reference-video') || !capability.referenceVideoFormats?.includes('mp4')) fail('UNSUPPORTED_CONDITIONING', 'This model cannot use an MP4 reference video.', 'Choose a model that declares reference-video conditioning.');
    }
    occupied.add(destination); links.add(link); connections.add(edge.id);
  }
  for (const node of graph.nodes) {
    if (node.type === 'video-output' && graph.connections.filter(edge => edge.toNodeId === node.id).length > 16) fail('CLIP_LIMIT', 'An Output supports up to 16 videos.', 'Disconnect a clip or create another Output.');
    const actual = [...new Set(graph.connections.filter(edge => edge.toNodeId === node.id).map(edge => edge.fromNodeId))];
    if (actual.length !== node.dependencies.length || actual.some(parent => !node.dependencies.includes(parent))) fail('INVALID_DEPENDENCIES', 'Saved dependency references do not match the connections.');
    if (node.status === 'completed') {
      const revision = currentWorkflowRevision(node)!;
      const inputRevisionIds: Record<string, string[]> = {};
      for (const edge of graph.connections.filter(edge => edge.toNodeId === node.id)) {
        const parent = findNode(graph, edge.fromNodeId);
        if (parent.status !== 'completed' || !parent.activeRevisionId) fail('INVALID_CACHE', 'A completed node depends on an unfinished input.');
        (inputRevisionIds[edge.toPortId] ??= []).push(parent.activeRevisionId);
      }
      const keys = Object.keys(inputRevisionIds).sort(), savedKeys = Object.keys(revision.inputRevisionIds).sort();
      if (JSON.stringify(keys) !== JSON.stringify(savedKeys) || keys.some(key => JSON.stringify([...inputRevisionIds[key]].sort()) !== JSON.stringify([...revision.inputRevisionIds[key]].sort()))) fail('INVALID_CACHE', 'A completed node no longer matches its saved input revisions.');
      if (JSON.stringify(revision.config) !== JSON.stringify(node.config)) fail('INVALID_CACHE', 'A completed node no longer matches its saved configuration.');
    }
    if (node.type === 'ai-generation' && node.config.appearanceAssetIds.length) {
      const capability = capabilities.find(value => value.provider === node.config.provider && value.model === node.config.model);
      if (!capability?.conditioning.includes('appearance-image')) fail('UNSUPPORTED_CONDITIONING', 'This model cannot use appearance images.');
    }
  }
  return graph;
}
