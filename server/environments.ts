import { trackedFetch } from './apiUsage';
import { referenceImage, validateReferenceImages } from './imageInputs';
import { gunzipSync } from 'node:zlib';
import { MAX_ENVIRONMENT_SPLATS, environmentCost, environmentSchema, environmentRequestSchema, environmentSourceIds, validateEnvironmentInput, type EnvironmentJob, type EnvironmentRequest } from '../src/core/environment';
import { inspectModel } from '../src/core/modelAsset';
import { AppError, type FileStore } from './storage';
import { imageMime } from './media';
import { compileWorldRequest } from '../src/core/worldRequest';

export interface WorldResult {
  world_id?: string; id?: string;
  assets: { splats: { spz_urls: Record<string, string>; semantics_metadata?: { metric_scale_factor: number; ground_plane_offset: number } }; mesh?: { collider_mesh_url?: string }; thumbnail_url?: string };
}
export interface WorldMeshOperation {
  operation_id: string; done: boolean; error?: { message?: string } | null;
  response?: { asset_type: 'mesh'; format: 'glb'; url: string; mesh_variant?: 'textured' | 'vertex_colored' } | null;
}
export interface WorldMeshProvider {
  exportMesh(worldId: string): Promise<WorldMeshOperation>;
  pollMesh(id: string): Promise<WorldMeshOperation>;
  download(url: string, maxBytes?: number): Promise<Buffer>;
}
export interface WorldProvider extends WorldMeshProvider {
  submit(input: EnvironmentRequest): Promise<string>;
  poll(id: string): Promise<{ done: boolean; error?: { message?: string } | null; response?: WorldResult; metadata?: { progress?: { percentage?: number; status?: string } } }>;
}
export function worldProvider(store: FileStore): WorldProvider {
  async function request(route: string, body?: unknown) {
    const key = process.env.WORLDLABS_API_KEY;
    if (!key) throw new AppError(503, 'WORLDLABS_NOT_CONFIGURED', 'Configure WORLDLABS_API_KEY to generate environments.');
    const response = await trackedFetch(`https://api.worldlabs.ai/marble/v1/${route}`, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'WLT-Api-Key': key }, signal: AbortSignal.timeout(120_000),
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const detail = typeof error?.detail === 'string' ? error.detail : Array.isArray(error?.detail)
        ? error.detail.map((item: { msg?: unknown } | null) => typeof item?.msg === 'string' ? item.msg : '').filter(Boolean).join('; ') : '';
      const reason = detail.replaceAll(key, '[redacted]').slice(0, 1000);
      throw new AppError(502, response.status === 404 && route.startsWith('operations/') ? 'WORLDLABS_OPERATION_NOT_FOUND' : 'WORLDLABS_REQUEST_FAILED',
        `World Labs returned HTTP ${response.status}.${reason ? ` ${reason}` : ' Check the API key, credits and operation status before retrying.'}`);
    }
    return response.json();
  }
  return {
    async submit(input) {
      validateEnvironmentInput(input);
      const images = await Promise.all(environmentSourceIds(input).map(id => referenceImage(store, id)));
      const content = images.map(image => ({
        source: 'data_base64', data_base64: image.data, extension: image.mimeType.split('/')[1].replace('jpeg', 'jpg'),
      }));
      const result = await request('worlds:generate', compileWorldRequest(input, content));
      if (typeof result.operation_id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(result.operation_id)) throw new Error('World Labs returned no valid operation ID. Check provider history before starting another request.');
      return result.operation_id;
    },
    poll: id => request(`operations/${encodeURIComponent(id)}`),
    exportMesh: worldId => request(`worlds/${encodeURIComponent(worldId)}:export`, { asset_type: 'mesh', format: 'glb', mesh_variant: 'textured' }),
    pollMesh: id => request(`operations/${encodeURIComponent(id)}`),
    async download(url, maxBytes = 100_000_000) {
      for (let redirects = 0; redirects < 5; redirects++) {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
          !['worldlabs.ai', 'worldlabs-cdn.com', 'wlt-ai-cdn.art', 'storage.googleapis.com'].some(host => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)))
          throw new AppError(502, 'WORLD_ASSET_URL', 'World Labs returned an unsupported asset location.');
        const response = await trackedFetch(url, { redirect: 'manual', signal: AbortSignal.timeout(120_000) }, { provider: 'worldlabs', model: 'Marble assets', operation: 'transfer' });
        if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { url = new URL(response.headers.get('location')!, url).href; continue; }
        if (!response.ok || !response.body) throw new Error('Environment download failed. Retry preparation to download the same world.');
        const reader = response.body.getReader(), chunks: Buffer[] = []; let size = 0;
        try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length;
          if (size > maxBytes) throw new Error(`Environment asset exceeds ${maxBytes / 1_000_000} MB.`); chunks.push(Buffer.from(value));
        } } finally { await reader.cancel(); }
        return Buffer.concat(chunks);
      }
      throw new Error('Too many environment download redirects.');
    },
  };
}

