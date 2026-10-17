import { z } from 'zod';
import { environmentSchema } from './environment';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const directorAgentSettingsSchema = z.object({
  mode: z.enum(['explore', 'generate', 'iterate']).default('generate'),
  strategy: z.enum(['faithful', 'creative']).default('faithful'),
  memoryEnabled: z.boolean().default(true),
  maxAttempts: z.number().int().min(1).max(3).default(2),
  maxCostUsd: z.number().min(.2).max(25).default(5),
}).strict();
export type DirectorAgentSettings = z.infer<typeof directorAgentSettingsSchema>;
export const defaultDirectorAgentSettings = (): DirectorAgentSettings => directorAgentSettingsSchema.parse({});
export const directorViewSchema = z.object({
  id, label: z.string().max(120), image: z.string().max(1_400_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/),
}).strict();
export type DirectorView = z.infer<typeof directorViewSchema>;
export const directorMemorySchema = z.object({
  id, text: z.string().trim().min(1).max(1000), kind: z.enum(['preference', 'lesson']),
  source: z.enum(['user', 'assessment']), locked: z.boolean(), updatedAt: z.string(),
}).strict();
export type DirectorMemory = z.infer<typeof directorMemorySchema>;
export const directorAssessmentSchema = z.object({
  summary: z.string().min(1).max(2000), confidence: z.enum(['low', 'medium', 'high']),
  criteria: z.array(z.object({
    criterion: z.enum(['fidelity', 'composition', 'appearance', 'artifacts', 'shot']),
    score: z.number().min(0).max(5), evidence: z.string().min(1).max(1000), viewIds: z.array(id).min(1).max(4),
  }).strict()).min(1).max(5),
  suggestions: z.array(z.string().min(1).max(500)).max(6),
  improvedPrompt: z.string().max(4000).optional(),
}).strict();
export type DirectorAssessment = z.infer<typeof directorAssessmentSchema>;
export interface DirectorToolTrace {
  id: string; name: string; status: 'completed' | 'failed'; at: string; durationMs: number;
  summary: string;
}
export interface DirectorAgentContext {
  settings: DirectorAgentSettings; memories: DirectorMemory[]; summary: string;
  recentTakes?: Pick<DirectorTake, 'id' | 'brief' | 'prompt' | 'strategy' | 'quality' | 'rating' | 'feedback' | 'assessment'>[];
}
export interface DirectorTake {
  id: string; projectId: string; executionId: string; brief: string; prompt: string;
  strategy: DirectorAgentSettings['strategy']; quality: 'standard' | 'draft'; referenceAssetIds: string[];
  model: string; estimatedCostUsd: number; createdAt: string;
  status: 'planned' | 'generating' | 'completed' | 'failed' | 'cancelled'; environment?: z.infer<typeof environmentSchema>;
  assessment?: DirectorAssessment; assessmentSignature?: string; rating?: number; feedback?: string;
}
export interface DirectorAgentProject {
  projectId: string; memories: DirectorMemory[]; summary: string;
  messages: { role: 'user' | 'assistant'; text: string }[]; takes: DirectorTake[];
  constraints: { canEdit: boolean; canGenerate: boolean }; nextActions: string[];
}
