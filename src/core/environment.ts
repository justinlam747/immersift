import { z } from 'zod';

export const MAX_ENVIRONMENT_SPLATS = 2_000_000;
export const MAX_ENVIRONMENT_REFERENCES = 8;
export const MAX_ENVIRONMENT_MESH_BYTES = 250_000_000;
export const MAX_ENVIRONMENT_IMPORT_BYTES = 512_000_000;
export const ENVIRONMENT_MESH_COST = { credits: 3500, usd: 2.80 };

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const vector = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
export const environmentRequestSchema = z.object({
  name: z.string().trim().min(1).max(120), prompt: z.string().trim().max(4000),
  sourceAssetId: id.optional(), quality: z.enum(['standard', 'draft']).default('standard'),
  sourceAssetIds: z.array(id).min(1).max(MAX_ENVIRONMENT_REFERENCES).refine(ids => new Set(ids).size === ids.length, 'Choose each reference image once.').optional(),
  referenceMode: z.literal('follow').optional(),
}).strict();
export const environmentSchema = z.object({
  assetId: id, colliderAssetId: id.optional(), thumbnailAssetId: id.optional(), meshAssetId: id.optional(),
  format: z.enum(['spz', 'ply', 'splat', 'glb']).optional(),
  renderMode: z.enum(['splat', 'mesh']).optional(),
  name: z.string().min(1).max(120), position: vector, rotation: vector,
  scale: z.number().finite().min(.001).max(1000),
  metricScale: z.number().finite().positive().max(1000).default(1), groundOffset: z.number().finite().min(-10000).max(10000).default(0),
  bounds: z.object({ min: vector, max: vector }).optional(),
  provenance: environmentRequestSchema.extend({ worldId: id.optional(), model: z.string().max(100), source: z.enum(['worldlabs', 'imported']).optional(), filename: z.string().min(1).max(255).optional() }),
}).strict()
  .refine(environment => environment.provenance.source === 'imported' || !!environment.provenance.worldId, 'Generated environments must include their World Labs world ID.')
  .refine(environment => environment.renderMode !== 'mesh' || !!environment.meshAssetId, 'Generate an environment mesh before switching to mesh view.')
  .refine(environment => environment.format !== 'glb' || environment.renderMode === 'mesh' && environment.meshAssetId === environment.assetId && environment.provenance.source === 'imported', 'Imported GLB environments must use their uploaded mesh asset.');
export type Environment = z.infer<typeof environmentSchema>;
export type EnvironmentRequest = z.infer<typeof environmentRequestSchema>;
export function environmentSourceIds(input: Pick<EnvironmentRequest, 'sourceAssetId' | 'sourceAssetIds'>): string[] {
  return input.sourceAssetIds ?? (input.sourceAssetId ? [input.sourceAssetId] : []);
}
export function validateEnvironmentInput(input: EnvironmentRequest) {
  if (input.sourceAssetId && input.sourceAssetIds) throw new Error('Choose a single reference or a reference image list, not both.');
  const sources = environmentSourceIds(input);
  if (input.sourceAssetIds && (!sources.length || sources.length > MAX_ENVIRONMENT_REFERENCES || new Set(sources).size !== sources.length)) throw new Error('Choose one to eight distinct reference images.');
  if (!sources.length && (!input.prompt.trim() || input.referenceMode === 'follow')) throw new Error('Choose a reference image or describe the environment.');
}
export const environmentMonitorSchema = z.object({
  stage: z.enum(['submitting', 'generating', 'downloading', 'ready', 'failed']),
  model: z.string().max(100).optional(),
  submittedAt: z.string().optional(), providerCompletedAt: z.string().optional(), finishedAt: z.string().optional(), lastCheckedAt: z.string().optional(),
  progressPercent: z.number().finite().min(0).max(100).optional(), providerStatus: z.string().max(200).optional(),
  estimateMinMs: z.number().finite().positive().optional(), estimateMaxMs: z.number().finite().positive().optional(),
}).strict();
export interface EnvironmentJob extends EnvironmentRequest {
  monitor?: z.infer<typeof environmentMonitorSchema>;
  id: string; projectId: string; status: 'submitting' | 'running' | 'completed' | 'failed';
  assets?: { splat?: string; collider?: string; thumbnail?: string };
  createdAt: string; operationId?: string; environment?: Environment; error?: string; terminalFailure?: boolean;
}
export interface EnvironmentMeshJob {
  id: string; worldId: string; status: 'submitting' | 'running' | 'completed' | 'failed';
  createdAt: string; operationId?: string; assetId?: string; error?: string;
}
export function environmentCost(quality: EnvironmentRequest['quality'], referenceCount = 1) {
  const credits = (quality === 'draft' ? 150 : 1500) + (referenceCount > 1 ? 100 : 80);
  return { model: quality === 'draft' ? 'marble-1.0-draft' : 'marble-1.1', credits, usd: credits / 1250 };
}
