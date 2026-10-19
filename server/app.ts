import { Environments, worldProvider, type WorldProvider } from './environments';
import { EnvironmentMeshes } from './environmentMeshes';
import { MAX_GUIDE_UPLOAD_BYTES } from '../src/core/guideQuality';
import { importEnvironment } from './environmentImports';
import { importMeshEnvironment } from './meshEnvironmentImport';
import { staticSet, type SavedSet } from '../src/core/sets';
import { saveHumanoidTexture } from './humanoidTexture';
import { skinSettings } from '../src/core/humanoidAppearance';
import { ObjectJobs } from './objectJobs';
import { CharacterJobs } from './characterJobs';
import { characterJobInputSchema } from '../src/core/characterGeneration';
import { objectJobInputSchema } from '../src/core/objectGeneration';
import express from 'express';
import { unlink } from 'node:fs/promises';
import { exportSceneFile, importSceneFile } from './sceneFiles';
import { MAX_SCENE_FILE_BYTES, MAX_SCENE_JSON_BYTES } from '../src/core/sceneFile';
import { saveSkybox } from './skybox';
import path from 'node:path';
import { z } from 'zod';
import { parseProject, uid, validId } from '../src/core/project';
import { applyProposal, objectSpecSchema } from '../src/core/proposals';
import { projectPreview } from '../src/core/projectPreview';
import { FileStore, AppError, type ProjectRecord } from './storage';
import { firstFrame, lastFrame, imageMime, saveGuide, videoExportAvailable } from './media';
import { assembleWorkflowVideo } from './workflowVideo';
import { liveProviders, type Providers } from './providers';
import { Jobs } from './jobs';
import { ImageJobs } from './imageJobs';
import { MotionJobs } from './motionJobs';
import type { ImageJob, SavedObject } from '../src/core/api';
import type { PhoneRelay } from './phoneRelay';
import { motionPromptContextSchema, promptTargetSchema } from '../src/core/outputPrompts';
import { Director } from './director';
import { DirectorAssets } from './directorAssets';
import { MAX_ENVIRONMENT_IMPORT_BYTES, environmentRequestSchema, validateEnvironmentInput } from '../src/core/environment';
import { sceneKnowledgeSchema } from '../src/core/sceneKnowledge';
import { analyzeSceneKnowledge, saveSceneVideo } from './sceneKnowledge';
import { sceneSignature } from '../src/core/proposals';
import { directorInputSchema } from '../src/core/director';
import { referenceScenePlanSchema } from '../src/core/referenceScene';
import { planReferenceScene } from './referenceScene';
import { validateReferenceImages } from './imageInputs';
import { ApiUsageStore } from './apiUsage';
import { attachAdmin, adminProviders, createAdminWaitlist, type AdminWaitlist } from './admin';

