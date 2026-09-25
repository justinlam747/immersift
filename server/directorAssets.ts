import { setTimeout as delay } from 'node:timers/promises';
import type { DirectorAction, DirectorGeneratedObject, DirectorGenerationStage } from '../src/core/director';
import { uid, type Project } from '../src/core/project';
import type { ObjectJobInput } from '../src/core/objectGeneration';
import type { ObjectJobs } from './objectJobs';
import type { CharacterJobs } from './characterJobs';
import { AppError, type FileStore } from './storage';

export type DirectorAssetJobIds = { concept?: string; mesh?: string; character?: string };
type GenerateAction = Extract<DirectorAction, { kind: 'generate_object' | 'generate_character' }>;

// Both Director and the Objects panel submit through the same durable job services.
export class DirectorAssets {
  constructor(private store: FileStore, private objects: Pick<ObjectJobs, 'create' | 'get'>,
    private characters: Pick<CharacterJobs, 'create' | 'get' | 'resume'>, private pollMs = 1200) {}

  private async existing<T>(id: string | undefined, get: (id: string) => Promise<T>): Promise<T | undefined> {
    if (!id) return;
    try { return await get(id); }
    catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
  }

  async prepare(action: GenerateAction, project: Project, ids: DirectorAssetJobIds, executionId: string,
    checkpoint: (stage: DirectorGenerationStage) => Promise<void>): Promise<DirectorGeneratedObject> {
    if (action.kind === 'generate_character') {
      let job = await this.existing(ids.character, id => this.characters.get(id));
      ids.character ??= uid();
      await checkpoint('character');
      if (job?.status === 'failed' && job.recoverable) job = await this.characters.resume(job.id, executionId);
      job ??= await this.characters.create({ id: ids.character, projectId: project.id, name: action.name, prompt: action.prompt }, project, executionId);
      while (job.status === 'running') {
        await checkpoint(job.stage === 'rig' ? 'rig' : 'character');
        await delay(this.pollMs);
        job = await this.characters.get(job.id);
      }
      await checkpoint('character');
      if (job.status === 'failed' || !job.modelAssetId) throw new AppError(502, job.errorCode ?? 'CHARACTER_FAILED', job.error ?? 'Character generation returned no rig. Start a new character request.');
      await this.store.requireAsset(job.modelAssetId, 'character');
      return { modelAssetId: job.modelAssetId, referenceAssetIds: [] };
    }

    const run = async (input: Omit<Extract<ObjectJobInput, { stage: 'concept' }>, 'id'> | Omit<Extract<ObjectJobInput, { stage: 'mesh' }>, 'id'>) => {
      const stage = input.stage;
      let job = await this.existing(ids[stage], id => this.objects.get(id));
      // This method runs only after approval; completed earlier stages keep their IDs.
      if (job?.status === 'failed') { ids[stage] = uid(); job = undefined; }
      ids[stage] ??= uid();
      await checkpoint(stage === 'concept' ? 'object-concept' : 'object-mesh');
      job ??= await this.objects.create({ ...input, id: ids[stage] }, project);
      while (job.status === 'running') {
        await delay(this.pollMs);
        await checkpoint(stage === 'concept' ? 'object-concept' : 'object-mesh');
        job = await this.objects.get(job.id);
      }
      await checkpoint(stage === 'concept' ? 'object-concept' : 'object-mesh');
      if (job.status === 'failed') throw new AppError(502, job.errorCode ?? 'OBJECT_FAILED', job.error ?? 'Object generation failed. Retry preparation.');
      return job;
    };
    const sourceAssetId = action.sourceAssetId ?? (await run({
      projectId: project.id, name: action.name, stage: 'concept', prompt: action.prompt,
    })).sourceAssetId;
    if (!sourceAssetId) throw new AppError(502, 'NO_OBJECT_IMAGE', 'Object generation returned no source image. Retry preparation.');
    const job = await run({ projectId: project.id, name: action.name, stage: 'mesh', sourceAssetId });
    if (!job.modelAssetId) throw new AppError(502, 'NO_OBJECT_MODEL', 'Object generation returned no mesh. Retry preparation.');
    await this.store.requireAsset(job.modelAssetId, 'model');
    return { modelAssetId: job.modelAssetId, referenceAssetIds: [sourceAssetId] };
  }
}
