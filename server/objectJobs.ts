import type { ObjectJob, ObjectJobInput } from '../src/core/objectGeneration';
import { inspectModel } from '../src/core/modelAsset';
import { AppError, type FileStore, type ProjectRecord } from './storage';
import type { Providers } from './providers';
import { objectSource } from './stableFast3d';
import type { Project } from '../src/core/project';

export class ObjectJobs {
  private submitting = new Map<string, Promise<ObjectJob>>();
  constructor(private store: FileStore, private providers: Providers) {}
  async recover() {
    for (const job of await this.store.list<ObjectJob>('object-jobs')) if (job.status === 'running') {
      await this.store.put('object-jobs', job.id, { ...job, status: 'failed', errorCode: 'INTERRUPTED', error: 'The server stopped during generation. The provider may have charged for it. Retry only when ready.' });
    }
  }
  async list(projectId: string) { return (await this.store.list<ObjectJob>('object-jobs')).filter(job => job.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  get(id: string) { return this.store.get<ObjectJob>('object-jobs', id); }
  private match(job: ObjectJob, input: ObjectJobInput) {
    if (Object.entries(input).some(([key, value]) => job[key as keyof ObjectJob] !== value)) throw new AppError(409, 'ID_CONFLICT', 'This ID belongs to a different object request.');
    return job;
  }
  async create(input: ObjectJobInput, project?: Project): Promise<ObjectJob> {
    if (project && project.id !== input.projectId) throw new AppError(409, 'PROJECT_ID', 'The generation request belongs to a different scene.');
    const pending = this.submitting.get(input.id); if (pending) return this.match(await pending, input);
    const operation = this.prepare(input, project); this.submitting.set(input.id, operation);
    try { return await operation; } finally { this.submitting.delete(input.id); }
  }
  private async prepare(input: ObjectJobInput, project?: Project): Promise<ObjectJob> {
    try { return this.match(await this.get(input.id), input); } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
    // Director supplies its validated draft; generation must not save unapplied scene edits.
    if (!project) await this.store.get<ProjectRecord>('projects', input.projectId);
    if (input.stage === 'concept' && (input.imageProvider === 'flux' ? !this.providers.configured.fal : !this.providers.configured.gemini)) throw new AppError(503, 'IMAGE_PROVIDER_NOT_CONFIGURED', 'Configure the selected image provider to generate a concept image.');
    if (input.stage === 'mesh' && (!this.providers.configured.stableFast3d || !this.providers.objectModel)) throw new AppError(503, 'STABILITY_NOT_CONFIGURED', 'Configure STABILITY_API_KEY on the server to generate 3D objects.');
    if (input.stage !== 'concept') await objectSource(this.store, input.sourceAssetId);
    const job: ObjectJob = { ...input, createdAt: new Date().toISOString(), status: input.stage === 'image' ? 'completed' : 'running' };
    await this.store.put('object-jobs', input.id, job);
    if (job.status === 'running') void this.run(job).catch(() => console.error(`Could not save object request ${job.id}.`));
    return job;
  }
  private async run(job: ObjectJob) {
    try {
      if (job.stage === 'concept') {
        const prompt = `Generate one isolated object on a plain light neutral background, three-quarter view, fully visible with padding. No text, diagram, collage, floor scenery or other objects. This image will become a static 3D prop. Object: ${job.prompt}`;
        const image = job.imageProvider === 'flux' ? await this.providers.image(prompt, undefined, undefined, undefined, 'flux') : await this.providers.image(prompt);
        job = { ...job, sourceAssetId: image.id };
        // Retain the image even if its dimensions are unsuitable for conversion.
        await this.store.put('object-jobs', job.id, job);
        await objectSource(this.store, image.id);
      } else if (job.stage === 'mesh') {
        const bytes = await this.providers.objectModel!(job.sourceAssetId); inspectModel(bytes);
        const asset = await this.store.asset(bytes, 'model/gltf-binary', 'model'); job = { ...job, modelAssetId: asset.id };
      }
      await this.store.put('object-jobs', job.id, { ...job, status: 'completed' });
    } catch (error) {
      await this.store.put('object-jobs', job.id, { ...job, status: 'failed', errorCode: error instanceof AppError ? error.code : 'GENERATION_FAILED', error: error instanceof AppError ? error.message : 'Object generation failed or timed out. Your image is kept. Retry only when ready; the provider may have charged for this request.' });
    }
  }
}
