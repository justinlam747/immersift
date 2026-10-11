import { z } from 'zod';

export const MAX_ENVIRONMENT_SPLATS = 2_000_000;

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const vector = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
export const environmentRequestSchema = z.object({
  name: z.string().trim().min(1).max(120), prompt: z.string().trim().max(4000),
  sourceAssetId: id.optional(), quality: z.enum(['standard', 'draft']).default('standard'),
  referenceMode: z.literal('follow').optional(),
}).strict();
export const environmentSchema = z.object({
  assetId: id, colliderAssetId: id.optional(), thumbnailAssetId: id.optional(),
  name: z.string().min(1).max(120), position: vector, rotation: vector,
  scale: z.number().finite().min(.001).max(1000),
  metricScale: z.number().finite().positive().max(1000).default(1), groundOffset: z.number().finite().min(-10000).max(10000).default(0),
  bounds: z.object({ min: vector, max: vector }).optional(),
  provenance: environmentRequestSchema.extend({ worldId: id, model: z.string().max(100) }),
}).strict();
export type Environment = z.infer<typeof environmentSchema>;
export type EnvironmentRequest = z.infer<typeof environmentRequestSchema>;
export function validateEnvironmentInput(input: EnvironmentRequest) {
  if (!input.sourceAssetId && (!input.prompt.trim() || input.referenceMode === 'follow')) throw new Error('Choose a reference image or describe the environment.');
}
export interface EnvironmentJob extends EnvironmentRequest {
  id: string; projectId: string; status: 'submitting' | 'running' | 'completed' | 'failed';
  assets?: { splat?: string; collider?: string; thumbnail?: string };
  createdAt: string; operationId?: string; environment?: Environment; error?: string;
}
export function environmentCost(quality: EnvironmentRequest['quality']) {
  return { model: quality === 'draft' ? 'marble-1.0-draft' : 'marble-1.1', credits: quality === 'draft' ? 230 : 1580,
    usd: (quality === 'draft' ? 230 : 1580) / 1250 };
}
