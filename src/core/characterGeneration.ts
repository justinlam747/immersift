import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const characterJobInputSchema = z.object({
  id, projectId: id, name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(800),
}).strict();
export type CharacterJobInput = z.infer<typeof characterJobInputSchema>;
export type CharacterStage = 'generate' | 'check' | 'rig';
export type CharacterJob = CharacterJobInput & {
  status: 'running' | 'completed' | 'failed'; stage: CharacterStage;
  createdAt: string; progress: number; modelAssetId?: string;
  taskIds: Partial<Record<CharacterStage, string>>;
  submitting?: CharacterStage; error?: string; errorCode?: string; recoverable?: boolean;
};
export const CHARACTER_STAGES: Record<CharacterStage, string> = {
  generate: 'Generating character', check: 'Checking the skeleton', rig: 'Rigging character',
};
