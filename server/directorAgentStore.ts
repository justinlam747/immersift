import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { directorAssessmentSchema, directorMemorySchema, type DirectorAgentProject, type DirectorMemory, type DirectorTake } from '../src/core/directorAgent';
import { environmentSchema, MAX_ENVIRONMENT_REFERENCES } from '../src/core/environment';
import { AppError, type FileStore } from './storage';

const MAX_MEMORIES = 32, MAX_MESSAGES = 100, MAX_TAKES = 30, MAX_EVENTS = 100, MAX_SUMMARY = 12_000;
const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const mediaData = /data:[^\s;,]+;base64,[a-zA-Z0-9+/=\r\n]+/g;
const textSchema = (max: number) => z.string().trim().min(1).max(max).refine(text => !/data:[^\s;,]+;base64,/.test(text), 'Store asset IDs instead of media data.');
const optionalTextSchema = (max: number) => z.string().trim().max(max).refine(text => !/data:[^\s;,]+;base64,/.test(text), 'Store asset IDs instead of media data.');
const memoryInputSchema = z.object({
  id: idSchema.optional(), text: textSchema(1000), kind: z.enum(['preference', 'lesson']).optional(),
  source: z.enum(['user', 'assessment']).optional(), locked: z.boolean().optional(),
}).strict();
export type DirectorMemoryInput = z.infer<typeof memoryInputSchema>;
const takeSchema = z.object({
  id: idSchema, projectId: idSchema, executionId: idSchema, brief: textSchema(6000), prompt: optionalTextSchema(4000),
  strategy: z.enum(['faithful', 'creative']), quality: z.enum(['standard', 'draft']),
  referenceAssetIds: z.array(idSchema).max(MAX_ENVIRONMENT_REFERENCES).refine(ids => new Set(ids).size === ids.length),
  model: textSchema(100), estimatedCostUsd: z.number().finite().min(0).max(100), createdAt: z.iso.datetime(),
  status: z.enum(['planned', 'generating', 'completed', 'failed', 'cancelled']), environment: environmentSchema.optional(),
  assessment: directorAssessmentSchema.optional(), assessmentSignature: z.string().min(1).max(128).optional(),
  rating: z.number().int().min(1).max(5).optional(), feedback: optionalTextSchema(2000).optional(),
}).strict();
const takePatchSchema = takeSchema.pick({ status: true, environment: true, assessment: true, assessmentSignature: true, rating: true, feedback: true }).partial().strict();
const messageSchema = z.object({ role: z.enum(['user', 'assistant']), text: textSchema(6000) }).strict();
const eventInputSchema = z.object({
  actorId: idSchema.default('agent'), action: z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/), status: z.enum(['completed', 'failed']),
  code: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(), memoryId: idSchema.optional(), takeId: idSchema.optional(),
}).strict();
export type DirectorAgentEventInput = z.input<typeof eventInputSchema>;
export interface DirectorAgentEvent extends z.output<typeof eventInputSchema> {
  id: string; at: string; state: { memories: number; messages: number; takes: number };
}
const eventSchema = eventInputSchema.extend({
  id: idSchema, at: z.iso.datetime(), state: z.object({ memories: z.number().int().min(0), messages: z.number().int().min(0), takes: z.number().int().min(0) }).strict(),
}).strict();
const projectSchema = z.object({
  projectId: idSchema, memories: z.array(directorMemorySchema).max(MAX_MEMORIES), summary: z.string().max(MAX_SUMMARY),
  messages: z.array(messageSchema).max(MAX_MESSAGES), takes: z.array(takeSchema).max(MAX_TAKES),
  constraints: z.object({ canEdit: z.boolean(), canGenerate: z.boolean() }).strict(), nextActions: z.array(textSchema(500)).max(12),
  events: z.array(eventSchema).max(MAX_EVENTS).default([]),
}).strict();
type ProjectRecord = z.infer<typeof projectSchema>;
// FileStore serializes individual reads/writes. This queue also protects read-modify-write
// transactions across service instances pointing at the same project file.
const operations = new Map<string, Promise<unknown>>();
const immutableTakeKeys = ['id', 'projectId', 'executionId', 'brief', 'prompt', 'strategy', 'quality', 'referenceAssetIds', 'model', 'estimatedCostUsd', 'createdAt'] as const;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success || /data:[^\s;,]+;base64,/.test(JSON.stringify(result.data))) throw new AppError(400, 'INVALID_DIRECTOR_RECORD', 'Invalid Director memory or take data.');
  return result.data;
}
function publicProject(record: ProjectRecord): DirectorAgentProject {
  const { events: _events, ...project } = record;
  return structuredClone(project);
}

