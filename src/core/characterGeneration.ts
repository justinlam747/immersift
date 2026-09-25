import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const characterJobInputSchema = z.object({
  id, projectId: id, name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(800),
}).strict();
export type CharacterJobInput = z.infer<typeof characterJobInputSchema>;
export const CHARACTER_PIPELINE = 'fal-tripo-h3.1-meshy' as const;
export type CharacterStage = 'generate' | 'rig';
export type CharacterJob = CharacterJobInput & {
  status: 'running' | 'completed' | 'failed'; stage: CharacterStage | 'check';
  pipeline?: typeof CHARACTER_PIPELINE; generatedModelUrl?: string; rigModelUrl?: string;
  createdAt: string; progress: number; modelAssetId?: string;
  taskIds: Partial<Record<CharacterStage | 'check', string>>;
  submitting?: CharacterStage | 'check'; error?: string; errorCode?: string; recoverable?: boolean;
};
export const CHARACTER_STAGES: Record<CharacterJob['stage'], string> = {
  generate: 'Generating with Tripo H3.1', check: 'Checking the skeleton (legacy)', rig: 'Rigging with Meshy',
};
