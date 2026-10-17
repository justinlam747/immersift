import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshBasicMaterial, Texture, TextureLoader } from 'three';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { retargetHunyuanMotion } from '../src/scene/motionRetarget';
import { buildMannequin } from '../src/scene/mannequin';
import { HUMANOID_ID, type AnimationAsset, type Project, type SceneObject } from '../src/core/project';
import { inspectCharacter } from '../src/core/characterAsset';
import { disposeModel } from '../src/scene/modelAsset';
import type { MotionJob } from '../src/core/api';
import { sceneSignature } from '../src/core/proposals';
import { AppError, FileStore } from './storage';
import type { Providers } from './providers';

// FBXLoader and the mannequin are renderer-independent, but the Three loaders
// expect these browser globals when they parse an asset in Node.
Object.assign(globalThis, { window: { URL } });
TextureLoader.prototype.load = function () { return new Texture(); };

type StoredMotionJob = MotionJob & { project: Project };
type MotionInput = { id: string; prompt: string; duration: number; objectId?: string };

export async function loadMotionRig(store: FileStore, object: SceneObject) {
  // Retargeting needs geometry and bones, never image decoding or texture URLs.
  const parse = (bytes: Buffer) => new GLTFLoader().register(() => ({
    name: 'motion-rig-materials', loadMaterial: async () => new MeshBasicMaterial(),
  })).parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const reference = (await parse(await readFile(path.resolve('public/models/humanoid.glb')))).scene;
  if (!object.modelAssetId) return buildMannequin(reference);
  try {
    await store.requireAsset(object.modelAssetId, 'character');
    const bytes = await readFile(store.file('assets', object.modelAssetId, 'bin'));
    inspectCharacter(bytes);
    const asset = (await parse(bytes)).scene;
    try { return buildMannequin(asset, { assetId: object.modelAssetId, reference }); }
    catch (error) { disposeModel(asset); throw error; }
  } finally { disposeModel(reference); }
}

export class MotionJobs {
  private running = new Set<string>();
  private creating = new Map<string, Promise<StoredMotionJob>>();
  constructor(private store: FileStore, private providers: Providers) {}

  async recover() {
    for (const job of await this.store.list<StoredMotionJob>('motion-jobs')) {
      if (job.status === 'running') await this.store.put('motion-jobs', job.id, { ...job, status: 'failed', error: 'The motion generation stopped during server restart. Start a new regeneration request.' });
    }
  }

  private match(existing: StoredMotionJob, project: Project, input: MotionInput) {
    const objectId = input.objectId ?? HUMANOID_ID;
    if (existing.projectId !== project.id || (existing.objectId ?? HUMANOID_ID) !== objectId || existing.prompt !== input.prompt || existing.duration !== input.duration || existing.project.objects.find(object => object.id === objectId)?.modelAssetId !== project.objects.find(object => object.id === objectId)?.modelAssetId) throw new AppError(409, 'ID_CONFLICT', 'This motion request belongs to a different scene, target or performance. Use a new request ID.');
    return existing;
  }

  async create(project: Project, input: MotionInput) {
    const pending = this.creating.get(input.id);
    if (pending) return this.match(await pending, project, input);
    const operation = this.prepare(project, input); this.creating.set(input.id, operation);
    try { return await operation; } finally { this.creating.delete(input.id); }
  }

  private async prepare(project: Project, input: MotionInput) {
    if (!this.providers.configured.hunyuanMotion) throw new AppError(503, 'HUNYUAN_MOTION_NOT_CONFIGURED', 'Hunyuan Motion is unavailable: configure FAL_KEY on the server.');
    const objectId = input.objectId ?? HUMANOID_ID;
    const target = project.objects.find(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden);
    if (!target) throw new AppError(400, 'NO_HUMANOID', 'Select a visible humanoid before generating motion.');
    if (target.modelAssetId) await this.store.requireAsset(target.modelAssetId, 'character');
    if (!Number.isFinite(input.duration) || input.duration < .5 || input.duration > 10) throw new AppError(400, 'MOTION_DURATION', 'Motion duration must be between 0.5 and 10 seconds.');
    if (!input.prompt.trim()) throw new AppError(400, 'MOTION_PROMPT', 'Describe one humanoid action before generating motion.');
    try {
      return this.match(await this.store.get<StoredMotionJob>('motion-jobs', input.id), project, input);
    }
    catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
    const job: StoredMotionJob = { id: input.id, projectId: project.id, objectId, status: 'running', createdAt: new Date().toISOString(), prompt: input.prompt, duration: input.duration, model: 'fal-ai/hunyuan-motion', baseSignature: sceneSignature(project), project };
    await this.store.put('motion-jobs', job.id, job);
    if (!this.running.has(job.id)) { this.running.add(job.id); void this.run(job).finally(() => this.running.delete(job.id)); }
    return job;
  }

  async get(id: string) { return this.store.get<MotionJob>('motion-jobs', id); }

  private async run(job: StoredMotionJob) {
    let mannequin: Awaited<ReturnType<typeof loadMotionRig>> | undefined;
    try {
      const target = job.project.objects.find(object => object.id === (job.objectId ?? HUMANOID_ID))!;
      mannequin = await loadMotionRig(this.store, target);
      const bytes = await this.providers.motion(job.prompt, job.duration);
      const source = new FBXLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
      const animation: AnimationAsset = retargetHunyuanMotion(source, mannequin, { id: `hunyuan-motion-${job.id}`, name: job.prompt.trim().slice(0, 120), duration: job.duration });
      await this.store.put('motion-jobs', job.id, { ...job, status: 'completed', animation });
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Hunyuan Motion could not be retargeted onto the selected character rig.';
      await this.store.put('motion-jobs', job.id, { ...job, status: 'failed', error: message });
    } finally { mannequin?.dispose(); }
  }
}
