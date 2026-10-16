import { z } from 'zod';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const base = { id, projectId: id, name: z.string().trim().min(1).max(120) };
export const objectJobInputSchema = z.discriminatedUnion('stage', [
  z.object({ ...base, stage: z.literal('concept'), prompt: z.string().trim().min(1).max(4000), imageProvider: z.enum(['gemini', 'flux']).optional() }).strict(),
  z.object({ ...base, stage: z.literal('image'), sourceAssetId: id }).strict(),
  z.object({ ...base, stage: z.literal('mesh'), sourceAssetId: id }).strict(),
]);
export type ObjectJobInput = z.infer<typeof objectJobInputSchema>;
export type ObjectJob = ObjectJobInput & {
  status: 'running' | 'completed' | 'failed'; createdAt: string;
  sourceAssetId?: string; modelAssetId?: string; error?: string; errorCode?: string;
};
export function objectDimensions(size: [number, number, number], height: number): [number, number, number] {
  const dimensions = size.map(value => value / size[1] * height) as [number, number, number];
  if (!dimensions.every(value => Number.isFinite(value) && value >= .05 && value <= 20)) throw new Error('Choose a height that keeps every dimension between 0.05 and 20 meters.');
  return dimensions;
}
