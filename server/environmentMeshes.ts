import { MAX_ENVIRONMENT_MESH_BYTES, type EnvironmentMeshJob } from '../src/core/environment';
import { inspectModel } from '../src/core/modelAsset';
import { validId, type Project } from '../src/core/project';
import type { WorldMeshOperation, WorldMeshProvider } from './environments';
import { AppError, type FileStore } from './storage';

type StoredMeshJob = EnvironmentMeshJob & { resultUrl?: string; failedOperation?: boolean };

// Marble caches one HQ export per world. Share that durable job across shots and
// retries instead of starting a separate paid request for each project.
export class EnvironmentMeshes {
  private locks = new Map<string, Promise<StoredMeshJob>>();
  constructor(private store: FileStore, private provider: WorldMeshProvider) {}
  private async exclusive(id: string, action: () => Promise<StoredMeshJob>) {
    const work = (this.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    this.locks.set(id, work);
    try { return await work; } finally { if (this.locks.get(id) === work) this.locks.delete(id); }
  }
  get(id: string) { return this.store.get<StoredMeshJob>('environment-mesh-jobs', id); }
  async recover() {
    for (const job of await this.store.list<StoredMeshJob>('environment-mesh-jobs')) if (job.status === 'submitting') {
      await this.store.put('environment-mesh-jobs', job.id, { ...job, status: 'failed', error: 'Mesh submission was interrupted. Retry export to reconnect to the same Marble world.' });
    }
  }
  async create(project: Project) {
    const environment = project.environment;
    if (!environment) throw new AppError(400, 'NO_ENVIRONMENT', 'Create a Marble environment before generating its mesh.');
    const id = environment.provenance.worldId;
    if (!id || environment.provenance.source === 'imported') throw new AppError(400, 'IMPORTED_ENVIRONMENT', 'Mesh generation requires an environment generated through the World Labs API.');
    return this.exclusive(id, async () => {
      await this.store.references(project);
      let job: StoredMeshJob;
      try {
        job = await this.get(id);
        if (job.status !== 'failed') return job;
        if (!job.failedOperation && (job.operationId || job.resultUrl)) return this.refreshJob(job);
      } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error;
        job = { id, worldId: id, createdAt: new Date().toISOString(), status: 'submitting' };
      }
      job.status = 'submitting'; job.error = undefined; job.operationId = undefined; job.resultUrl = undefined; job.failedOperation = undefined;
      await this.store.put('environment-mesh-jobs', id, job);
      try {
        const operation = await this.provider.exportMesh(id);
        if (!validId(operation.operation_id)) throw new Error('Marble returned no valid mesh operation ID. Retry export to reconnect to this world.');
        job.operationId = operation.operation_id; job.status = 'running';
        // Save the operation before downloading so an interrupted large download
        // can be resumed without another export submission.
        await this.store.put('environment-mesh-jobs', id, job);
        return await this.accept(job, operation);
      } catch (error) { return this.fail(job, error); }
    });
  }
  refresh(id: string) {
    return this.exclusive(id, async () => {
      const job = await this.get(id);
      return job.status === 'running' ? this.refreshJob(job) : job;
    });
  }
  private async refreshJob(job: StoredMeshJob) {
    try {
      if (job.operationId) {
        let operation: WorldMeshOperation;
        try { operation = await this.provider.pollMesh(job.operationId); }
        catch (error) {
          // Completed operations can expire. Keep usable download URLs, and let
          // an explicit retry reconnect to Marble's per-world export cache.
          if (error instanceof AppError && error.code === 'WORLDLABS_OPERATION_NOT_FOUND') job.failedOperation = true;
          if (job.resultUrl) return await this.download(job);
          throw error;
        }
        return await this.accept(job, operation);
      }
      return job.resultUrl ? await this.download(job) : job;
    } catch (error) { return this.fail(job, error); }
  }
  private async accept(job: StoredMeshJob, operation: WorldMeshOperation) {
    if (operation.error) { job.failedOperation = true; throw new Error(operation.error.message || 'Marble mesh generation failed.'); }
    if (!operation.done) {
      job.status = 'running'; job.error = undefined;
      await this.store.put('environment-mesh-jobs', job.id, job); return job;
    }
    const result = operation.response;
    if (!result || result.asset_type !== 'mesh' || result.format !== 'glb' || !result.url || result.mesh_variant && result.mesh_variant !== 'textured')
      throw new Error('Marble returned no textured GLB mesh.');
    job.resultUrl = result.url;
    await this.store.put('environment-mesh-jobs', job.id, job);
    return this.download(job);
  }
  private async download(job: StoredMeshJob) {
    const bytes = await this.provider.download(job.resultUrl!, MAX_ENVIRONMENT_MESH_BYTES);
    inspectModel(bytes, false, MAX_ENVIRONMENT_MESH_BYTES);
    job.assetId = (await this.store.asset(bytes, 'model/gltf-binary', 'environment-mesh')).id;
    job.status = 'completed'; job.error = undefined; job.resultUrl = undefined; job.failedOperation = undefined;
    await this.store.put('environment-mesh-jobs', job.id, job); return job;
  }
  private async fail(job: StoredMeshJob, error: unknown) {
    job.status = 'failed'; job.error = error instanceof Error ? error.message : 'Environment mesh export failed.';
    await this.store.put('environment-mesh-jobs', job.id, job); return job;
  }
}
