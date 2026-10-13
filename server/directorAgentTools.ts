import { z } from 'zod';
import { applySceneThemeArgsSchema, directorActionSchema, directorSceneContext, matchCharacterLightingArgsSchema, probeSceneSurfaceArgsSchema, type DirectorAction, type DirectorInput, type DirectorTurn } from '../src/core/director';
import { defaultDirectorAgentSettings, directorAssessmentSchema } from '../src/core/directorAgent';
import { environmentCost, environmentRequestSchema, environmentSourceIds, validateEnvironmentInput, type EnvironmentJob } from '../src/core/environment';
import { sceneGenerationPending } from '../src/core/sceneKnowledge';
import { sceneAnalysisReferences, analyzeSceneKnowledge } from './sceneKnowledge';
import { directorReferenceInputs, routeDirectorReferences } from './directorReferences';
import { AppError, type FileStore } from './storage';
import type { DirectorAgentStore } from './directorAgentStore';
import { makeSceneTheme, sceneThemeSchema } from '../src/core/sceneTheme';
import { surfaceProbeSnapshotSchema } from '../src/core/surfaceProbes';
import { sceneSignature } from '../src/core/proposals';

const appearanceLimitation = 'Theme shaders preserve geometry and motion. Character lighting affects scene meshes; the splat can contain baked lighting and shadows that these settings cannot physically relight or remove.';

export function currentDirectorSurfaceProbes(input: DirectorInput) {
  if (!input.surfaceProbes) throw new AppError(409, 'DIRECTOR_PROBES_MISSING', 'No surface probes were captured. Refresh the scene view before probing.');
  const parsed = surfaceProbeSnapshotSchema.safeParse(input.surfaceProbes);
  if (!parsed.success) throw new AppError(400, 'DIRECTOR_PROBES_INVALID', 'The surface probe snapshot is invalid. Capture fresh probes from the scene view.');
  const snapshot = parsed.data;
  if (snapshot.projectId !== input.project.id || snapshot.signature !== sceneSignature(input.project) || Math.abs(snapshot.time - input.context.time) > .001)
    throw new AppError(409, 'DIRECTOR_PROBES_STALE', 'The surface probes belong to a different scene or playhead time. Refresh the scene view before probing.');
  if (new Set(snapshot.probes.map(probe => probe.id)).size !== snapshot.probes.length)
    throw new AppError(400, 'DIRECTOR_PROBES_INVALID', 'The surface probe IDs must be unique. Capture fresh probes from the scene view.');
  return snapshot;
}

export function directorSurfaceProbeAvailability(input: DirectorInput) {
  try {
    const snapshot = currentDirectorSurfaceProbes(input);
    return { status: 'available', projectId: snapshot.projectId, signature: snapshot.signature, time: snapshot.time, probes: snapshot.probes.map(({ id, label }) => ({ id, label })) };
  } catch (error) {
    return { status: 'unavailable', code: error instanceof AppError ? error.code : 'DIRECTOR_PROBES_INVALID', message: error instanceof Error ? error.message : 'Capture fresh surface probes.' };
  }
}

