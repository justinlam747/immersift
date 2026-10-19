import { skinSettings } from '../src/core/humanoidAppearance';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { validId, uid, type Project } from '../src/core/project';
import type { Asset, Job, SavedObject } from '../src/core/api';
import type { Proposal } from '../src/core/proposals';
import { environmentSourceIds, type Environment } from '../src/core/environment';
import { sceneAssetReferences } from '../src/core/sceneFile';

export class AppError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
export class FileStore {
  private operations = new Map<string, Promise<unknown>>();
  constructor(readonly root: string) {}
  async init() { await Promise.all(['api-usage', 'assets', 'projects', 'objects', 'proposals', 'jobs', 'image-jobs', 'motion-jobs', 'object-jobs', 'character-jobs', 'director-proposals', 'director-executions', 'director-agent-projects', 'environments', 'environment-mesh-jobs', 'sets', 'tmp'].map(dir => mkdir(path.join(this.root, dir), { recursive: true }))); }
  file(collection: string, id: string, extension = 'json') {
    if (!validId(id)) throw new AppError(400, 'INVALID_ID', 'Invalid record ID.');
    return path.join(this.root, collection, `${id}.${extension}`);
  }
  async put(collection: string, id: string, value: unknown) {
    const file = this.file(collection, id), serialized = JSON.stringify(value, null, 2);
    await this.exclusive(file, async () => {
      const temporary = `${file}.${uid()}.tmp`;
      try {
        await writeFile(temporary, serialized);
        for (let attempt = 0; ; attempt++) {
          try { await rename(temporary, file); break; }
          catch (error) {
            if (attempt >= 7 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
            await delay(20 * (attempt + 1));
          }
        }
      } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    });
  }
  async get<T>(collection: string, id: string): Promise<T> {
    const file = this.file(collection, id);
    try { return await this.exclusive(file, async () => JSON.parse(await readFile(file, 'utf8')) as T); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError(404, 'NOT_FOUND', 'This saved record could not be found.'); throw error; }
  }
  private async exclusive<T>(file: string, action: () => Promise<T>): Promise<T> {
    const operation = (this.operations.get(file) ?? Promise.resolve()).catch(() => undefined).then(action);
    this.operations.set(file, operation);
    try { return await operation; } finally { if (this.operations.get(file) === operation) this.operations.delete(file); }
  }
  async remove(collection: string, id: string) {
    const file = this.file(collection, id);
    await this.exclusive(file, () => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; }));
  }
  async list<T>(collection: string): Promise<T[]> {
    const files = await readdir(path.join(this.root, collection));
    const records = await Promise.all(files.filter(f => f.endsWith('.json')).map(f => this.get<T>(collection, f.slice(0, -5)).catch(error => {
      if (error instanceof AppError && error.status === 404) return undefined;
      throw error;
    })));
    return records.filter(record => record !== undefined) as T[];
  }
  async asset(bytes: Buffer, mimeType: string, role: Asset['role'], metadata: Partial<Pick<Asset, 'duration' | 'width' | 'height'>> = {}): Promise<Asset> {
    const id = createHash('sha256').update(role).update(bytes).digest('hex');
    try { return await this.get<Asset>('assets', id); } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
    const asset: Asset = { id, mimeType, role, size: bytes.length, createdAt: new Date().toISOString(), ...metadata };
    await writeFile(this.file('assets', id, 'bin'), bytes); await this.put('assets', id, asset); return asset;
  }
  async requireAsset(id: string, role?: Asset['role']) { const asset = await this.get<Asset>('assets', id); if (role && asset.role !== role) throw new AppError(400, 'ASSET_ROLE', `Expected a ${role} asset.`); return asset; }
  async references(project: Project) {
    // Include frozen graph revisions and take media, not just the current output.
    if (project.workflow || project.cameraTakes?.length) {
      await Promise.all(sceneAssetReferences(project).map(ref => this.requireAsset(ref.id, ref.role)));
      return;
    }
    await Promise.all(project.objects.map(o => skinSettings(o.appearance).textureAssetId).filter((id): id is string => !!id).map(id => this.requireAsset(id, 'texture')));
    await Promise.all(project.objects.filter(o => o.modelAssetId).map(o => this.requireAsset(o.modelAssetId!, o.kind === 'humanoid' ? 'character' : 'model')));
    if (project.environment) await this.environmentReferences(project.environment);
    if (project.sceneKnowledge) {
      await Promise.all(project.sceneKnowledge.sources.map(async source => {
        await this.requireAsset(source.assetId, source.kind === 'video' ? 'scene-video' : 'reference');
        await Promise.all((source.frames ?? []).map(frame => this.requireAsset(frame.assetId, 'reference')));
      }));
      const run = project.sceneKnowledge.run;
      if (run) {
        await Promise.all(environmentSourceIds(run.request).map(id => this.requireAsset(id, 'reference')));
        if (run.job?.environment) await this.environmentReferences(run.job.environment);
      }
    }
    if (project.skybox) await this.requireAsset(project.skybox.assetId, 'skybox');
    const ids = [...new Set(project.objects.flatMap(o => o.referenceAssetIds))];
    await Promise.all(ids.map(id => this.requireAsset(id, 'reference')));
    if (project.generation) {
      await Promise.all([...new Set([...project.generation.imageAssetIds ?? [], ...project.generation.referenceAssetIds ?? []])].map(id => this.requireAsset(id, 'reference')));
      await this.requireAsset(project.generation.guideAssetId, 'guide');
      await Promise.all([...new Set(Object.values(project.generation.imageSources ?? {}))].map(id => this.requireAsset(id, 'guide')));
      if (project.generation.outputAssetId) await this.requireAsset(project.generation.outputAssetId, 'output');
    }
  }
  private async environmentReferences(environment: Environment) {
    await this.requireAsset(environment.assetId, environment.format === 'glb' ? 'environment-mesh' : 'environment');
    if (environment.colliderAssetId) await this.requireAsset(environment.colliderAssetId, 'collider');
    if (environment.meshAssetId) await this.requireAsset(environment.meshAssetId, 'environment-mesh');
    if (environment.thumbnailAssetId) await this.requireAsset(environment.thumbnailAssetId, 'reference');
  }
}
export type ProjectRecord = { project: Project; updatedAt: string };
export type StoredJob = Job & { model: string; sourceSignature: string; fingerprint: string; baselineAssetId?: string; lastBaselineAssetId?: string };
export type StoredRecord = ProjectRecord | Proposal | StoredJob | SavedObject;