export async function createApp(options: { dataDir?: string; providers?: (store: FileStore) => Providers; phone?: PhoneRelay; worlds?: WorldProvider; sceneAnalyzer?: typeof analyzeSceneKnowledge; referenceScenePlanner?: typeof planReferenceScene; adminWaitlist?: AdminWaitlist } = {}) {
  const store = new FileStore(path.resolve(options.dataDir ?? process.env.DATA_DIR ?? 'data/studio')); await store.init();
  const usage = new ApiUsageStore(store); await usage.init();
  const providers = options.providers?.(store) ?? liveProviders(store), jobs = new Jobs(store, providers); await usage.run(() => jobs.recover());
  const objectJobs = new ObjectJobs(store, providers); await usage.run(() => objectJobs.recover());
  const characterJobs = new CharacterJobs(store, providers.characters); await usage.run(() => characterJobs.recover());
  const imageJobs = new ImageJobs(store, providers); await usage.run(() => imageJobs.recover());
  const motionJobs = new MotionJobs(store, providers); await usage.run(() => motionJobs.recover());
  const worlds = options.worlds ?? worldProvider(store);
  const environments = new Environments(store, worlds); await usage.run(() => environments.recover());
  const environmentMeshes = new EnvironmentMeshes(store, worlds); await usage.run(() => environmentMeshes.recover());
  const director = new Director(store, providers, motionJobs, new DirectorAssets(store, objectJobs, characterJobs, 1200, environments)); await usage.run(() => director.recover());
  const app = express(); app.disable('x-powered-by');
  app.use('/api', (_req, _res, next) => usage.run(next));
  app.use('/api', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store');
    const origin = req.get('origin');
    const allowed = new Set(['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4173', 'http://localhost:4173', `http://127.0.0.1:${process.env.PORT || 3001}`, `http://localhost:${process.env.PORT || 3001}`, process.env.APP_ORIGIN].filter(Boolean));
    if (origin && !allowed.has(origin)) return next(new AppError(403, 'ORIGIN_REJECTED', 'This origin is not allowed to access the local studio server.'));
    next();
  });
  const admin = options.adminWaitlist ? { waitlist: options.adminWaitlist, configured: true } : await createAdminWaitlist();
  attachAdmin(app, usage, admin.waitlist, adminProviders(admin.configured));
  app.get('/api/capabilities', (_req, res) => {
    res.json({ ...providers.configured, director: providers.configured.gemini, directorVoice: Boolean(process.env.GEMINI_API_KEY), videoExport: videoExportAvailable });
  });
  app.get('/api/phone', (_req, res) => res.json({ enabled: !!options.phone }));
  options.phone?.routes(app);
  app.post('/api/environments/mesh/import', express.raw({ type: ['model/gltf-binary', 'application/octet-stream'], limit: '250mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'INVALID_MESH', 'Upload a GLB environment.');
    res.status(201).json(await importMeshEnvironment(store, req.body, req.query.name));
  });
  app.post('/api/environment-imports', (req, _res, next) => {
    if (Number(req.get('content-length')) > MAX_ENVIRONMENT_IMPORT_BYTES) return next(new AppError(413, 'TOO_LARGE', 'Environment imports must be 512 MB or smaller.'));
    next();
  }, express.raw({ type: 'application/octet-stream', limit: MAX_ENVIRONMENT_IMPORT_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'INVALID_ENVIRONMENT_IMPORT', 'Upload an SPZ, Gaussian PLY or .splat file as binary data.');
    res.status(201).json(await importEnvironment(store, req.body, req.query.filename));
  });
  app.post('/api/scene-knowledge/video', express.raw({ type: ['video/*', 'application/octet-stream'], limit: '50mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'INVALID_SCENE_VIDEO', 'Upload an MP4, MOV or WebM scene video.');
    res.status(201).json(await saveSceneVideo(store, req.body));
  });
  app.post('/api/motion-reference', express.raw({ type: ['video/*', 'application/octet-stream'], limit: '50mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'INVALID_SCENE_VIDEO', 'Upload an MP4, MOV or WebM reference video.');
    const result = await saveSceneVideo(store, req.body, { minDuration: .5, maxDuration: 10, sampleFrames: false });
    res.status(201).json(result.asset);
  });
  const assetUpload = express.raw({ type: ['image/*', 'video/*', 'application/octet-stream'], limit: '50mb' });
  const guideUpload = express.raw({ type: ['video/*', 'application/octet-stream'], limit: MAX_GUIDE_UPLOAD_BYTES });
  app.post('/api/assets', (req, res, next) => (req.query.role === 'guide' ? guideUpload : assetUpload)(req, res, next), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError(400, 'EMPTY_ASSET', 'Upload an image or guide video.');
    if (req.query.role === 'texture') return res.status(201).json(await saveHumanoidTexture(store, req.body));
    if (req.query.role === 'skybox') return res.status(201).json(await saveSkybox(store, req.body));
    if (req.query.role === 'guide') return res.status(201).json(await saveGuide(store, req.body, Number(req.query.duration), { fps: req.query.fps ? Number(req.query.fps) : 30, aspectRatio: req.query.aspectRatio ? String(req.query.aspectRatio) : '16:9', resolution: req.query.resolution ? String(req.query.resolution) : '720p' }));
    if (req.query.role !== 'reference' || req.body.length > 30_000_000) throw new AppError(400, 'INVALID_ASSET', 'Reference images must be under 30 MB.');
    res.status(201).json(await store.asset(req.body, imageMime(req.body), 'reference'));
  });
  app.get('/api/assets/:id/file', async (req, res) => {
    const asset = await store.requireAsset(req.params.id);
    const extension = ({ 'model/gltf-binary': 'glb', 'application/x-spz': 'spz', 'application/x-ply': 'ply', 'application/x-splat': 'splat' } as Record<string, string>)[asset.mimeType]
      ?? asset.mimeType.split('/')[1].replace('jpeg', 'jpg');
    res.setHeader('Content-Type', asset.mimeType); res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${asset.role}-${asset.id.slice(0, 10)}.${extension}"`);
    res.sendFile(store.file('assets', asset.id, 'bin'));
  });
  app.get('/api/assets/:id', async (req, res) => res.json(await store.requireAsset(req.params.id)));
  app.get('/api/assets/:id/first-frame', async (req, res) => res.json(await firstFrame(store, req.params.id)));
  app.get('/api/assets/:id/last-frame', async (req, res) => res.json(await lastFrame(store, req.params.id)));
  app.post('/api/scene-files/import', express.raw({ type: 'application/octet-stream', limit: MAX_SCENE_FILE_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'INVALID_SCENE_FILE', 'Upload an .immersift scene package.');
    res.status(201).json(await importSceneFile(store, req.body));
  });
  app.use(express.json({ limit: MAX_SCENE_JSON_BYTES }));
  app.post('/api/workflow/assemble', async (req, res) => res.status(201).json(await assembleWorkflowVideo(store, req.body)));
  app.post('/api/scene-files/export', async (req, res, next) => {
    const { file, name } = await exportSceneFile(store, parseProject(JSON.stringify(req.body)));
    res.download(file, name, error => {
      void unlink(file).catch(next);
      if (error && !res.headersSent) next(error);
    });
  });
  app.post('/api/scene-knowledge/analyze', async (req, res) => {
    const input = z.object({ knowledge: sceneKnowledgeSchema }).strict().parse(req.body);
    res.json(await (options.sceneAnalyzer ?? analyzeSceneKnowledge)(store, input.knowledge));
  });
  app.post('/api/scene-references', async (req, res) => {
    const input = z.object({ assetId: z.string().refine(validId), description: z.string().max(1000).default('') }).strict().parse(req.body);
    validateReferenceImages([await store.requireAsset(input.assetId, 'reference')]);
    const plan = referenceScenePlanSchema.safeParse(await (options.referenceScenePlanner ?? planReferenceScene)(store, input.assetId, input.description));
    if (!plan.success) throw new AppError(502, 'INVALID_REFERENCE_SCENE', 'The scene reference was incomplete. Your scene has not changed; retry the request.');
    res.json(plan.data);
  });
  app.post('/api/environment-jobs', async (req, res) => {
    const { id, projectId, ...input } = environmentRequestSchema.extend({ id: z.string().refine(validId), projectId: z.string().refine(validId) }).strict().parse(req.body);
    try { validateEnvironmentInput(input); }
    catch (error) { throw new AppError(400, 'INVALID_ENVIRONMENT_REQUEST', (error as Error).message); }
    res.status(202).json(await environments.create(id, projectId, input));
  });
  app.get('/api/environment-jobs/:id', async (req, res) => res.json(await environments.refresh(req.params.id)));
  app.get('/api/environment-jobs/:id/status', async (req, res) => res.json(await environments.get(req.params.id)));
  app.post('/api/environment-mesh-jobs', async (req, res) => {
    const input = z.object({ project: z.unknown() }).strict().parse(req.body);
    res.status(202).json(await environmentMeshes.create(parseProject(JSON.stringify(input.project))));
  });
  app.get('/api/environment-mesh-jobs/:id', async (req, res) => res.json(await environmentMeshes.refresh(req.params.id)));
  app.post('/api/output-prompts', async (req, res) => {
    const input = z.object({ project: z.unknown(), target: promptTargetSchema, prompt: z.string().trim().min(1).max(4000), previous: z.string().max(4000).optional(), motion: motionPromptContextSchema.optional() }).strict().parse(req.body);
    if (input.target === 'motion' && !input.motion) throw new AppError(400, 'MOTION_CONTEXT', 'Select a character and motion duration before optimizing.');
    res.json(await providers.refinePrompt(parseProject(JSON.stringify(input.project)), input.target, input.prompt, input.previous, input.motion));
  });
  const requestSignal = (res: express.Response) => {
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    return controller.signal;
  };
  app.post('/api/director/turns', async (req, res) => res.json(await director.turn(req.body, requestSignal(res))));
  app.get('/api/director/projects/:id', async (req, res) => res.json(await director.agent.get(req.params.id)));
  app.post('/api/director/projects/:id/memories', async (req, res) => {
    const input = z.object({ id: z.string().refine(validId).optional(), text: z.string().trim().min(1).max(1000), kind: z.enum(['preference', 'lesson']).default('preference'), locked: z.boolean().default(true) }).strict().parse(req.body);
    res.json(await director.agent.remember(req.params.id, input));
  });
  app.delete('/api/director/projects/:id/memories/:memoryId', async (req, res) => res.json(await director.agent.forget(req.params.id, req.params.memoryId)));
  app.delete('/api/director/projects/:id/conversation', async (req, res) => res.json(await director.agent.clearConversation(req.params.id)));
  app.patch('/api/director/projects/:id/takes/:takeId', async (req, res) => {
    const input = z.object({ rating: z.number().int().min(1).max(5).optional(), feedback: z.string().max(2000).optional() }).strict().parse(req.body);
    res.json(await director.agent.updateTake(req.params.id, req.params.takeId, input));
  });
  app.post('/api/director/projects/:id/takes/:takeId/assessment', async (req, res) => {
    const body = z.object({ input: directorInputSchema, signature: z.string().max(100) }).strict().parse(req.body);
    const project = parseProject(JSON.stringify(body.input.project));
    const take = (await director.agent.get(req.params.id)).takes.find(take => take.id === req.params.takeId);
    if (take?.status !== 'completed' || !take.environment || project.id !== req.params.id || project.environment?.assetId !== take.environment.assetId || project.environment?.provenance.worldId !== take.environment.provenance.worldId)
      throw new AppError(409, 'DIRECTOR_TAKE_CHANGED', 'Apply this saved take before assessing it.');
    if (sceneSignature(project) !== body.signature) throw new AppError(409, 'DIRECTOR_STALE', 'Capture the current scene again before assessing.');
    const turn = await director.turn({ ...body.input, project, agent: { ...body.input.agent, mode: 'explore' },
      text: 'Assess the generated scene against the original brief and generation prompt in agentTask. Call capture_scene_views and assess_scene. Report evidence and suggestions. Do not generate or change anything.',
      agentTask: { kind: 'assessment', brief: take.brief, prompt: take.prompt }, executionId: undefined }, requestSignal(res));
    if (turn.agent?.assessment) {
      await director.agent.updateTake(req.params.id, take.id, { assessment: turn.agent.assessment, assessmentSignature: body.signature });
      if (body.input.agent?.memoryEnabled !== false) {
        await director.agent.remember(req.params.id, { text: `Visual assessment of take ${take.id}: ${turn.agent.assessment.summary}`.slice(0, 1000), kind: 'lesson' }, 'agent').catch(error => {
          if (!(error instanceof AppError && error.code === 'DIRECTOR_MEMORY_LIMIT')) throw error;
        });
      }
    }
    res.json(turn);
  });
  app.post('/api/director/proposals/:id/decision', async (req, res) => res.json(await director.decide(req.params.id, req.body)));
  app.get('/api/director/executions/:id', async (req, res) => res.json(await director.get(req.params.id)));
  app.get('/api/projects', async (_req, res) => res.json((await store.list<ProjectRecord>('projects')).map(({ project, updatedAt }) => ({
    id: project.id, name: project.name, updatedAt, duration: project.duration,
    objectCount: project.objects.filter(object => !object.hidden).length,
    hasMotion: project.tracks.some(track => track.keys.length > 0) || !!project.clips?.length,
    preview: projectPreview(project),
  })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
  app.get('/api/projects/:id', async (req, res) => res.json((await store.get<ProjectRecord>('projects', req.params.id)).project));
  app.delete('/api/projects/:id', async (req, res) => {
    await store.remove('projects', req.params.id);
    res.status(204).end();
  });
  app.put('/api/projects/:id', async (req, res) => {
    const project = parseProject(JSON.stringify(req.body));
    if (project.id !== req.params.id) throw new AppError(400, 'PROJECT_ID', 'Project ID does not match the saved scene.');
    await store.references(project); await store.put('projects', project.id, { project, updatedAt: new Date().toISOString() }); res.json(project);
  });
  app.get('/api/sets', async (_req, res) => res.json(await store.list<SavedSet>('sets')));
  app.post('/api/sets', async (req, res) => {
    const input = z.object({ name: z.string().trim().min(1).max(120), project: z.unknown() }).strict().parse(req.body);
    const project = staticSet(parseProject(JSON.stringify(input.project)), input.name); await store.references(project);
    const set: SavedSet = { id: uid(), name: input.name, createdAt: new Date().toISOString(), project };
    await store.put('sets', set.id, set); res.status(201).json(set);
  });
  app.post('/api/sets/:id/shots', async (req, res) => {
    const set = await store.get<SavedSet>('sets', req.params.id);
    const project = staticSet(set.project, `${set.name.slice(0, 110)} shot`); await store.references(project);
    await store.put('projects', project.id, { project, updatedAt: new Date().toISOString() }); res.status(201).json(project);
  });
  app.get('/api/objects', async (_req, res) => res.json(await store.list<SavedObject>('objects')));
  app.post('/api/objects', async (req, res) => {
    const object = objectSpecSchema.parse(req.body); await Promise.all(object.referenceAssetIds.map(id => store.requireAsset(id, 'reference')));
    if (object.modelAssetId) await store.requireAsset(object.modelAssetId, object.kind === 'humanoid' ? 'character' : 'model');
    const texture = skinSettings(object.appearance).textureAssetId;
    if (texture) await store.requireAsset(texture, 'texture');
    const record: SavedObject = { id: uid(), object, createdAt: new Date().toISOString() }; await store.put('objects', record.id, record); res.status(201).json(record);
  });
  app.post('/api/proposals', async (req, res) => {
    const input = z.object({ kind: z.enum(['object', 'composition', 'movement']), prompt: z.string().trim().min(1).max(4000), project: z.unknown(), objectId: z.string().max(80), mode: z.literal('live') }).strict().parse(req.body);
    const project = parseProject(JSON.stringify(input.project));
    const proposal = await providers.propose(project, input.kind, input.prompt, input.objectId);
    applyProposal(project, proposal);
    if (proposal.content.kind === 'object' && proposal.content.object.modelAssetId) throw new AppError(400, 'MODEL_GENERATION_UNSUPPORTED', 'Generate model objects from the Objects panel.');
    if (proposal.content.kind === 'object') await Promise.all(proposal.content.object.referenceAssetIds.map(id => store.requireAsset(id, 'reference')));
    await store.put('proposals', proposal.id, proposal); res.status(201).json(proposal);
  });
  app.post('/api/jobs', async (req, res) => {
    const input = z.object({ id: z.string().refine(validId), prompt: z.string().trim().min(1).max(4000), project: z.unknown(), mode: z.literal('live') }).strict().parse(req.body);
    res.status(202).json(await jobs.create(input.id, parseProject(JSON.stringify(input.project)), input.prompt));
  });
  app.get('/api/jobs/:id', async (req, res) => res.json(await jobs.refresh(req.params.id)));
  app.post('/api/object-jobs', async (req, res) => res.status(202).json(await objectJobs.create(objectJobInputSchema.parse(req.body))));
  app.post('/api/character-jobs', async (req, res) => res.status(202).json(await characterJobs.create(characterJobInputSchema.parse(req.body))));
  app.get('/api/character-jobs', async (req, res) => res.json(await characterJobs.list(z.string().refine(validId).parse(req.query.projectId))));
  app.get('/api/character-jobs/:id', async (req, res) => res.json(await characterJobs.get(req.params.id)));
  app.post('/api/character-jobs/:id/resume', async (req, res) => res.status(202).json(await characterJobs.resume(req.params.id)));
  app.get('/api/object-jobs', async (req, res) => res.json(await objectJobs.list(z.string().refine(validId).parse(req.query.projectId))));
  app.get('/api/object-jobs/:id', async (req, res) => res.json(await objectJobs.get(req.params.id)));
  app.post('/api/image-jobs', async (req, res) => {
    const { projectId, ...input } = z.object({ id: z.string().refine(validId), projectId: z.string().refine(validId), prompt: z.string().trim().min(1).max(4000), guideAssetId: z.string().refine(validId).optional(), count: z.number().int().positive().optional(), paired: z.boolean().optional(), provider: z.enum(['gemini', 'flux']).optional(), referenceAssetIds: z.array(z.string().refine(validId)).optional() }).strict().parse(req.body);
    res.status(202).json(await imageJobs.create(projectId, input));
  });
  app.get('/api/image-jobs/:id', async (req, res) => res.json(await store.get<ImageJob>('image-jobs', req.params.id)));
  app.post('/api/motion-jobs', async (req, res) => {
    const input = z.object({ id: z.string().refine(validId), prompt: z.string().trim().min(1).max(4000), duration: z.number().finite().min(.5).max(10), objectId: z.string().refine(validId).optional(), project: z.unknown() }).strict().parse(req.body);
    res.status(202).json(await motionJobs.create(parseProject(JSON.stringify(input.project)), input));
  });
  app.get('/api/motion-jobs/:id', async (req, res) => res.json(await motionJobs.get(req.params.id)));
  app.use('/api', (_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Unknown API endpoint.')));
  app.use(express.static(path.resolve('dist')));
  app.get(['/admin', '/admin/'], (_req, res) => res.sendFile(path.resolve('dist/index.html')));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof AppError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    if (error instanceof z.ZodError) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Invalid request values. Check the input and try again.', details: error.issues.map(i => ({ path: i.path, message: i.message })) } });
    if (error instanceof SyntaxError || error instanceof Error && /Invalid|Unsupported|compatible|Duplicate/.test(error.message)) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: error.message.slice(0, 240) } });
    if ((error as { status?: number }).status === 413) return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'This upload exceeds the size limit.' } });
    res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'The server could not complete this request. Your scene has not changed.' } });
  });
  return { app, store, jobs, motionJobs, director, usage };
}
