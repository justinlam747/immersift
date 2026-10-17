import { estimateVideoCost, videoDurationValid, videoModel } from '../src/core/videoModels';
import { createHash } from 'node:crypto';
import type { Project } from '../src/core/project';
import { sceneSignature, videoReferences } from '../src/core/proposals';
import { AppError, FileStore, type StoredJob } from './storage';
import type { Providers } from './providers';

export class Jobs {
  private active = new Set<string>();
  private backgroundChecks = new Set<string>();
  private backgroundCursor = 0;
  private submissions = new Set<string>();
  constructor(private store: FileStore, private providers: Providers) {}
  async recover() {
    for (const job of await this.store.list<StoredJob>('jobs')) {
      if (job.status === 'preparing' && !job.requestId) {
        await this.store.put('jobs', job.id, { ...job, status: 'failed', finishedAt: new Date().toISOString(), error: 'The server stopped during submission. Check your provider account before starting another request; it may already have been accepted.' });
      }
    }
  }
  async create(id: string, project: Project, prompt: string) {
    const selected = videoModel(project.generation?.videoModel), resolution = project.generation?.videoResolution ?? '720p';
    const aspectRatio = project.generation?.aspectRatio ?? '16:9';
    const extraReferences = project.generation?.referenceAssetIds;
    const baselineAssetId = project.generation?.baselineAssetId;
    const lastBaselineAssetId = baselineAssetId ? project.generation?.imagePairs?.[baselineAssetId] : undefined;
    const fingerprint = createHash('sha256').update(JSON.stringify({ ...(selected.id !== 'seedance' ? { videoModel: selected.id } : {}), ...(resolution !== '720p' ? { resolution } : {}), ...(aspectRatio !== '16:9' ? { aspectRatio } : {}), projectId: project.id, signature: sceneSignature(project), guide: project.generation?.guideAssetId, prompt, ...(extraReferences?.length ? { extraReferences } : {}), ...(baselineAssetId ? { baselineAssetId } : {}), ...(lastBaselineAssetId ? { lastBaselineAssetId } : {}), ...(project.generation?.excludedReferenceAssetIds?.length ? { excludedReferenceAssetIds: project.generation.excludedReferenceAssetIds } : {}) })).digest('hex');
    if (this.submissions.has(id)) throw new AppError(409, 'SUBMITTING', 'This request is already being submitted. Check its status.');
    this.submissions.add(id);
    try {
      try { const existing = await this.store.get<StoredJob>('jobs', id); if (existing.fingerprint !== fingerprint) throw new AppError(409, 'ID_CONFLICT', 'That request ID already belongs to a different generation.'); return existing; }
      catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
      if (!this.providers.configured.fal) throw new AppError(503, 'FAL_NOT_CONFIGURED', 'Live video is unavailable: configure FAL_KEY on the server.');
      if (!project.generation || project.generation.sourceSignature !== sceneSignature(project)) throw new AppError(400, 'STALE_GUIDE', 'Export and preview a guide of the current scene first.');
      if (baselineAssetId && project.generation.imageSources?.[baselineAssetId] !== project.generation.guideAssetId) throw new AppError(400, 'STALE_BASELINE', 'Choose a baseline made from the current composition preview.');
      if (!videoDurationValid(selected.id, project.duration)) throw new AppError(400, 'VIDEO_DURATION', `${selected.name} needs a whole duration of ${selected.minDuration}–${selected.maxDuration} seconds. Set the timeline and export again.`);
      const guide = await this.store.requireAsset(project.generation.guideAssetId, 'guide');
      if (!guide.duration || Math.abs(guide.duration - project.duration) > .25) throw new AppError(400, 'GUIDE_DURATION', 'The guide duration does not match the scene. Export again.');
      const references = videoReferences(project);
      if (references.length > selected.maxReferences) throw new AppError(400, 'REFERENCE_LIMIT', `${selected.name} accepts up to ${selected.maxReferences} reference images. Remove extra references or choose another model.`);
      await this.store.references(project);
      const job: StoredJob = { id, projectId: project.id, status: 'preparing', mode: 'live', guideAssetId: guide.id, referenceAssetIds: references, prompt,
        duration: project.duration, resolution, ...(aspectRatio !== '16:9' ? { aspectRatio } : {}), videoModel: selected.id, costEstimate: estimateVideoCost(selected.id, resolution, project.duration, guide.duration)!, createdAt: new Date().toISOString(), model: selected.model, sourceSignature: sceneSignature(project), fingerprint, ...(baselineAssetId ? { baselineAssetId } : {}), ...(lastBaselineAssetId ? { lastBaselineAssetId } : {}), ...(project.generation?.excludedReferenceAssetIds?.length ? { excludedReferenceAssetIds: project.generation.excludedReferenceAssetIds } : {}) };
      await this.store.put('jobs', id, job);
      void this.submit(job).catch(() => console.error(`Could not persist generation ${job.id}. Check the data directory before restarting.`));
      return job;
    } finally { this.submissions.delete(id); }
  }
  private async submit(job: StoredJob) {
    this.active.add(job.id);
    try { job.requestId = await this.providers.submit(job); job.status = 'queued'; job.submittedAt = new Date().toISOString(); }
    catch (error) { job.status = 'failed'; job.finishedAt = new Date().toISOString(); job.error = this.message(error, 'Video submission failed. Check provider credentials, model access and quota. If the connection failed during submission, check your provider account before retrying.'); }
    finally { try { await this.store.put('jobs', job.id, job); } finally { this.active.delete(job.id); } }
  }
  async refresh(id: string) {
    const job = await this.store.get<StoredJob>('jobs', id);
    if (!job.requestId || ['completed', 'failed'].includes(job.status) || this.active.has(id)) return job;
    if (job.model.startsWith('veo-')) {
      job.status = 'failed'; job.finishedAt = new Date().toISOString(); job.error = 'This request used a retired video integration. Check the original request in your Google account before starting a new Seedance request.';
      await this.store.put('jobs', id, job); return job;
    }
    this.active.add(id);
    try {
      const update = await this.providers.poll(job, async at => {
        job.providerCompletedAt ??= at;
        job.lastCheckedAt = new Date().toISOString();
        delete job.queuePosition;
        await this.store.put('jobs', job.id, job);
      });
      if (update.output) { const asset = await this.store.asset(update.output, 'video/mp4', 'output'); job.outputAssetId = asset.id; }
      if (update.status === 'completed' && !job.outputAssetId) throw new AppError(502, 'NO_VIDEO', 'Video generation completed without a video.');
      job.status = update.status;
      job.lastCheckedAt = new Date().toISOString();
      if (update.status === 'running') job.runningAt ??= job.lastCheckedAt;
      if (update.status === 'queued' && typeof update.queuePosition === 'number' && Number.isInteger(update.queuePosition) && update.queuePosition >= 0) job.queuePosition = update.queuePosition;
      else delete job.queuePosition;
      if (update.providerCompletedAt) job.providerCompletedAt ??= update.providerCompletedAt;
      if (update.status === 'completed') job.finishedAt = job.lastCheckedAt;
      delete job.error;
    } catch (error) {
      const status = (error as { status?: number }).status;
      // Network failures are retryable status checks, never a reason to resubmit a paid job.
      if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422 || error instanceof AppError && ['NO_VIDEO', 'INVALID_OUTPUT', 'INVALID_OUTPUT_URL'].includes(error.code)) job.status = 'failed';
      if (job.status === 'failed') job.finishedAt = new Date().toISOString();
      job.error = this.message(error, 'Could not retrieve video output. Check model access and the provider job; status checks will retry without submitting again.');
    } finally { try { await this.store.put('jobs', job.id, job); } finally { this.active.delete(id); } }
    return job;
  }
  async tick() {
    const pending = (await this.store.list<StoredJob>('jobs')).filter(job => job.requestId && !['completed', 'failed'].includes(job.status));
    // Schedule independent slots; a slow download cannot block later polling cycles.
    const start = this.backgroundCursor;
    for (let offset = 0; offset < pending.length && this.backgroundChecks.size < 4; offset++) {
      const index = (start + offset) % pending.length, job = pending[index];
      if (this.active.has(job.id) || this.backgroundChecks.has(job.id)) continue;
      this.backgroundCursor = (index + 1) % pending.length;
      this.backgroundChecks.add(job.id);
      void this.refresh(job.id).catch(() => console.error(`Could not update saved generation ${job.id}.`))
        .finally(() => this.backgroundChecks.delete(job.id));
    }
  }
  private message(error: unknown, fallback: string) { return error instanceof AppError ? error.message : fallback; }
}
