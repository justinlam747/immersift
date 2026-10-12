import { z } from 'zod';
import { environmentRequestSchema, environmentSchema, environmentSourceIds, validateEnvironmentInput, type Environment, type EnvironmentJob, type EnvironmentRequest } from './environment';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const sceneSourceSchema = z.object({
  id, assetId: id, label: z.string().min(1).max(255), kind: z.enum(['image', 'video']),
  role: z.enum(['composition', 'product', 'style']), enabled: z.boolean(),
  frames: z.array(z.object({ assetId: id, time: z.number().finite().min(0).max(60), enabled: z.boolean().default(true) }).strict()).max(8).optional(),
}).strict().refine(source => source.kind === 'video' ? !!source.frames?.length : source.frames === undefined, 'Video references need sampled frames; images do not.');
export const sceneFactSchema = z.object({
  id, text: z.string().max(500), sourceIds: z.array(id).max(16),
  certainty: z.enum(['observed', 'inferred', 'unknown']), locked: z.boolean(),
}).strict();
const environmentJobSchema = environmentRequestSchema.extend({
  id, projectId: id, status: z.enum(['submitting', 'running', 'completed', 'failed']), createdAt: z.string().max(100),
  operationId: id.optional(), error: z.string().max(4000).optional(), environment: environmentSchema.optional(),
  terminalFailure: z.boolean().optional(),
  assets: z.object({ splat: id.optional(), collider: id.optional(), thumbnail: id.optional() }).strict().optional(),
}).strict();
export const sceneKnowledgeSchema = z.object({
  sources: z.array(sceneSourceSchema).max(16), facts: z.array(sceneFactSchema).max(32),
  brief: z.string().max(2000), look: z.object({ theme: z.string().max(500), lighting: z.string().max(500), palette: z.string().max(500) }).strict(),
  preserve: z.object({ product: z.boolean(), composition: z.boolean() }).strict(), anchorSourceId: id.optional(),
  promptOverride: z.string().max(4000), quality: z.enum(['standard', 'draft']),
  layout: z.record(id, z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict()).refine(layout => Object.keys(layout).length <= 64, 'Too many graph positions.'),
  analysisSignature: z.string().max(100).optional(),
  run: z.object({ id, request: environmentRequestSchema, signature: z.string().max(100), job: environmentJobSchema.optional(), applied: z.boolean().optional() }).strict().optional(),
}).strict().superRefine((knowledge, context) => {
  const sourceIds = new Set(knowledge.sources.map(source => source.id));
  if (sourceIds.size !== knowledge.sources.length) context.addIssue({ code: 'custom', path: ['sources'], message: 'Each source needs a distinct ID.' });
  if (new Set(knowledge.facts.map(fact => fact.id)).size !== knowledge.facts.length) context.addIssue({ code: 'custom', path: ['facts'], message: 'Each fact needs a distinct ID.' });
  if (knowledge.anchorSourceId && !sourceIds.has(knowledge.anchorSourceId)) context.addIssue({ code: 'custom', path: ['anchorSourceId'], message: 'The composition anchor must be a saved source.' });
  knowledge.facts.forEach((fact, index) => {
    if (fact.sourceIds.some(sourceId => !sourceIds.has(sourceId))) context.addIssue({ code: 'custom', path: ['facts', index, 'sourceIds'], message: 'Fact evidence must refer to saved sources.' });
  });
  if (knowledge.run?.job && !sceneJobMatchesRun(knowledge.run.job, knowledge.run)) context.addIssue({ code: 'custom', path: ['run', 'job'], message: 'The world job must match the saved request.' });
});
export type SceneSource = z.infer<typeof sceneSourceSchema>;
export type SceneFact = z.infer<typeof sceneFactSchema>;
export type SceneKnowledge = z.infer<typeof sceneKnowledgeSchema>;
export type SceneVideoUpload = { asset: import('./api').Asset; frames: NonNullable<SceneSource['frames']> };
export function makeSceneKnowledge(): SceneKnowledge {
  return { sources: [], facts: [], brief: '', look: { theme: '', lighting: '', palette: '' }, preserve: { product: true, composition: true }, promptOverride: '', quality: 'standard', layout: {} };
}
export function seedSceneKnowledge(environment?: Environment, projectId?: string): SceneKnowledge {
  const knowledge = makeSceneKnowledge();
  if (!environment) return knowledge;
  if (environment.provenance.prompt.length <= 2000) knowledge.brief = environment.provenance.prompt;
  else knowledge.promptOverride = environment.provenance.prompt;
  knowledge.quality = environment.provenance.quality;
  knowledge.sources = environmentSourceIds(environment.provenance).map((assetId, index) => ({ id: crypto.randomUUID(), assetId, label: `Scene reference ${index + 1}`, kind: 'image', role: 'composition', enabled: true }));
  knowledge.anchorSourceId = knowledge.sources[0]?.id;
  if (projectId && environment.provenance.worldId && environment.provenance.source !== 'imported') {
    const { worldId, model: _model, source: _source, filename: _filename, ...provenance } = environment.provenance;
    const request = environmentRequestSchema.parse(provenance);
    knowledge.run = { id: worldId, request, signature: sceneKnowledgeSignature(knowledge), applied: true,
      job: { ...request, id: worldId, projectId, status: 'completed', createdAt: '', environment: structuredClone(environment) } };
  }
  return knowledge;
}
/** Only composition views are submitted together as views of one physical space. */
export function canConditionScene(source: SceneSource): boolean {
  return source.enabled && source.role === 'composition' && (source.kind === 'image' || !!source.frames?.some(frame => frame.enabled));
}
export function sceneConditioningIds(knowledge: SceneKnowledge): string[] {
  const sources = knowledge.sources.filter(canConditionScene);
  sources.sort((a, b) => Number(b.id === knowledge.anchorSourceId) - Number(a.id === knowledge.anchorSourceId));
  return [...new Set(sources.flatMap(source => source.kind === 'image' ? [source.assetId] : source.frames?.filter(frame => frame.enabled).map(frame => frame.assetId) ?? []))];
}
export function compileScenePrompt(knowledge: SceneKnowledge): string {
  if (knowledge.promptOverride.trim()) return knowledge.promptOverride.trim();
  const lines = [knowledge.brief.trim()];
  if (knowledge.preserve.product) lines.push('Preserve the referenced product identity: visible shape, color, materials and markings. Do not invent unseen branding or features.');
  if (knowledge.preserve.composition) lines.push('Preserve the composition of the first reference: relative object placement, apparent scale, surrounding furniture and spatial relationships. Keep the same scene contents.');
  for (const key of ['theme', 'lighting', 'palette'] as const) if (knowledge.look[key].trim()) lines.push(`${key[0].toUpperCase()}${key.slice(1)} direction: ${knowledge.look[key].trim()}`);
  const activeSources = new Set(knowledge.sources.filter(source => source.enabled).map(source => source.id));
  for (const fact of knowledge.facts) {
    if (!fact.text.trim()) continue;
    if (fact.sourceIds.length && !fact.sourceIds.some(sourceId => activeSources.has(sourceId))) continue;
    if (fact.certainty === 'unknown') lines.push(`Uncertain; do not invent: ${fact.text}`);
    else lines.push(`${fact.locked ? 'Preserve' : fact.certainty === 'observed' ? 'Observed' : 'Suggested interpretation'}: ${fact.text}`);
  }
  return lines.filter(Boolean).join('\n');
}
export function sceneEnvironmentRequest(knowledge: SceneKnowledge, name: string, sources = sceneConditioningIds(knowledge)): EnvironmentRequest {
  if (!sources.length && !knowledge.brief.trim() && !knowledge.promptOverride.trim()) throw new Error('Choose a composition reference or describe the scene before generating.');
  const request = environmentRequestSchema.parse({ name: name.trim() || 'Product scene', prompt: compileScenePrompt(knowledge), quality: knowledge.quality,
    ...(sources.length ? { sourceAssetIds: sources, referenceMode: 'follow' } : {}) });
  validateEnvironmentInput(request);
  return request;
}
function signature(value: unknown): string {
  const text = JSON.stringify(value); let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
export function sceneAnalysisSignature(knowledge: SceneKnowledge): string {
  return signature({ sources: knowledge.sources, brief: knowledge.brief, look: knowledge.look, preserve: knowledge.preserve,
    anchorSourceId: knowledge.anchorSourceId, lockedFacts: knowledge.facts.filter(fact => fact.locked) });
}
export function sceneKnowledgeSignature(knowledge: SceneKnowledge): string {
  const { layout: _layout, run: _run, analysisSignature: _analysis, ...inputs } = knowledge;
  return signature(inputs);
}
export function sceneJobMatchesRun(job: EnvironmentJob, run: NonNullable<SceneKnowledge['run']>): boolean {
  return job.id === run.id && Object.keys(environmentRequestSchema.shape).every(key => JSON.stringify(job[key as keyof EnvironmentRequest]) === JSON.stringify(run.request[key as keyof EnvironmentRequest]));
}
export function sceneGenerationPending(run: SceneKnowledge['run']): boolean {
  return !!run && (!run.job || ['submitting', 'running'].includes(run.job.status) || run.job.status === 'failed' && !!run.job.operationId && !run.job.terminalFailure);
}
