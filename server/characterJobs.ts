import { setTimeout as delay } from 'node:timers/promises';
import type { CharacterJob, CharacterJobInput, CharacterStage } from '../src/core/characterGeneration';
import { inspectCharacter } from '../src/core/characterAsset';
import { AppError, type FileStore, type ProjectRecord } from './storage';
import type { TripoProvider } from './tripo';

const stages: readonly CharacterStage[] = ['generate', 'check', 'rig'];

export class CharacterJobs {
  private creating = new Map<string, Promise<CharacterJob>>();
  private running = new Map<string, Promise<void>>();
  constructor(private store: FileStore, private provider?: TripoProvider, private pollMs = 5000) {}
  async recover() {
    for (const job of await this.store.list<CharacterJob>('character-jobs')) if (job.status === 'running') {
      if (job.submitting && !job.taskIds[job.submitting]) await this.fail(job, 'SUBMISSION_UNCERTAIN', 'The server stopped while submitting to Tripo. Check the Tripo console before starting another generation; it may already have been charged.');
      else this.start(job);
    }
  }
  get(id: string) { return this.store.get<CharacterJob>('character-jobs', id); }
  async list(projectId: string) { return (await this.store.list<CharacterJob>('character-jobs')).filter(job => job.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  private match(job: CharacterJob, input: CharacterJobInput) {
    if (Object.entries(input).some(([key, value]) => job[key as keyof CharacterJob] !== value)) throw new AppError(409, 'ID_CONFLICT', 'This ID belongs to a different character request.');
    return job;
  }
  async create(input: CharacterJobInput): Promise<CharacterJob> {
    const pending = this.creating.get(input.id); if (pending) return this.match(await pending, input);
    const operation = this.prepare(input); this.creating.set(input.id, operation);
    try { return await operation; } finally { this.creating.delete(input.id); }
  }
  async resume(id: string): Promise<CharacterJob> {
    const pending = this.creating.get(id); if (pending) return pending;
    const operation = this.resumeStored(id); this.creating.set(id, operation);
    try { return await operation; } finally { this.creating.delete(id); }
  }
  private async resumeStored(id: string) {
    const current = await this.get(id);
    if (current.status !== 'failed' || !current.recoverable) return current;
    await this.running.get(id);
    const job = await this.get(id);
    if (job.status !== 'failed' || !job.recoverable) return job;
    if (!this.provider) throw new AppError(503, 'TRIPO_NOT_CONFIGURED', 'Configure Tripo before resuming this character.');
    const resumed: CharacterJob = { ...job, status: 'running', error: undefined, errorCode: undefined, recoverable: undefined };
    await this.store.put('character-jobs', id, resumed); this.start(resumed); return resumed;
  }
  private async prepare(input: CharacterJobInput) {
    try { return this.match(await this.get(input.id), input); } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
    await this.store.get<ProjectRecord>('projects', input.projectId);
    if (!this.provider) throw new AppError(503, 'TRIPO_NOT_CONFIGURED', 'Add TRIPO_API_KEY to the server .env file and restart the server.');
    const job: CharacterJob = { ...input, status: 'running', stage: 'generate', progress: 0, taskIds: {}, createdAt: new Date().toISOString() };
    await this.store.put('character-jobs', job.id, job); this.start(job); return job;
  }
  private start(job: CharacterJob) {
    if (this.running.has(job.id)) return;
    const operation = this.run(job).catch(() => console.error(`Could not save character request ${job.id}.`)).finally(() => this.running.delete(job.id));
    this.running.set(job.id, operation);
  }
  private async fail(job: CharacterJob, errorCode: string, error: string, recoverable = false) { await this.store.put('character-jobs', job.id, { ...job, status: 'failed', errorCode, error, recoverable }); }
  private async run(initial: CharacterJob) {
    let job = initial;
    try {
      if (!this.provider) throw new AppError(503, 'TRIPO_NOT_CONFIGURED', 'Configure Tripo before generating a character.');
      for (const stage of stages) {
        if (stages.indexOf(stage) < stages.indexOf(job.stage)) continue;
        job = { ...job, stage, progress: 0 };
        if (!job.taskIds[stage]) {
          job = { ...job, submitting: stage }; await this.store.put('character-jobs', job.id, job);
          const id = await this.provider.submit(stage, stage === 'generate' ? job.prompt : job.taskIds.generate!);
          job = { ...job, submitting: undefined, taskIds: { ...job.taskIds, [stage]: id } };
          await this.store.put('character-jobs', job.id, job);
        }
        const deadline = Date.now() + 30 * 60_000;
        let failures = 0, progressSaved = false;
        while (true) {
          if (Date.now() > deadline) throw new AppError(504, 'TRIPO_TIMEOUT', 'Tripo took too long. Your task IDs are saved; check the Tripo console before generating again.');
          let task;
          try { task = await this.provider.poll(job.taskIds[stage]!); failures = 0; }
          catch (error) { if (++failures >= 6) throw error; await delay(this.pollMs); continue; }
          if (task.status === 'failed' || task.status === 'cancelled') throw new AppError(502, 'TRIPO_TASK_FAILED', `Tripo ${stage} task ${task.status}. Check the Tripo console for details.`);
          const progress = task.progress ?? 0;
          if (!progressSaved || progress !== job.progress) { job = { ...job, progress }; await this.store.put('character-jobs', job.id, job); progressSaved = true; }
          if (task.status === 'success') {
            if (stage === 'check' && (task.output?.riggable !== true || task.output.rig_type !== 'biped')) throw new AppError(422, 'NOT_HUMANOID', 'Tripo could not identify a riggable humanoid. Try a full-body character with separated arms and legs.');
            if (stage === 'rig') {
              if (!task.output?.model_url) throw new AppError(502, 'NO_CHARACTER_MODEL', 'Tripo returned no rigged character.');
              const bytes = await this.provider.download(task.output.model_url);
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
      const code = error instanceof AppError ? error.code : 'TRIPO_FAILED';
      const recoverable = !job.submitting && !!job.taskIds[job.stage] && !['TRIPO_TASK_FAILED', 'NOT_HUMANOID', 'UNSUPPORTED_CHARACTER', 'NO_CHARACTER_MODEL', 'INVALID_CHARACTER_URL', 'CHARACTER_TOO_LARGE'].includes(code);
      await this.fail(job, code, error instanceof AppError ? error.message : 'Tripo could not complete this request. Check the saved task IDs in the Tripo console before trying again; generation may have been charged.', recoverable);
    }
  }
}
