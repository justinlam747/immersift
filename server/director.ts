import { z } from 'zod';
import { applyDirectorActions, prepareDirectorActions, directorInputSchema, directorResponseSchema, rebaseMotion, type DirectorExecution, type DirectorProposal, type DirectorTurn, type DirectorSnapshotBindings } from '../src/core/director';
import { HUMANOID_ID, parseProject, uid, type Project } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { AppError, type FileStore } from './storage';
import type { Providers } from './providers';
import type { MotionJobs } from './motionJobs';
import type { MotionJob } from '../src/core/api';
import type { DirectorAssets, DirectorAssetJobIds } from './directorAssets';
import { directorTargetContext, resolveDirectorMotionTargets } from '../src/core/directorTargets';
import { routeDirectorReferences, validateDirectorReferences } from './directorReferences';
import { environmentCost, environmentSourceIds } from '../src/core/environment';
import { defaultDirectorAgentSettings } from '../src/core/directorAgent';
import { DirectorAgentStore } from './directorAgentStore';
import { assertWorldGenerationIntent, directorAgentTools } from './directorAgentTools';
import { CHARACTER_PIPELINE, LEGACY_FAL_CHARACTER_PIPELINE, type CharacterJob } from '../src/core/characterGeneration';

interface ExecutionRecord extends DirectorExecution { project: Project; motionJobIds: Record<string, string>; assetJobIds?: Record<string, DirectorAssetJobIds> }
export const directorDecisionSchema = z.object({ sessionId: z.string().max(80), revision: z.number().int().positive(), decision: z.enum(['approve', 'cancel', 'applied', 'refresh']), project: z.unknown() }).strict();
export class Director {
  private locks = new Map<string, Promise<unknown>>();
  readonly agent: DirectorAgentStore;
  constructor(private store: FileStore, private providers: Providers, private motion: Pick<MotionJobs, 'create' | 'get'>, private assets?: DirectorAssets) { this.agent = new DirectorAgentStore(store); }
  private async exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn); this.locks.set(key, next);
    try { return await next; } finally { if (this.locks.get(key) === next) this.locks.delete(key); }
  }
  async recover() {
    for (const record of await this.store.list<ExecutionRecord>('director-executions')) {
      if (record.status === 'running') {
        record.status = 'failed'; record.error = 'The server restarted during preparation. Review the request and retry; nothing was applied.';
        await this.store.put('director-executions', record.id, record);
      }
      await this.syncTake(record);
    }
  }
  async turn(raw: unknown, signal?: AbortSignal): Promise<DirectorTurn> {
    const parsed = directorInputSchema.parse(raw), input = directorTargetContext({ ...parsed, project: parseProject(JSON.stringify(parsed.project)) });
    return this.exclusive(input.sessionId, async () => {
      await validateDirectorReferences(this.store, input);
      const active = input.executionId ? await this.get(input.executionId) : undefined;
      if (active && (active.proposal.projectId !== input.project.id || active.proposal.sessionId !== input.sessionId)) throw new AppError(409, 'DIRECTOR_SESSION_CHANGED', 'This execution belongs to another conversation.');
      const source = 'live' as const;
      if (!this.providers.configured.gemini) throw new AppError(503, 'GEMINI_NOT_CONFIGURED', 'Configure GEMINI_API_KEY on the server to use Director for this request.');
      const tools = directorAgentTools(this.store, this.agent, input, signal);
      const settings = input.agent ?? defaultDirectorAgentSettings();
      const saved = input.agent && settings.memoryEnabled ? await this.agent.get(input.project.id) : undefined;
      const response = input.agent && this.providers.directorAgent
        ? await this.providers.directorAgent({ ...input, messages: input.messages.length ? input.messages : saved?.messages.slice(-30) ?? [] }, { settings, memories: saved ? await this.agent.search(input.project.id, input.text) : [], summary: saved?.summary ?? '',
          recentTakes: saved?.takes.filter(take => take.status === 'completed').slice(-4).map(({ id, brief, prompt, strategy, quality, rating, feedback, assessment }) => ({ id, brief, prompt, strategy, quality, rating, feedback, assessment })) }, tools.execute, signal)
        : await this.providers.director(input);
      if (signal?.aborted) throw new AppError(409, 'DIRECTOR_STOPPED', 'This request was stopped.');
      const result = directorResponseSchema.parse(tools.actions.length ? { kind: 'proposal', message: response.message, actions: tools.actions } : response);
      const finish = async (turn: DirectorTurn) => {
        if (input.agent) {
          turn.agent = tools.details;
          if (settings.memoryEnabled) await this.agent.recordTurn(input.project.id, input.text, turn.message);
        }
        return turn;
      };
      if (result.kind === 'message') return finish({ message: result.message, source });
      if (settings.mode === 'explore' && input.agent) return finish({ message: `${result.message} Explore mode keeps this as a suggestion; no scene changes were started.`, source });
      if (active?.status === 'running') return { message: 'I am still preparing your approved request. You can keep editing and talking with me. Cancel that request before starting another scene change.' };
      try { result.actions = tools.actions.length ? resolveDirectorMotionTargets(input, result.actions) : routeDirectorReferences(input, resolveDirectorMotionTargets(input, result.actions)); applyDirectorActions(input.project, result.actions, {}, true); }
      catch (error) { return finish({ message: `I need to adjust that plan before applying it. ${(error as Error).message}` }); }
      if (input.agent && this.providers.directorAgent && result.actions.some(action => action.kind === 'generate_environment')) assertWorldGenerationIntent(input.text);
      // These are server asset IDs, not model-provided URLs or arbitrary files.
      for (const action of result.actions) if (action.kind === 'create_object') await Promise.all(action.spec.referenceAssetIds.map(id => this.store.requireAsset(id, 'reference')));
      for (const action of result.actions) {
        const sources = action.kind === 'generate_environment' ? environmentSourceIds(action) : action.kind === 'generate_object' && action.sourceAssetId ? [action.sourceAssetId] : [];
        await Promise.all(sources.map(id => this.store.requireAsset(id, 'reference')));
      }
      for (const prior of await this.store.list<DirectorProposal>('director-proposals')) if (prior.sessionId === input.sessionId && prior.status === 'pending') {
        await this.store.put('director-proposals', prior.id, { ...prior, status: 'cancelled' });
        const take = (await this.agent.get(prior.projectId)).takes.find(take => take.id === prior.id);
        if (take) await this.agent.updateTake(prior.projectId, prior.id, { status: 'cancelled' });
      }
      const proposal: DirectorProposal = { id: uid(), sessionId: input.sessionId, projectId: input.project.id, revision: 1, baseSignature: sceneSignature(input.project), summary: result.message, actions: result.actions, status: 'pending', source };
      if (input.agent) for (const action of result.actions) if (action.kind === 'generate_environment') {
        const cost = environmentCost(action.quality, environmentSourceIds(action).length);
        if (cost.usd > settings.maxCostUsd) throw new AppError(409, 'DIRECTOR_BUDGET_LIMIT', 'This generation exceeds the remaining budget. Choose Draft or increase the limit.');
        await this.agent.saveTake({ id: proposal.id, executionId: proposal.id, projectId: input.project.id, brief: input.agentTask?.kind === 'iteration' ? input.agentTask.brief : input.text, prompt: action.prompt,
          strategy: settings.strategy, quality: action.quality, referenceAssetIds: environmentSourceIds(action), model: cost.model,
          estimatedCostUsd: cost.usd, createdAt: new Date().toISOString(), status: 'planned' });
      }
      await this.store.put('director-proposals', proposal.id, proposal);
      return finish({ message: result.message, proposal, source });
    });
  }
  async get(id: string): Promise<DirectorExecution> {
    const { project, motionJobIds: _jobs, assetJobIds: _assets, ...result } = await this.store.get<ExecutionRecord>('director-executions', id);
    await this.syncTake(result);
    if (result.status === 'ready') {
      const snapshot: DirectorSnapshotBindings = { placements: {}, motionOffsets: {} };
      let before = project;
      for (const [index, action] of result.proposal.actions.entries()) {
        if (action.kind === 'generate_motion') snapshot.motionOffsets[index] = before.objects.find(object => object.id === (action.objectId ?? HUMANOID_ID))?.globalPosition ?? [0, 0, 0];
        const prepared = prepareDirectorActions(before, [action], result.animations[index] ? { 0: result.animations[index] } : {}, false, result.generatedObjects?.[index] ? { 0: result.generatedObjects[index] } : {});
        if (prepared.placement) snapshot.placements[index] = prepared.placement;
        before = prepared.project;
      }
      result.snapshot = snapshot;
    }
    return result;
  }
  private async syncTake(result: DirectorExecution) {
    if (!result.proposal.actions.some(action => action.kind === 'generate_environment')) return;
    const take = (await this.agent.get(result.proposal.projectId)).takes.find(take => take.id === result.id);
    if (!take) return;
    const environment = Object.values(result.generatedObjects ?? {}).find(value => value.environment)?.environment;
    const status = result.status === 'cancelled' ? 'cancelled' : environment ? 'completed' : result.status === 'failed' ? 'failed' : 'generating';
    if (take.status !== status || environment && !take.environment) await this.agent.updateTake(take.projectId, take.id, { status, ...(environment ? { environment } : {}) });
  }
  async proposal(id: string) { return this.store.get<DirectorProposal>('director-proposals', id); }
  async decide(id: string, raw: unknown): Promise<DirectorExecution> {
    const input = directorDecisionSchema.parse(raw); let project = parseProject(JSON.stringify(input.project)), approvalValidated = false;
    return this.exclusive(id, async () => {
      const proposal = await this.proposal(id);
      if (proposal.sessionId !== input.sessionId || proposal.projectId !== project.id) throw new AppError(409, 'DIRECTOR_SESSION_CHANGED', 'Return to the project and conversation that created this proposal.');
      if (proposal.revision !== input.revision) throw new AppError(409, 'DIRECTOR_REVISION_CHANGED', 'This proposal was revised. Review the latest version before approving.');
      let existing: ExecutionRecord | undefined;
      try { existing = await this.store.get<ExecutionRecord>('director-executions', id); }
      catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
      if (proposal.status === 'applied') return this.get(id);
      if (proposal.status === 'cancelled') throw new AppError(409, 'DIRECTOR_CANCELLED', 'This proposal was cancelled. Ask for a new plan.');
      if (input.decision === 'cancel') {
        const record: ExecutionRecord = { ...existing, id, project, proposal: { ...proposal, status: 'cancelled' }, animations: existing?.animations ?? {}, motionJobIds: existing?.motionJobIds ?? {}, status: 'cancelled' };
        await this.store.put('director-proposals', id, record.proposal); await this.store.put('director-executions', id, record); return this.get(id);
      }
      if (input.decision === 'applied') {
        if (existing?.status !== 'ready') throw new AppError(409, 'DIRECTOR_NOT_READY', 'The result is not ready to apply.');
        existing.proposal.status = 'applied'; existing.status = 'applied';
        await this.store.put('director-proposals', id, existing.proposal); await this.store.put('director-executions', id, existing); return this.get(id);
      }
      if (input.decision === 'refresh') {
        if (existing?.status === 'running') throw new AppError(409, 'DIRECTOR_BUSY', 'Wait for preparation to finish before refreshing the preview.');
        const animations = existing?.animations ?? {};
        proposal.actions.forEach((action, index) => {
          if (action.kind === 'generate_motion' && animations[index]) {
            const before = applyDirectorActions(project, proposal.actions.slice(0, index), animations, true, existing?.generatedObjects);
            const original = applyDirectorActions(existing!.project, proposal.actions.slice(0, index), animations, true, existing?.generatedObjects);
            const objectId = action.objectId ?? HUMANOID_ID;
            if (before.objects.find(object => object.id === objectId)?.modelAssetId !== original.objects.find(object => object.id === objectId)?.modelAssetId) {
              throw new AppError(409, 'DIRECTOR_RIG_CHANGED', 'The target character rig changed. Ask for a new motion plan; completed assets remain available.');
            }
            animations[index] = rebaseMotion(animations[index], before, action.start, action.objectId);
          }
        });
        try { applyDirectorActions(project, proposal.actions, animations, true, existing?.generatedObjects); }
        catch (error) { throw new AppError(409, 'DIRECTOR_CONFLICT', `${(error as Error).message} Revise the request; completed assets remain available.`); }
        proposal.baseSignature = sceneSignature(project); proposal.revision++; proposal.status = 'pending';
        const record: ExecutionRecord = { ...existing, id, project, proposal, animations, status: 'ready', error: undefined, errorCode: undefined, preparation: undefined, motionJobIds: existing?.motionJobIds ?? {} };
        await this.store.put('director-proposals', id, proposal); await this.store.put('director-executions', id, record); return this.get(id);
      }
      // Retries prepare the original request, regardless of later editor changes.
      if (existing && input.decision === 'approve') project = existing.project;
      if (sceneSignature(project) !== proposal.baseSignature) throw new AppError(409, 'DIRECTOR_STALE', 'The scene changed. Refresh and review the proposal before approving.');
      if (existing && proposal.status === 'approved' && ['running', 'ready'].includes(existing.status)) return this.get(id);
      approvalValidated = true;
      if (proposal.actions.some(a => a.kind === 'generate_environment') && !this.providers.configured.environments) throw new AppError(503, 'WORLDLABS_NOT_CONFIGURED', 'Configure WORLDLABS_API_KEY to generate filming sets.');
      if (proposal.actions.some(a => a.kind === 'generate_motion') && !this.providers.configured.hunyuanMotion) throw new AppError(503, 'HUNYUAN_MOTION_NOT_CONFIGURED', 'Configure FAL_KEY to generate humanoid motion.');
      for (const [index, action] of proposal.actions.entries()) if (action.kind === 'generate_character' && !existing?.generatedObjects?.[index]) {
        if (this.assets && this.providers.configured.characters) continue;
        const jobId = existing?.assetJobIds?.[index]?.character;
        let job: CharacterJob | undefined;
        if (jobId) {
          try { job = await this.store.get<CharacterJob>('character-jobs', jobId); }
          catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
        }
        if (this.assets && job?.status === 'completed' && job.modelAssetId) continue;
        if (this.assets && this.providers.configured.fal && (job?.pipeline === LEGACY_FAL_CHARACTER_PIPELINE || job?.pipeline === CHARACTER_PIPELINE && job.stage === 'rig')) continue;
        throw new AppError(503, 'CHARACTERS_NOT_CONFIGURED', 'Configure FAL_KEY and TRIPO_API_KEY to generate, optimize and rig characters.');
      }
      if (proposal.actions.some(a => a.kind === 'generate_object') && (!this.assets || !this.providers.configured.stableFast3d)) throw new AppError(503, 'STABILITY_NOT_CONFIGURED', 'Configure STABILITY_API_KEY to generate 3D object meshes.');
      if (proposal.actions.some(a => a.kind === 'generate_object' && !a.sourceAssetId) && !this.providers.configured.gemini) throw new AppError(503, 'GEMINI_NOT_CONFIGURED', 'Configure GEMINI_API_KEY to generate object concepts.');
      await this.store.references(project);
      applyDirectorActions(project, proposal.actions, existing?.animations, true, existing?.generatedObjects);
      const record: ExecutionRecord = { ...existing, id, project, proposal: { ...proposal, status: 'approved' }, status: 'running', error: undefined, errorCode: undefined, preparation: undefined,
        animations: existing?.animations ?? {}, generatedObjects: existing?.generatedObjects ?? {}, motionJobIds: existing?.motionJobIds ?? {}, assetJobIds: existing?.assetJobIds ?? {} };
      await this.store.put('director-proposals', id, record.proposal); await this.store.put('director-executions', id, record);
      void this.execute(record).catch(() => { /* The persisted job remains recoverable if disk writing fails. */ });
      return this.get(id);
    }).catch(async error => {
      if (input.decision === 'approve' && approvalValidated) {
        const take = (await this.agent.get(project.id)).takes.find(take => take.id === id);
        if (take?.status === 'planned') await this.agent.updateTake(project.id, id, { status: 'failed' });
      }
      throw error;
    });
  }
  private async checkpoint(record: ExecutionRecord, persist = true) {
    await this.exclusive(record.id, async () => {
      if ((await this.get(record.id)).status === 'cancelled') throw new AppError(409, 'DIRECTOR_CANCELLED', 'This preparation was cancelled.');
      if (persist) await this.store.put('director-executions', record.id, record);
    });
  }
  private async execute(record: ExecutionRecord) {
    try {
      for (const [index, action] of record.proposal.actions.entries()) {
        if (action.kind === 'generate_object' || action.kind === 'generate_character' || action.kind === 'generate_environment') {
          if (record.generatedObjects?.[index]) continue;
          const before = applyDirectorActions(record.project, record.proposal.actions.slice(0, index), record.animations, false, record.generatedObjects);
          const ids = (record.assetJobIds ??= {})[index] ??= {};
          const generated = await this.assets!.prepare(action, before, ids, record.id, async stage => {
            const changed = record.preparation?.actionIndex !== index || record.preparation.stage !== stage;
            record.preparation = { actionIndex: index, stage }; await this.checkpoint(record, changed);
          });
          (record.generatedObjects ??= {})[index] = generated;
          await this.checkpoint(record);
          continue;
        }
        if (action.kind !== 'generate_motion' || record.animations[index]) continue;
        if ((await this.get(record.id)).status === 'cancelled') return;
        const before = applyDirectorActions(record.project, record.proposal.actions.slice(0, index), record.animations, false, record.generatedObjects);
        let jobId: string | undefined = record.motionJobIds[index];
        // A failed provider job gets a fresh ID only after an explicit retry.
        if (jobId) {
          try { if ((await this.motion.get(jobId)).status === 'failed') jobId = undefined; }
          catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
        }
        jobId ||= uid(); record.motionJobIds[index] = jobId;
        record.preparation = { actionIndex: index, stage: 'motion' }; await this.checkpoint(record);
        let job: MotionJob = await this.motion.create(before, { id: jobId, prompt: action.prompt, duration: action.duration, ...(action.objectId ? { objectId: action.objectId } : {}) });
        while (job.status === 'running') {
          await new Promise(resolve => setTimeout(resolve, 1500));
          if ((await this.get(record.id)).status === 'cancelled') return;
          job = await this.motion.get(jobId);
        }
        if (job.status === 'failed' || !job.animation) throw new Error(job.error ?? 'Motion generation returned no animation.');
        record.animations[index] = rebaseMotion(job.animation, before, action.start, action.objectId);
        await this.checkpoint(record);
      }
      applyDirectorActions(record.project, record.proposal.actions, record.animations, false, record.generatedObjects);
      record.status = 'ready';
    } catch (error) { record.status = 'failed'; record.error = error instanceof Error ? error.message : 'The director could not prepare this request.'; record.errorCode = error instanceof AppError ? error.code : 'DIRECTOR_PREPARATION_FAILED'; }
    record.preparation = undefined;
    await this.exclusive(record.id, async () => {
      if ((await this.get(record.id)).status !== 'cancelled') {
        await this.store.put('director-executions', record.id, record);
        await this.syncTake(record);
      }
    });
  }
}