function directRequest(text: string) {
  return text.trim().replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+|(?:i|we) (?:want|need) (?:you )?to\s+|let['’]s\s+)?(?:please\s+)?/i, '');
}
export function assertWorldGenerationIntent(text: string) {
  const prohibited = /\b(?:do not|don['’]t|never|without|avoid|stop|cancel)\s+(?:\w+\s+){0,2}(?:(?:re)?generat|creat|build|mak)/i.test(text);
  const requested = text.split(/[,;.!?]|\b(?:and|then)\b/i).some(part => {
    const request = directRequest(part);
    // Bare/referential "make scene..." requests cannot authorize a paid
    // replacement. Require a creation qualifier or an explicit generation verb.
    // The requested output is the noun phrase before its modifiers. A "scene
    // prompt" is text; a "scene using this prompt" requests a world.
    const subject = request.replace(/^(?:generate|create|build|make|regenerate|retry)\b/i, '').split(/\b(?:for|with|using|from|based|about|to|in|of|at|inside)\b/i)[0];
    const ambiguousMake = /^make\b/i.test(request) && !/^make\s+(?:a|an|new|another|one)\b/i.test(request);
    const meta = /\b(?:prompts?|plans?|descriptions?|suggestions?|ideas?|instructions|text)\b/i.test(subject);
    return !meta && !ambiguousMake && /^(?:generate|create|build|make|regenerate|retry)\b/i.test(request) && /\b(scene|world|environment|set|take|attempt|room|interior|exterior|location|landscape|space|studio)\b/i.test(subject);
  });
  if (prohibited || !requested)
    throw new AppError(409, 'DIRECTOR_GENERATION_INTENT', 'Ask explicitly to generate a scene before starting a paid world request.');
}
function assertMemoryIntent(text: string) {
  const prohibited = /\b(?:do not|don['’]t|never|without|avoid|stop|cancel)\s+(?:\w+\s+){0,2}(?:remember|sav|stor)/i.test(text);
  const requested = text.split(/[.!?;]|\band\b/i).some(part => /^(?:remember\b|keep in mind\b|save\b.*\bpreference\b|(?:i|we)\s+(?:prefer|always)\b|always\s+\w)/i.test(directRequest(part)));
  if (prohibited || !requested) throw new AppError(409, 'DIRECTOR_MEMORY_INTENT', 'Save preferences only when the user asks to remember them.');
}

/** Tools propose changes; the existing Director execution path owns all scene mutations. */
export function directorAgentTools(store: FileStore, memory: DirectorAgentStore, input: DirectorInput, signal?: AbortSignal) {
  const settings = input.agent ?? defaultDirectorAgentSettings();
  const noGeneration = /\b(?:(?:do not|don['’]t|never|avoid|stop|cancel)\s+(?:re)?generat(?:e|ing|ion)\s+(?:anything|any\s+assets?)|without\s+(?:re)?generat(?:ing|ion)(?:\s+anything)?(?:[.,;!?]|$))/i.test(input.text);
  const actions: DirectorAction[] = [];
  const details: NonNullable<DirectorTurn['agent']> = { trace: [] };
  const assertActive = () => { if (signal?.aborted) throw new AppError(409, 'DIRECTOR_STOPPED', 'This request was stopped.'); };
  const assertMutation = () => {
    if (settings.mode === 'explore') throw new AppError(409, 'DIRECTOR_EXPLORE_ONLY', 'Explore can inspect and refine prompts. Switch to Generate once to change the scene.');
    if (input.executionId || sceneGenerationPending(input.project.sceneKnowledge?.run)) throw new AppError(409, 'DIRECTOR_ALREADY_RUNNING', 'Wait for the active generation or cancel it first.');
  };
  function stage(next: DirectorAction[]) {
    assertMutation();
    next = routeDirectorReferences(input, next);
    const merged = [...actions, ...next];
    if (noGeneration && merged.some(action => action.kind.startsWith('generate_'))) throw new AppError(409, 'DIRECTOR_GENERATION_INTENT', 'This request forbids generation. Apply appearance settings while preserving the existing assets and motion.');
    if (merged.length > 24) throw new AppError(400, 'DIRECTOR_ACTION_LIMIT', 'Use at most 24 scene actions in a turn.');
    const worlds = merged.filter(action => action.kind === 'generate_environment');
    if (worlds.length > 1) throw new AppError(400, 'DIRECTOR_WORLD_LIMIT', 'Generate one world at a time, then assess it before another attempt.');
    for (const world of worlds) {
      assertWorldGenerationIntent(input.text);
      validateEnvironmentInput(world);
      const available = new Set(directorReferenceInputs(input).map(ref => ref.assetId));
      if (environmentSourceIds(world).some(id => !available.has(id))) throw new AppError(400, 'DIRECTOR_REFERENCE_INVALID', 'Use only attached or enabled composition references.');
      const cost = environmentCost(world.quality, environmentSourceIds(world).length).usd;
      if (cost > settings.maxCostUsd) throw new AppError(409, 'DIRECTOR_BUDGET_LIMIT', 'The world exceeds the remaining generation budget. Choose Draft or increase the limit.');
    }
    actions.push(...next);
    return { status: 'planned', actions: next, instruction: 'These changes are planned; they have not been applied or submitted.' };
  }
  async function execute(name: string, raw: unknown) {
    assertActive();
    const started = Date.now(), toolId = crypto.randomUUID();
    try {
      let result: unknown;
      switch (name) {
        case 'inspect_scene':
          z.object({}).strict().parse(raw);
          result = { scene: directorSceneContext(input.project, input.context), surfaceProbes: directorSurfaceProbeAvailability(input), knowledge: input.project.sceneKnowledge, settings, references: directorReferenceInputs(input) };
          break;
        case 'capture_scene_views':
          z.object({}).strict().parse(raw);
          result = { views: input.agentViews?.length ? input.agentViews : input.image ? [{ id: 'current', label: 'Current scene view', image: input.image }] : [],
            limitation: 'Rendered views are visual evidence. Unseen geometry, physical dimensions and exact collision clearance cannot be established from images.' };
          break;
        case 'analyze_references': {
          z.object({}).strict().parse(raw);
          const knowledge = input.project.sceneKnowledge;
          if (!knowledge || !sceneAnalysisReferences(knowledge).length) throw new AppError(400, 'DIRECTOR_NO_REFERENCES', 'Add enabled Scene Knowledge references to analyze.');
          result = { facts: await analyzeSceneKnowledge(store, knowledge), lockedFacts: knowledge.facts.filter(fact => fact.locked) };
          break;
        }
        case 'search_memory': {
          const args = z.object({ query: z.string().max(1000).optional() }).strict().parse(raw);
          result = settings.memoryEnabled ? await memory.search(input.project.id, args.query ?? input.text) : [];
          break;
        }
        case 'update_memory': {
          const args = z.object({ text: z.string().trim().min(1).max(1000), kind: z.enum(['preference', 'lesson']).optional() }).strict().parse(raw);
          if (!settings.memoryEnabled) throw new AppError(409, 'DIRECTOR_MEMORY_DISABLED', 'Enable project memory before saving a memory.');
          // Durable preferences require an explicit user request, not a model's inference.
          assertMemoryIntent(input.text);
          await memory.remember(input.project.id, { text: args.text, kind: 'preference', source: 'user', locked: true }, input.sessionId);
          result = { status: 'saved', text: args.text };
          break;
        }
        case 'refine_world_prompt': {
          const args = z.object({ prompt: z.string().trim().min(1).max(4000), reason: z.string().trim().min(1).max(1000) }).strict().parse(raw);
          details.refinedPrompt = args.prompt; details.refinementReason = args.reason;
          result = { ...args, strategy: settings.strategy, status: 'draft', instruction: 'A prompt draft does not authorize world generation.' };
          break;
        }
        case 'generate_world': {
          const args = environmentRequestSchema.parse(raw);
          result = stage([{ ...args, kind: 'generate_environment' }]);
          break;
        }
        case 'get_world_status': {
          const args = z.object({ jobId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional() }).strict().parse(raw);
          let jobId = args.jobId;
          if (!jobId && input.executionId) {
            const record = await store.get<{ proposal: { projectId: string }; assetJobIds?: Record<string, { environment?: string }> }>('director-executions', input.executionId);
            if (record.proposal.projectId !== input.project.id) throw new AppError(409, 'DIRECTOR_SESSION_CHANGED', 'This execution belongs to another project.');
            jobId = Object.values(record.assetJobIds ?? {}).find(ids => ids.environment)?.environment;
          }
          jobId ??= input.project.sceneKnowledge?.run?.job?.id;
          if (!jobId) { result = { status: 'idle', message: 'No saved world generation is running.' }; break; }
          const job = await store.get<EnvironmentJob>('environments', jobId);
          if (job.projectId !== input.project.id) throw new AppError(409, 'DIRECTOR_SESSION_CHANGED', 'This job belongs to another project.');
          result = { id: job.id, status: job.status, operationId: job.operationId, error: job.error, environment: job.environment };
          break;
        }
        case 'apply_scene_actions': {
          const args = z.object({ actions: z.array(directorActionSchema).min(1).max(24) }).strict().parse(raw);
          result = stage(args.actions);
          break;
        }
        case 'apply_scene_theme': {
          const args = applySceneThemeArgsSchema.parse(raw);
          const theme = args.preset === 'neutral' && !Object.keys(args.overrides ?? {}).length ? null
            : sceneThemeSchema.parse({ ...makeSceneTheme(args.preset, args.strength ?? 1), ...args.overrides });
          result = { ...stage([{ kind: 'set_scene_theme', theme }]), limitation: appearanceLimitation };
          break;
        }
        case 'match_character_lighting': {
          const args = matchCharacterLightingArgsSchema.parse(raw);
          result = { ...stage([{ kind: 'set_character_lighting', lighting: args.lighting }]), reason: args.reason, limitation: appearanceLimitation };
          break;
        }
        case 'probe_scene_surface': {
          const args = probeSceneSurfaceArgsSchema.parse(raw), snapshot = currentDirectorSurfaceProbes(input);
          const probes = args.probeId ? snapshot.probes.filter(probe => probe.id === args.probeId) : snapshot.probes;
          if (args.probeId && !probes.length) throw new AppError(400, 'DIRECTOR_PROBE_UNKNOWN', 'Choose a probe ID from inspect_scene. Arbitrary rays are not available in this server tool.');
          result = { ...snapshot, probes, limitation: 'These are captured client ray intersections at the recorded scene time. Splat hits are approximate; a miss does not prove free space. Prefer collider or mesh hits. Raycasting is not ray tracing and does not simulate lighting or collision safety.' };
          break;
        }
        case 'assess_scene_style':
        case 'assess_scene': {
          const args = z.object({ assessment: directorAssessmentSchema }).strict().parse(raw);
          const views = new Set(input.agentViews?.length ? input.agentViews.map(view => view.id) : input.image ? ['current'] : []);
          if (args.assessment.criteria.some(criterion => criterion.viewIds.some(id => !views.has(id)))) throw new AppError(400, 'DIRECTOR_ASSESSMENT_EVIDENCE', 'Assessment evidence must cite supplied scene views.');
          details.assessment = args.assessment; result = { status: 'assessed', assessment: args.assessment,
            ...(name === 'assess_scene_style' ? { limitation: appearanceLimitation } : {}) };
          break;
        }
        default: throw new AppError(400, 'DIRECTOR_UNKNOWN_TOOL', 'Choose a supported Director tool.');
      }
      assertActive();
      details.trace.push({ id: toolId, name, status: 'completed', at: new Date().toISOString(), durationMs: Date.now() - started, summary: name.replaceAll('_', ' ') });
      await memory.recordEvent(input.project.id, { action: name, status: 'completed', actorId: input.sessionId });
      return result;
    } catch (error) {
      details.trace.push({ id: toolId, name, status: 'failed', at: new Date().toISOString(), durationMs: Date.now() - started, summary: error instanceof Error ? error.message : 'Tool failed.' });
      await memory.recordEvent(input.project.id, { action: name, status: 'failed', actorId: input.sessionId, code: error instanceof AppError ? error.code : 'DIRECTOR_TOOL_FAILED' });
      throw error;
    }
  }
  return { execute, actions, details };
}