/** Durable project memory, conversation decisions, and generation provenance. */
export class DirectorAgentStore {
  constructor(private readonly store: FileStore) {}

  private async exclusive<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    parse(idSchema, projectId);
    const key = path.resolve(this.store.file('director-agent-projects', projectId));
    const operation = (operations.get(key) ?? Promise.resolve()).catch(() => undefined).then(action);
    operations.set(key, operation);
    try { return await operation; } finally { if (operations.get(key) === operation) operations.delete(key); }
  }

  private async read(projectId: string): Promise<ProjectRecord> {
    try {
      const record = parse(projectSchema, await this.store.get<unknown>('director-agent-projects', projectId));
      if (record.projectId !== projectId) throw new AppError(409, 'DIRECTOR_PROJECT_MISMATCH', 'The Director record belongs to another project.');
      return record;
    } catch (error) {
      if (!(error instanceof AppError && error.status === 404)) throw error;
      return { projectId, memories: [], summary: '', messages: [], takes: [], constraints: { canEdit: true, canGenerate: true }, nextActions: [], events: [] };
    }
  }

  private appendEvent(record: ProjectRecord, input: DirectorAgentEventInput) {
    record.events.push({ ...parse(eventInputSchema, input), id: randomUUID(), at: new Date().toISOString(),
      state: { memories: record.memories.length, messages: record.messages.length, takes: record.takes.length } });
    record.events = record.events.slice(-MAX_EVENTS);
  }

  private async mutate(projectId: string, event: Omit<DirectorAgentEventInput, 'status'>, change: (record: ProjectRecord, event: Omit<DirectorAgentEventInput, 'status'>) => void): Promise<DirectorAgentProject> {
    return this.exclusive(projectId, async () => {
      const record = await this.read(projectId), next = structuredClone(record);
      try {
        change(next, event);
        this.appendEvent(next, { ...event, status: 'completed' });
        await this.store.put('director-agent-projects', projectId, parse(projectSchema, next));
        return publicProject(next);
      } catch (error) {
        this.appendEvent(record, { ...event, status: 'failed', code: error instanceof AppError ? error.code : 'DIRECTOR_STORAGE_FAILED' });
        await this.store.put('director-agent-projects', projectId, record).catch(() => undefined);
        throw error;
      }
    });
  }

  async get(projectId: string): Promise<DirectorAgentProject> {
    return this.exclusive(projectId, async () => publicProject(await this.read(projectId)));
  }

  async remember(projectId: string, input: DirectorMemoryInput, actorId = 'user'): Promise<DirectorAgentProject> {
    parse(idSchema, actorId);
    return this.mutate(projectId, { actorId, action: 'remember' }, (record, event) => {
      const value = parse(memoryInputSchema, input);
      const existing = value.id ? record.memories.find(memory => memory.id === value.id) : undefined;
      if (value.id && !existing) throw new AppError(404, 'DIRECTOR_MEMORY_NOT_FOUND', 'This memory no longer exists.');
      if (actorId === 'agent' && existing && (existing.locked || existing.source === 'user')) {
        throw new AppError(409, 'DIRECTOR_MEMORY_PROTECTED', 'Agent observations cannot change user or locked memories.');
      }
      const source = actorId === 'agent' ? 'assessment' : value.source ?? 'user';
      const memory: DirectorMemory = { id: existing?.id ?? randomUUID(), text: value.text,
        kind: source === 'assessment' ? 'lesson' : value.kind ?? existing?.kind ?? 'preference', source,
        locked: actorId === 'agent' ? false : value.locked ?? existing?.locked ?? false,
        updatedAt: new Date().toISOString() };
      event.memoryId = memory.id;
      if (existing) record.memories[record.memories.indexOf(existing)] = memory;
      else {
        if (record.memories.length >= MAX_MEMORIES) {
          const candidates = record.memories.filter(item => !item.locked && (actorId !== 'agent' || item.source === 'assessment'));
          candidates.sort((a, b) => Number(a.source === 'user') - Number(b.source === 'user') || a.updatedAt.localeCompare(b.updatedAt));
          if (!candidates.length) throw new AppError(409, 'DIRECTOR_MEMORY_LIMIT', 'All memory slots are protected. Forget a memory before adding another.');
          record.memories = record.memories.filter(item => item.id !== candidates[0].id);
        }
        record.memories.push(memory);
      }
    });
  }

  async forget(projectId: string, memoryId: string): Promise<DirectorAgentProject> {
    parse(idSchema, memoryId);
    return this.mutate(projectId, { actorId: 'user', action: 'forget', memoryId }, record => {
      record.memories = record.memories.filter(memory => memory.id !== memoryId);
    });
  }

  async clearConversation(projectId: string): Promise<DirectorAgentProject> {
    return this.mutate(projectId, { actorId: 'user', action: 'clear_conversation' }, record => { record.messages = []; record.summary = ''; });
  }

  async recordTurn(projectId: string, userText: string, assistantText: string): Promise<DirectorAgentProject> {
    return this.mutate(projectId, { actorId: 'agent', action: 'record_turn' }, record => {
      const messages = [parse(messageSchema, { role: 'user', text: userText.replace(mediaData, '[media omitted]') }),
        parse(messageSchema, { role: 'assistant', text: assistantText.replace(mediaData, '[media omitted]') })];
      record.messages.push(...messages);
      const old = record.messages.splice(0, Math.max(0, record.messages.length - MAX_MESSAGES));
      if (old.length) {
        const lines = [...record.summary.split('\n').filter(Boolean), ...old.map(message => `${message.role === 'user' ? 'User' : 'Director'}: ${message.text.replace(/\s+/g, ' ').slice(0, 240)}`)];
        while (lines.join('\n').length > MAX_SUMMARY) lines.shift();
        record.summary = lines.join('\n');
      }
    });
  }

  async search(projectId: string, query: string, limit = 12): Promise<DirectorMemory[]> {
    const project = await this.get(projectId);
    const tokens = [...new Set(query.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter(token => token.length > 2).slice(0, 40);
    const ranked = project.memories.map(memory => ({ memory,
      priority: memory.source === 'user' && memory.locked ? 2 : memory.source === 'user' && memory.kind === 'preference' ? 1 : 0,
      score: tokens.reduce((score, token) => score + Number(memory.text.toLocaleLowerCase().includes(token)), 0),
    })).filter(item => !tokens.length || item.score > 0 || item.priority === 2);
    ranked.sort((a, b) => b.priority - a.priority || b.score - a.score || b.memory.updatedAt.localeCompare(a.memory.updatedAt));
    const authoritative = ranked.filter(item => item.priority === 2);
    const remainingLimit = Math.min(MAX_MEMORIES - authoritative.length, Math.max(1, Math.floor(limit) || 12));
    return [...authoritative, ...ranked.filter(item => item.priority !== 2).slice(0, remainingLimit)].map(item => item.memory);
  }

  async saveTake(take: DirectorTake): Promise<DirectorAgentProject> {
    // Validate the project ID before deriving a storage path; validate the rest inside
    // the transaction so invalid writes are represented in the audit trail.
    parse(idSchema, take.projectId);
    return this.mutate(take.projectId, { actorId: 'agent', action: 'save_take' }, (record, event) => {
      const value = parse(takeSchema, take), existing = record.takes.find(item => item.id === value.id);
      event.takeId = value.id;
      if (existing) {
        this.requireTakeIdentity(existing, value);
        record.takes[record.takes.indexOf(existing)] = parse(takeSchema, { ...existing, ...value });
      } else {
        if (record.takes.length >= MAX_TAKES) {
          const removable = record.takes.find(item => item.status !== 'generating');
          if (!removable) throw new AppError(409, 'DIRECTOR_TAKE_LIMIT', 'Finish an active generation before saving another take.');
          record.takes = record.takes.filter(item => item.id !== removable.id);
        }
        record.takes.push(value);
      }
    });
  }

  private requireTakeIdentity(existing: DirectorTake, incoming: DirectorTake) {
    if (immutableTakeKeys.some(key => JSON.stringify(existing[key]) !== JSON.stringify(incoming[key]))) {
      throw new AppError(409, 'DIRECTOR_TAKE_CONFLICT', 'A saved take must retain its original generation inputs.');
    }
  }

  async updateTake(projectId: string, takeId: string, patch: Partial<DirectorTake>): Promise<DirectorAgentProject> {
    parse(idSchema, takeId);
    return this.mutate(projectId, { actorId: 'rating' in patch || 'feedback' in patch ? 'user' : 'agent', action: 'update_take', takeId }, record => {
      const value = parse(takePatchSchema, patch), index = record.takes.findIndex(take => take.id === takeId);
      if (index < 0) throw new AppError(404, 'DIRECTOR_TAKE_NOT_FOUND', 'This take no longer exists.');
      record.takes[index] = parse(takeSchema, { ...record.takes[index], ...value });
    });
  }

  async recordEvent(projectId: string, input: DirectorAgentEventInput): Promise<void> {
    const event = parse(eventInputSchema, input);
    await this.exclusive(projectId, async () => {
      const record = await this.read(projectId);
      this.appendEvent(record, event);
      await this.store.put('director-agent-projects', projectId, record);
    });
  }

  async events(projectId: string): Promise<DirectorAgentEvent[]> {
    return this.exclusive(projectId, async () => structuredClone((await this.read(projectId)).events));
  }
}
