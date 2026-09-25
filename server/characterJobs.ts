import type { Project } from '../src/core/project';
import { setTimeout as delay } from 'node:timers/promises';
import { CHARACTER_PIPELINE, type CharacterJob, type CharacterJobInput, type CharacterStage } from '../src/core/characterGeneration';
import { inspectCharacter } from '../src/core/characterAsset';
import { AppError, type FileStore, type ProjectRecord } from './storage';
import type { CharacterProvider } from './characterProvider';

const stages: readonly CharacterStage[] = ['generate', 'rig'];
type StoredCharacterJob = CharacterJob & { directorExecutionId?: string };
const legacyMessage = 'This request used the previous direct Tripo integration. Check its task IDs in the Tripo console; it cannot resume through fal. Completed characters remain available.';

export class CharacterJobs {
  private creating = new Map<string, Promise<CharacterJob>>();
  private running = new Map<string, Promise<void>>();
  constructor(private store: FileStore, private provider?: CharacterProvider, private pollMs = 5000) {}
  async recover() {
    for (const job of await this.store.list<StoredCharacterJob>('character-jobs')) if (job.status === 'running') {
      if (job.pipeline !== CHARACTER_PIPELINE) await this.fail(job, 'LEGACY_CHARACTER_JOB', legacyMessage);
      else if (job.submitting && !job.taskIds[job.submitting]) await this.fail(job, 'SUBMISSION_UNCERTAIN', 'The server stopped while submitting to fal. Check fal request history before starting another generation; it may already have been charged.');
      else this.start(job);
    }
  }
  get(id: string) { return this.store.get<StoredCharacterJob>('character-jobs', id); }
  async list(projectId: string) { return (await this.store.list<CharacterJob>('character-jobs')).filter(job => job.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  private match(job: CharacterJob, input: CharacterJobInput) {
    if (Object.entries(input).some(([key, value]) => job[key as keyof CharacterJob] !== value)) throw new AppError(409, 'ID_CONFLICT', 'This ID belongs to a different character request.');
    return job;
  }
  async create(input: CharacterJobInput, project?: Project, directorExecutionId?: string): Promise<CharacterJob> {
    if (project && project.id !== input.projectId) throw new AppError(409, 'PROJECT_ID', 'The generation request belongs to a different scene.');
    const pending = this.creating.get(input.id); if (pending) return this.match(await pending, input);
    const operation = this.prepare(input, project, directorExecutionId); this.creating.set(input.id, operation);
    try { return await operation; } finally { this.creating.delete(input.id); }
  }
  async resume(id: string, directorExecutionId?: string): Promise<CharacterJob> {
    const pending = this.creating.get(id); if (pending) return pending;
    const operation = this.resumeStored(id, directorExecutionId); this.creating.set(id, operation);
    try { return await operation; } finally { this.creating.delete(id); }
  }
  private async resumeStored(id: string, directorExecutionId?: string) {
    const current = await this.get(id);
    if (current.status !== 'completed' && current.pipeline !== CHARACTER_PIPELINE) { await this.fail(current, 'LEGACY_CHARACTER_JOB', legacyMessage); return this.get(id); }
    if (current.status !== 'failed' || !current.recoverable) return current;
    await this.running.get(id);
    const job = await this.get(id);
    if (job.status !== 'failed' || !job.recoverable) return job;
    if (!this.provider) throw new AppError(503, 'FAL_NOT_CONFIGURED', 'Configure FAL_KEY before resuming this character.');
    // Resuming in Objects is a new explicit request, independent of the old Director plan.
    const resumed: StoredCharacterJob = { ...job, directorExecutionId, status: 'running', error: undefined, errorCode: undefined, recoverable: undefined };
    await this.store.put('character-jobs', id, resumed); this.start(resumed); return resumed;
  }
  private async prepare(input: CharacterJobInput, project?: Project, directorExecutionId?: string) {
    try { return this.match(await this.get(input.id), input); } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
    // A validated Director draft can generate without saving unapplied scene edits.
    if (!project) await this.store.get<ProjectRecord>('projects', input.projectId);
    if (!this.provider) throw new AppError(503, 'FAL_NOT_CONFIGURED', 'Add FAL_KEY to the server .env file and restart the server.');
    const job: StoredCharacterJob = { ...input, directorExecutionId, pipeline: CHARACTER_PIPELINE, status: 'running', stage: 'generate', progress: 0, taskIds: {}, createdAt: new Date().toISOString() };
    await this.store.put('character-jobs', job.id, job); this.start(job); return job;
  }
  private start(job: StoredCharacterJob) {
    if (this.running.has(job.id)) return;
    const operation = this.run(job).catch(() => console.error(`Could not save character request ${job.id}.`)).finally(() => this.running.delete(job.id));
    this.running.set(job.id, operation);
  }
  private async fail(job: CharacterJob, errorCode: string, error: string, recoverable = false) { await this.store.put('character-jobs', job.id, { ...job, status: 'failed', errorCode, error, recoverable }); }
  private async checkCancellation(job: StoredCharacterJob) {
    if (job.directorExecutionId && (await this.store.get<{ status: string }>('director-executions', job.directorExecutionId)).status === 'cancelled') {
      throw new AppError(409, 'CHARACTER_CANCELLED', 'Director cancelled this request. Completed stages are saved; resume from Objects to continue.');
    }
  }
  private async run(initial: StoredCharacterJob) {
    let job = initial;
    try {
      if (!this.provider) throw new AppError(503, 'FAL_NOT_CONFIGURED', 'Configure FAL_KEY before generating a character.');
      if (job.pipeline !== CHARACTER_PIPELINE || job.stage === 'check') throw new AppError(409, 'LEGACY_CHARACTER_JOB', legacyMessage);
      for (const stage of stages) {
        if (stage === 'generate' && job.stage === 'rig') continue;
        job = { ...job, stage, progress: 0 };
        if (!job.taskIds[stage]) {
          await this.checkCancellation(job);
          if (stage === 'rig' && !job.generatedModelUrl) throw new AppError(502, 'NO_CHARACTER_MODEL', 'The generated model URL is missing. No rigging request was submitted.');
          if (stage === 'rig' && !job.rigModelUrl) {
            job = { ...job, rigModelUrl: await this.provider.prepareRig(job.generatedModelUrl!) };
            await this.store.put('character-jobs', job.id, job);
          }
          await this.checkCancellation(job);
          job = { ...job, submitting: stage }; await this.store.put('character-jobs', job.id, job);
          const id = await this.provider.submit(stage, stage === 'generate' ? job.prompt : job.rigModelUrl!);
          job = { ...job, submitting: undefined, taskIds: { ...job.taskIds, [stage]: id } };
          await this.store.put('character-jobs', job.id, job);
        }
        const deadline = Date.now() + 30 * 60_000;
        let failures = 0;
        while (true) {
          if (Date.now() > deadline) throw new AppError(504, 'CHARACTER_TIMEOUT', 'fal took too long. Your request IDs are saved; check fal request history before generating again.');
          let task;
          try { task = await this.provider.poll(stage, job.taskIds[stage]!); failures = 0; }
          catch (error) { if (++failures >= 6) throw error; await delay(this.pollMs); continue; }
          if (task.status === 'failed') throw new AppError(502, 'CHARACTER_TASK_FAILED', `${stage === 'generate' ? 'Tripo H3.1 generation' : 'Meshy rigging'} failed. Check fal request history. Try a full-body humanoid with clearly separated limbs.`);
          if (task.status === 'success') {
            if (!task.modelUrl) throw new AppError(502, 'NO_CHARACTER_MODEL', 'fal returned no character model.');
            if (stage === 'generate') {
              job = { ...job, generatedModelUrl: task.modelUrl, progress: 100 };
              await this.store.put('character-jobs', job.id, job);
            }
            if (stage === 'rig') {
              const bytes = await this.provider.download(task.modelUrl);
              try { inspectCharacter(bytes); } catch (error) { throw new AppError(502, 'UNSUPPORTED_CHARACTER', (error as Error).message); }
              const asset = await this.store.asset(bytes, 'model/gltf-binary', 'character');
              job = { ...job, status: 'completed', progress: 100, modelAssetId: asset.id };
              await this.store.put('character-jobs', job.id, job);
            }
            break;
          }
          await delay(this.pollMs);
        }
      }
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'CHARACTER_FAILED';
      const recoverable = !job.submitting && (!!job.taskIds[job.stage] || job.stage === 'rig' && !!job.generatedModelUrl) && !['CHARACTER_TASK_FAILED', 'LEGACY_CHARACTER_JOB', 'UNSUPPORTED_CHARACTER', 'NO_CHARACTER_MODEL', 'INVALID_CHARACTER_URL', 'CHARACTER_TOO_LARGE'].includes(code);
      await this.fail(job, code, error instanceof AppError ? error.message : 'fal could not complete this request. Check the saved request IDs in fal request history before trying again; generation may have been charged.', recoverable);
    }
  }
}
