import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeObject, makeProject, type Generation, type Project } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { estimateVideoCost } from '../src/core/videoModels';
import type { Job } from '../src/core/api';
import type { GuideExportOptions } from '../src/scene/guideExport';
import type { OutputSession } from '../src/core/outputSession';

const fakes = vi.hoisted(() => ({
  live: null as Project | null, saved: new Map<string, Project>(),
  upload: vi.fn(), generate: vi.fn(), job: vi.fn(), save: vi.fn(), load: vi.fn(), export: vi.fn(),
}));
vi.mock('../src/core/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/core/api')>();
  return { ...actual, api: { upload: fakes.upload, generate: fakes.generate, job: fakes.job, saveProject: fakes.save, project: fakes.load } };
});
vi.mock('../src/core/store', () => ({ studio: {
  get: () => ({ project: fakes.live! }),
  generation: (generation: Generation) => { fakes.live = { ...fakes.live!, generation }; },
} }));
vi.mock('../src/scene/guideExport', () => ({ exportGuide: fakes.export, guideViewSignature: () => undefined }));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));

const key = 'immersift-output-session-v1';
let storage: Map<string, string>;
const readSession = () => JSON.parse(storage.get(key)!) as OutputSession;
function jobFor(project: Project, id: string, status: Job['status'] = 'queued'): Job {
  return { id, projectId: project.id, status, mode: 'live', guideAssetId: 'guide-new', referenceAssetIds: [], prompt: 'Original direction', duration: project.duration,
    resolution: '480p', createdAt: new Date().toISOString(), submittedAt: new Date().toISOString(), ...(status === 'completed' ? { outputAssetId: 'video-new', finishedAt: new Date().toISOString() } : {}) };
}

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
  storage = new Map();
  vi.stubGlobal('localStorage', { getItem: (id: string) => storage.get(id) ?? null, setItem: (id: string, value: string) => storage.set(id, value), removeItem: (id: string) => storage.delete(id) });
  fakes.live = { ...makeProject(), objects: [makeObject('box')], name: 'Original composition' }; fakes.saved.clear();
  fakes.export.mockImplementation(async (options: GuideExportOptions) => ({ blob: new Blob(['guide']), project: options.project }));
  fakes.upload.mockResolvedValue({ id: 'guide-new' });
  fakes.save.mockImplementation(async (project: Project) => { fakes.saved.set(project.id, structuredClone(project)); return project; });
  fakes.load.mockImplementation(async (id: string) => structuredClone(fakes.saved.get(id)!));
  fakes.generate.mockImplementation(async (project: Project, _prompt: string, id: string) => jobFor(project, id));
  fakes.job.mockImplementation(async (id: string) => jobFor(fakes.generate.mock.calls[0][0], id));
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('output session recovery and scene isolation', () => {
  it('bounds rapid frame updates while publishing the final frame and stage transitions immediately', async () => {
    let progress: NonNullable<GuideExportOptions['onProgress']> | undefined, finish: (() => void) | undefined, now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    fakes.export.mockImplementation((options: GuideExportOptions) => new Promise(resolve => {
      progress = options.onProgress;
      finish = () => resolve({ blob: new Blob(['guide']), project: options.project });
    }));
    const output = await import('../src/core/outputSession'), preparation = output.startOutput(fakes.live!, 'prepare');
    progress!({ stage: 'rendering', completed: 0, total: 300 });
    expect(output.useOutputSession()).toMatchObject({ stage: 'rendering', completed: 0 });
    const displayed = new Set<number>();
    for (let frame = 1; frame < 300; frame++) {
      now = frame;
      progress!({ stage: 'rendering', completed: frame, total: 300 });
      displayed.add(output.useOutputSession()!.completed!);
    }
    expect(displayed.size).toBeLessThan(5);
    progress!({ stage: 'rendering', completed: 300, total: 300 });
    expect(output.useOutputSession()).toMatchObject({ stage: 'rendering', completed: 300 });
    progress!({ stage: 'encoding', completed: 0, total: 1 });
    expect(output.useOutputSession()).toMatchObject({ stage: 'encoding', completed: 0, total: 1 });
    clock.mockRestore(); finish!(); await preparation;
    expect(output.useOutputSession()!.stage).toBe('ready');
  });

  it('submits the click-time snapshot while merging metadata into edits made during export', async () => {
    const source = structuredClone(fakes.live!), start = new Date().toISOString();
    fakes.export.mockImplementation(async (options: GuideExportOptions) => {
      fakes.live = { ...fakes.live!, duration: 10, name: 'Edited while rendering', objects: [...fakes.live!.objects, makeObject('box')] };
      options.onProgress?.({ stage: 'rendering', completed: 1, total: 150 });
      vi.setSystemTime(Date.now() + 12_000);
      return { blob: new Blob(['guide']), project: options.project };
    });
    const output = await import('../src/core/outputSession');
    await output.startOutput(fakes.live!, 'generate', { instructions: 'Original direction', videoResolution: '480p' });
    await vi.advanceTimersByTimeAsync(0);
    const sent = fakes.generate.mock.calls[0][0] as Project;
    expect(sent.name).toBe(source.name); expect(sent.objects).toEqual(source.objects); expect(sent.duration).toBe(source.duration);
    expect(fakes.live!.name).toBe('Edited while rendering'); expect(fakes.live!.objects).toHaveLength(2); expect(fakes.live!.duration).toBe(10);
    expect(fakes.saved.get(source.id)!.objects).toHaveLength(2);
    expect(fakes.live!.generation!.sourceSignature).toBe(sceneSignature(source));
    expect(fakes.live!.generation!.sourceSignature).not.toBe(sceneSignature(fakes.live!));
    expect(readSession().startedAt).toBe(start); expect(readSession().stage).toBe('queued');
    await output.startOutput(fakes.live!, 'generate', { instructions: 'Another direction' });
    expect(fakes.generate).toHaveBeenCalledOnce();
  });

  it('saves completion into the latest source project after a project switch without replacing the active scene', async () => {
    const original = structuredClone(fakes.live!), other = { ...makeProject(), name: 'Other project' };
    fakes.saved.set(original.id, { ...original, name: 'Later saved edits', objects: [...original.objects, makeObject('box')] });
    fakes.export.mockImplementation(async (options: GuideExportOptions) => { fakes.live = other; return { blob: new Blob(['guide']), project: options.project }; });
    const output = await import('../src/core/outputSession');
    await output.startOutput(original, 'generate', { instructions: 'Original direction' });
    await vi.advanceTimersByTimeAsync(0);
    const id = readSession().id, latest = fakes.saved.get(original.id)!;
    fakes.saved.set(original.id, { ...latest, name: 'Edited again after submission', objects: [...latest.objects, makeObject('box')] });
    fakes.job.mockResolvedValue(jobFor(original, id, 'completed'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(fakes.live).toBe(other); expect(other.generation).toBeUndefined();
    expect(fakes.saved.get(original.id)).toMatchObject({ name: 'Edited again after submission', generation: { jobId: id, outputAssetId: 'video-new' } });
    expect(fakes.saved.get(original.id)!.objects).toHaveLength(3); expect(readSession().stage).toBe('ready');
  });

  it('retries an ambiguous submission using the exact frozen payload and ID despite newer live edits', async () => {
    const { ApiError } = await import('../src/core/api');
    fakes.generate.mockRejectedValueOnce(new Error('Connection lost after dispatch'));
    fakes.job.mockRejectedValue(new ApiError(404, 'JOB_NOT_FOUND', 'Not confirmed yet'));
    const output = await import('../src/core/outputSession');
    await output.startOutput(fakes.live!, 'generate', { instructions: 'Original direction' });
    await vi.advanceTimersByTimeAsync(0);
    const originalCall = structuredClone(fakes.generate.mock.calls[0]), id = readSession().id;
    expect(readSession()).toMatchObject({ missing: true, submitted: true });
    fakes.live = { ...fakes.live!, duration: 10, name: 'Newer scene' };
    fakes.job.mockImplementation(async (jobId: string) => jobFor(originalCall[0], jobId));
    await output.retryOutputSubmission(); await vi.advanceTimersByTimeAsync(0);
    expect(fakes.generate.mock.calls[1]).toEqual(originalCall); expect(readSession()).toMatchObject({ id, stage: 'queued', missing: false });
    expect(fakes.export).toHaveBeenCalledOnce(); expect(fakes.upload).toHaveBeenCalledOnce();
    expect(fakes.live!.name).toBe('Newer scene'); expect(fakes.live!.duration).toBe(10);
  });

  it('uses live edits if the source project becomes active while its saved version is loading', async () => {
    const original = structuredClone(fakes.live!), other = makeProject();
    fakes.saved.set(original.id, original);
    fakes.export.mockImplementation(async (options: GuideExportOptions) => { fakes.live = other; return { blob: new Blob(['guide']), project: options.project }; });
    fakes.load.mockImplementationOnce(async () => {
      fakes.live = { ...original, name: 'Switched back and edited', objects: [...original.objects, makeObject('box')] };
      return original;
    });
    const output = await import('../src/core/outputSession'); await output.startOutput(original, 'prepare');
    expect(fakes.live!.name).toBe('Switched back and edited'); expect(fakes.live!.generation!.guideAssetId).toBe('guide-new');
    expect(fakes.saved.get(original.id)!.objects).toHaveLength(2); expect(fakes.saved.get(original.id)!.name).toBe('Switched back and edited');
  });

  it('persists edits finishing during a metadata save and clears a baseline tied to an older guide', async () => {
    fakes.live = { ...fakes.live!, generation: { guideAssetId: 'guide-old', sourceSignature: 'old-scene', baselineAssetId: 'old-baseline', imageAssetIds: ['old-baseline'], outputAssetId: 'video-old' } };
    fakes.save.mockImplementationOnce(async (project: Project) => {
      fakes.saved.set(project.id, structuredClone(project));
      fakes.live = { ...fakes.live!, name: 'Late edit', objects: [...fakes.live!.objects, makeObject('box')] };
      return project;
    });
    const output = await import('../src/core/outputSession'); await output.startOutput(fakes.live!, 'prepare');
    expect(fakes.save).toHaveBeenCalledTimes(2); expect(fakes.saved.get(fakes.live!.id)!.objects).toHaveLength(2);
    expect(fakes.live!.generation!.baselineAssetId).toBeUndefined(); expect(fakes.live!.generation!.imageAssetIds).toEqual(['old-baseline']);
    expect(fakes.live!.generation!.outputAssetId).toBe('video-old'); expect(fakes.live!.generation!.outputGuideAssetId).toBe('guide-old');
  });

  it('reports interrupted local preparation after reload without submitting a paid request', async () => {
    const at = new Date().toISOString();
    storage.set(key, JSON.stringify({ id: 'interrupted', project: fakes.live, mode: 'generate', stage: 'rendering', startedAt: at, stageStartedAt: at, stages: { loading: { startedAt: at }, rendering: { startedAt: at } } }));
    const output = await import('../src/core/outputSession'); output.initializeOutputSession();
    expect(readSession()).toMatchObject({ stage: 'failed' }); expect(readSession().error).toContain('no video request was submitted');
    expect(fakes.generate).not.toHaveBeenCalled(); expect(fakes.job).not.toHaveBeenCalled(); expect(fakes.export).not.toHaveBeenCalled();
  });

  it('recovers an accepted request after reload and preserves its original total clock', async () => {
    const at = '2026-10-10T11:58:00Z', id = 'accepted-request';
    fakes.live = { ...fakes.live!, generation: { guideAssetId: 'guide-new', sourceSignature: sceneSignature(fakes.live!), jobId: id } };
    storage.set(key, JSON.stringify({ id, project: fakes.live, mode: 'generate', stage: 'queued', startedAt: at, stageStartedAt: at, stages: { loading: { startedAt: at }, queued: { startedAt: at } }, submitted: true }));
    fakes.job.mockResolvedValue(jobFor(fakes.live!, id, 'completed'));
    const output = await import('../src/core/outputSession'); output.initializeOutputSession(); await vi.advanceTimersByTimeAsync(0);
    expect(fakes.generate).not.toHaveBeenCalled(); expect(readSession()).toMatchObject({ id, stage: 'ready', startedAt: at });
    expect(fakes.live!.generation!.outputAssetId).toBe('video-new'); expect(fakes.live!.generation!.outputGuideAssetId).toBe('guide-new');
  });

  it('keeps a newer saved request when an older request completes', async () => {
    const original = structuredClone(fakes.live!), output = await import('../src/core/outputSession');
    await output.startOutput(original, 'generate', { instructions: 'Original direction' }); await vi.advanceTimersByTimeAsync(0);
    const id = readSession().id, saves = fakes.save.mock.calls.length;
    fakes.live = { ...fakes.live!, generation: { ...fakes.live!.generation!, jobId: 'newer-request', outputAssetId: 'newer-video' } };
    fakes.job.mockResolvedValue(jobFor(original, id, 'completed'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(readSession().stage).toBe('ready');
    expect(fakes.live!.generation).toMatchObject({ jobId: 'newer-request', outputAssetId: 'newer-video' });
    expect(fakes.save).toHaveBeenCalledTimes(saves);
  });

  it('preserves new settings and image requests edited while the ready result is being saved', async () => {
    const original = structuredClone(fakes.live!), output = await import('../src/core/outputSession');
    await output.startOutput(original, 'generate', { instructions: 'Original direction' }); await vi.advanceTimersByTimeAsync(0);
    const id = readSession().id;
    fakes.save.mockImplementationOnce(async (project: Project) => {
      fakes.saved.set(project.id, structuredClone(project));
      fakes.live = { ...fakes.live!, generation: { ...fakes.live!.generation!, instructions: 'Next video direction', referenceAssetIds: ['next-reference'],
        imageRequest: { id: 'next-image', prompt: 'Next image', guideAssetId: 'guide-new' } } };
      return project;
    });
    fakes.job.mockResolvedValue(jobFor(original, id, 'completed'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(fakes.live!.generation).toMatchObject({ outputAssetId: 'video-new', outputGuideAssetId: 'guide-new', instructions: 'Next video direction',
      referenceAssetIds: ['next-reference'], imageRequest: { id: 'next-image' } });
    expect(fakes.saved.get(original.id)!.generation).toEqual(fakes.live!.generation);
  });

  it('stops before paid submission if saving fails and retains the previous result', async () => {
    fakes.live = { ...fakes.live!, generation: { guideAssetId: 'guide-old', sourceSignature: sceneSignature(fakes.live!), outputAssetId: 'video-old', jobId: 'previous-request' } };
    fakes.save.mockRejectedValue(new Error('Disk full'));
    const output = await import('../src/core/outputSession'); await output.startOutput(fakes.live!, 'generate', { instructions: 'New direction' });
    expect(readSession()).toMatchObject({ stage: 'failed', submitted: false }); expect(readSession().error).toContain('No video request was submitted');
    expect(fakes.generate).not.toHaveBeenCalled(); expect(fakes.live!.generation!.outputAssetId).toBe('video-old');
  });

  it('keeps the prior video provenance when preparing a replacement succeeds but submission is rejected', async () => {
    const { ApiError } = await import('../src/core/api');
    fakes.live = { ...fakes.live!, generation: { guideAssetId: 'guide-old', sourceSignature: 'old-scene', outputAssetId: 'video-old', jobId: 'previous-request' } };
    fakes.generate.mockRejectedValue(new ApiError(400, 'REFERENCE_LIMIT', 'Too many references'));
    const output = await import('../src/core/outputSession'); await output.startOutput(fakes.live!, 'generate', { instructions: 'New direction' });
    expect(readSession()).toMatchObject({ stage: 'failed', submitted: false });
    expect(fakes.live!.generation).toMatchObject({ guideAssetId: 'guide-new', outputAssetId: 'video-old', outputGuideAssetId: 'guide-old' });
    expect(fakes.live!.generation!.jobId).toBeUndefined(); expect(fakes.job).not.toHaveBeenCalled();
  });

  it('retains the recorded video quote when preparing an updated motion guide', async () => {
    const original = structuredClone(fakes.live!), costEstimate = estimateVideoCost('seedance-fast', '480p', original.duration, original.duration)!;
    fakes.job.mockImplementation(async (id: string) => ({ ...jobFor(original, id, 'completed'), costEstimate }));
    const output = await import('../src/core/outputSession');
    await output.startOutput(original, 'generate', { instructions: 'Original direction' }); await vi.advanceTimersByTimeAsync(0);
    const id = readSession().id;
    fakes.upload.mockResolvedValue({ id: 'guide-prepared' });
    await output.startOutput(fakes.live!, 'prepare');
    expect(readSession()).toMatchObject({ mode: 'prepare', stage: 'ready', previousJob: { id, costEstimate } });
    expect(fakes.live!.generation!.jobId).toBe(id); expect(fakes.generate).toHaveBeenCalledOnce();
    const { ApiError } = await import('../src/core/api');
    fakes.generate.mockRejectedValue(new ApiError(400, 'REFERENCE_LIMIT', 'Too many references'));
    await output.startOutput(fakes.live!, 'generate', { instructions: 'Replacement rejected' });
    expect(fakes.live!.generation!.jobId).toBeUndefined();
    await output.startOutput(fakes.live!, 'prepare');
    expect(readSession()).toMatchObject({ previousJob: { id, costEstimate } });
  });
});