export function inspectSpz(bytes: Buffer) {
  const data = gunzipSync(bytes, { maxOutputLength: 150_000_000 });
  if (data.length < 16 || data.readUInt32LE(0) !== 0x5053474e || ![2, 3, 4].includes(data.readUInt32LE(4)) ||
    data.readUInt32LE(8) < 1) throw new Error('Invalid or oversized environment splat asset.');
  if (data.readUInt32LE(8) > MAX_ENVIRONMENT_SPLATS) throw new AppError(502, 'ENVIRONMENT_SPLAT_LIMIT', 'Environment exceeds the 2 million splat limit.');
  return data;
}

export class Environments {
  private locks = new Map<string, Promise<EnvironmentJob>>();
  constructor(private store: FileStore, private provider: WorldProvider) {}
  private async exclusive(id: string, action: () => Promise<EnvironmentJob>) {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(action); this.locks.set(id, work);
    try { return await work; } finally { if (this.locks.get(id) === work) this.locks.delete(id); }
  }
  get(id: string) { return this.store.get<EnvironmentJob>('environments', id); }
  async recover() {
    for (const job of await this.store.list<EnvironmentJob>('environments')) if (job.status === 'submitting') {
      await this.store.put('environments', job.id, { ...job, status: 'failed', error: 'Submission was interrupted. Check World Labs history; this request will not be submitted twice.' });
    }
  }
  create(id: string, projectId: string, input: EnvironmentRequest) {
    return this.exclusive(id, async () => {
      validateEnvironmentInput(input);
      try {
        const existing = await this.get(id);
        const fields = Object.keys(environmentRequestSchema.shape) as (keyof EnvironmentRequest)[];
        if (existing.projectId !== projectId || fields.some(key => JSON.stringify(existing[key]) !== JSON.stringify(input[key]))) throw new AppError(409, 'ID_CONFLICT', 'This environment request ID is already in use.');
        return existing;
      } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
      const references = await Promise.all(environmentSourceIds(input).map(id => this.store.requireAsset(id, 'reference')));
      validateReferenceImages(references);
      const model = environmentCost(input.quality).model;
      const samples = (await this.store.list<EnvironmentJob>('environments')).filter(job => job.status === 'completed' && job.quality === input.quality && job.monitor?.model === model && job.monitor.submittedAt && job.monitor.providerCompletedAt)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 20)
        .map(job => Date.parse(job.monitor!.providerCompletedAt!) - Date.parse(job.monitor!.submittedAt!)).filter(ms => Number.isFinite(ms) && ms > 0).sort((a, b) => a - b);
      const estimates = samples.length >= 3 ? { estimateMinMs: samples[Math.floor((samples.length - 1) * .25)], estimateMaxMs: samples[Math.ceil((samples.length - 1) * .75)] } : {};
      const job: EnvironmentJob = { ...input, id, projectId, createdAt: new Date().toISOString(), status: 'submitting', monitor: { stage: 'submitting', model, ...estimates } };
      await this.store.put('environments', id, job);
      try { job.operationId = await this.provider.submit(input); job.status = 'running'; job.monitor = { ...job.monitor, stage: 'generating', submittedAt: new Date().toISOString() }; }
      catch (error) { job.status = 'failed'; job.error = (error as Error).message; }
      await this.store.put('environments', id, job); return job;
    });
  }
  refresh(id: string) {
    return this.exclusive(id, async () => {
      const job = await this.get(id);
      if (job.status === 'completed' || job.terminalFailure || !job.operationId) return job;
      try {
        const operation = await this.provider.poll(job.operationId);
        const progress = operation.metadata?.progress;
        job.monitor = { ...job.monitor, stage: operation.done ? 'downloading' : 'generating', lastCheckedAt: new Date().toISOString(),
          progressPercent: typeof progress?.percentage === 'number' && Number.isFinite(progress.percentage) && progress.percentage >= 0 && progress.percentage <= 100 ? progress.percentage : undefined,
          providerStatus: typeof progress?.status === 'string' ? progress.status.slice(0, 200) : undefined };
        if (operation.error) { job.terminalFailure = true; throw new Error(operation.error.message || 'World generation failed.'); }
        if (!operation.done) { job.status = 'running'; job.error = undefined; }
        else {
          job.monitor.providerCompletedAt ??= new Date().toISOString();
          await this.store.put('environments', id, job);
          const world = operation.response;
          const urls = [...new Set(['full_res', '500k', '100k'].map(tier => world?.assets?.splats?.spz_urls?.[tier]).filter((url): url is string => Boolean(url)))];
          if (!world || !urls.length) throw new Error('World Labs returned no SPZ environment.');
          const assets = job.assets ??= {};
          if (!assets.splat) {
            for (const [index, url] of urls.entries()) {
              const bytes = await this.provider.download(url);
              try { inspectSpz(bytes); }
              catch (error) {
                if (error instanceof AppError && error.code === 'ENVIRONMENT_SPLAT_LIMIT' && index < urls.length - 1) continue;
                throw error;
              }
              assets.splat = (await this.store.asset(bytes, 'application/octet-stream', 'environment')).id;
              break;
            }
            await this.store.put('environments', id, job);
          }
          if (world.assets.mesh?.collider_mesh_url && !assets.collider) {
            const mesh = await this.provider.download(world.assets.mesh.collider_mesh_url); inspectModel(mesh);
            assets.collider = (await this.store.asset(mesh, 'model/gltf-binary', 'collider')).id;
            await this.store.put('environments', id, job);
          }
          if (world.assets.thumbnail_url && !assets.thumbnail) {
            const thumbnail = await this.provider.download(world.assets.thumbnail_url);
            assets.thumbnail = (await this.store.asset(thumbnail, imageMime(thumbnail), 'reference')).id;
            await this.store.put('environments', id, job);
          }
          job.environment = environmentSchema.parse({ assetId: assets.splat, colliderAssetId: assets.collider, thumbnailAssetId: assets.thumbnail, name: job.name,
            position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
            metricScale: world.assets.splats.semantics_metadata?.metric_scale_factor ?? 1, groundOffset: world.assets.splats.semantics_metadata?.ground_plane_offset ?? 0,
            provenance: { name: job.name, prompt: job.prompt, sourceAssetId: job.sourceAssetId, sourceAssetIds: job.sourceAssetIds, referenceMode: job.referenceMode, quality: job.quality, worldId: world.world_id ?? world.id, model: environmentCost(job.quality).model } });
          job.status = 'completed'; job.error = undefined;
          job.monitor = { ...job.monitor, stage: 'ready', finishedAt: new Date().toISOString() };
        }
      } catch (error) { job.status = 'failed'; job.error = (error as Error).message; job.monitor = { ...job.monitor, stage: 'failed' }; }
      await this.store.put('environments', id, job); return job;
    });
  }
}
