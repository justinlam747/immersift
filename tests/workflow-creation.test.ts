import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type Asset } from '../src/core/api';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeObject, makeProject, parseProject, putKey, sample, type Project } from '../src/core/project';
import { studio } from '../src/core/store';
import { addWorkflowNode, connectWorkflow, createWorkflowNode, currentWorkflowRevision, updateWorkflowNode } from '../src/core/workflow';
import { createWorkflowMedia } from '../src/core/workflowCreation';
import { compositionTakeSource, runWorkflowNode, synchronizeWorkflow } from '../src/core/workflowSession';
import { registerGuideExporter } from '../src/scene/guideExport';
import { importedScene, sceneAssetReferences } from '../src/core/sceneFile';

vi.mock('../src/core/workflowSession', async original => {
  const actual = await original<typeof import('../src/core/workflowSession')>();
  return { ...actual, runWorkflowNode: (id: string) => actual.runWorkflowNode(id, { services: { upload: api.upload, save: api.saveProject, assemble: api.assembleWorkflowVideo } }) };
});

const asset = (id: string, role: Asset['role'] = 'reference', duration?: number): Asset => ({ id, role, duration, mimeType: role === 'reference' ? 'image/png' : 'video/mp4', size: 10, createdAt: new Date().toISOString() });
let unregister: () => void;
const render = vi.fn(async (options?: { project?: Project }) => ({ blob: new Blob(['video']), project: options!.project! }));
const graph = () => studio.get().project.workflow!;
function edit(id: string, config: Record<string, unknown>) { studio.editWorkflowProject(project => ({ ...project, workflow: updateWorkflowNode(project.workflow!, id, config) })); }
function take(duration = 3) {
  const id = studio.saveCurrentCameraTake('Recorded take', CAMERA_ID, { start: 1, duration });
  studio.editWorkflowProject(synchronizeWorkflow);
  const node = graph().nodes.find(node => node.type === 'take' && node.config.takeId === id)!;
  edit(node.id, { prompt: 'A warm cinematic scene' }); return node.id;
}
beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  studio.openProject({ ...makeProject(), duration: 8, camera: makeCamera(), objects: [...makeProject().objects, { ...makeObject('box'), id: 'moving-prop' }] });
  studio.patch({ exporting: false, phoneControl: false, preview: null, playing: false });
  render.mockClear(); unregister = registerGuideExporter(render);
  vi.spyOn(api, 'saveProject').mockImplementation(async project => project);
  vi.spyOn(api, 'upload').mockImplementation(async (_blob, role, duration) => asset(`guide-${duration}`, role, duration));
  vi.spyOn(api, 'imageJob').mockRejectedValue(new ApiError(404, 'MISSING', 'Missing'));
  vi.spyOn(api, 'generateImage').mockImplementation(async (projectId, input) => ({ ...input, projectId, status: 'completed', assetId: 'first-frame', createdAt: new Date().toISOString() }));
  vi.spyOn(api, 'job').mockRejectedValue(new ApiError(404, 'MISSING', 'Missing'));
  vi.spyOn(api, 'generate').mockImplementation(async (project, prompt, id) => { parseProject(JSON.stringify(project)); return { id, projectId: project.id, status: 'completed', mode: 'live', guideAssetId: project.generation!.guideAssetId, referenceAssetIds: [], prompt, duration: project.duration, resolution: '480p', outputAssetId: 'provider-video', createdAt: new Date().toISOString() }; });
  vi.spyOn(api, 'assembleWorkflowVideo').mockResolvedValue(asset('trimmed-video', 'output', 3));
  vi.spyOn(api, 'objectJob').mockRejectedValue(new ApiError(404, 'MISSING', 'Missing'));
  vi.spyOn(api, 'createObjectJob').mockImplementation(async input => ({ ...input, status: 'completed', createdAt: new Date().toISOString(), ...(input.stage === 'concept' ? { sourceAssetId: 'object-concept' } : { modelAssetId: 'object-model' }) }));
});
afterEach(() => { unregister(); studio.persistNow(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('composition workflow nodes', () => {
  it('freezes all object and humanoid movement, camera movement and scene state per independent take', () => {
    let project = studio.get().project;
    project = putKey(project, 'arm.L', 'rotation', 4, [60, 0, 0], 'linear', undefined, HUMANOID_ID);
    project = putKey(project, 'model', 'position', 4, [4, 1, 0], 'linear', undefined, 'moving-prop');
    project = putKey(project, 'model', 'position', 4, [0, 2, 6], 'linear', undefined, CAMERA_ID);
    studio.openProject(project);
    take(5); take(3);
    const saved = structuredClone(studio.get().project.cameraTakes!);
    studio.editWorkflowProject(project => ({ ...project, objects: [], tracks: [], clips: [] }));
    for (const recorded of saved) {
      const source = compositionTakeSource(studio.get().project, recorded);
      expect(source.start).toBe(1);
      expect(source.project.objects).toEqual(project.objects);
      expect(sample(source.project, 'arm.L', 'rotation', 2, HUMANOID_ID)).toEqual(sample(project, 'arm.L', 'rotation', 2, HUMANOID_ID));
      expect(sample(source.project, 'model', 'position', 2, 'moving-prop')).toEqual(sample(project, 'model', 'position', 2, 'moving-prop'));
      expect(sample(source.project, 'model', 'position', 2, CAMERA_ID)).toEqual(sample(project, 'model', 'position', 2, CAMERA_ID));
    }
    expect(parseProject(JSON.stringify(studio.get().project)).cameraTakes!.map(take => take.duration)).toEqual([5, 3]);
    const imported = importedScene(studio.get().project);
    expect(parseProject(JSON.stringify(imported)).cameraTakes![0].composition!.project.id).toBe(imported.id);
  });

  it('generates a first frame with the chosen provider, then pads and trims a short generated take', async () => {
    const id = take(); edit(id, { imageProvider: 'flux' });
    await createWorkflowMedia(id, 'image');
    expect(api.generateImage).toHaveBeenCalledWith(studio.get().project.id, expect.objectContaining({ provider: 'flux', guideAssetId: 'guide-3' }));
    expect(graph().nodes.find(node => node.id === id)!.config).toMatchObject({ firstFrameAssetId: 'first-frame' });
    await createWorkflowMedia(id, 'generate');
    expect(api.generate).toHaveBeenCalledWith(expect.objectContaining({ duration: 4, generation: expect.objectContaining({ baselineAssetId: 'first-frame', guideAssetId: 'guide-4' }) }), 'A warm cinematic scene', expect.any(String));
    expect(api.assembleWorkflowVideo).toHaveBeenCalledWith({ assetIds: ['provider-video'], trimDurations: [3], fps: 30, aspectRatio: '16:9' });
    expect(graph().nodes.find(node => node.type === 'generated')).toMatchObject({ status: 'completed', config: { duration: 3, assetId: 'trimmed-video' } });
    expect(sceneAssetReferences(studio.get().project)).toEqual(expect.arrayContaining([{ id: 'first-frame', role: 'reference' }, { id: 'trimmed-video', role: 'output' }]));
  });

  it('links generated clips in order and compiles them without submitting generation again', async () => {
    const id = take(); await createWorkflowMedia(id, 'generate');
    const first = graph().nodes.find(node => node.type === 'generated')!;
    const second = createWorkflowNode('generated', { assetId: 'second-video', duration: 5, sourceTakeId: 'second-take' });
    const final = createWorkflowNode('video-output', { fileName: 'My sequence', quality: 'standard', format: 'webm', aspectRatio: '9:16' });
    studio.editWorkflowProject(project => {
      let next = addWorkflowNode(addWorkflowNode(project.workflow!, second), final);
      next = connectWorkflow(next, { fromNodeId: first.id, fromPortId: 'sequence', toNodeId: second.id, toPortId: 'previous' });
      next = connectWorkflow(next, { fromNodeId: second.id, fromPortId: 'sequence', toNodeId: final.id, toPortId: 'clips' });
      return { ...project, workflow: next };
    });
    await runWorkflowNode(final.id);
    expect(api.generate).toHaveBeenCalledOnce();
    expect(api.assembleWorkflowVideo).toHaveBeenLastCalledWith({ assetIds: ['trimmed-video', 'second-video'], fps: 30, aspectRatio: '9:16', quality: 'standard', format: 'webm' });
    expect(currentWorkflowRevision(graph().nodes.find(node => node.id === final.id)!)!.outputs[0]).toMatchObject({ format: 'webm' });
    expect(() => studio.editWorkflowProject(project => ({ ...project, workflow: connectWorkflow(project.workflow!, { fromNodeId: second.id, fromPortId: 'sequence', toNodeId: first.id, toPortId: 'previous' }) }))).toThrow(/cycle/);
  });

  it('preserves an unresolved paid request and recovers the same ID without submitting again', async () => {
    const id = take(); vi.mocked(api.generate).mockRejectedValueOnce(new Error('Connection lost'));
    await expect(createWorkflowMedia(id, 'generate')).rejects.toThrow('Connection lost');
    const saved = graph().nodes.find(node => node.id === id)!.execution!;
    expect(saved.kind).toBe('generation');
    const beforeUndo = studio.get().project;
    studio.undo(); studio.redo();
    expect(studio.get().project).toBe(beforeUndo);
    vi.mocked(api.job).mockResolvedValueOnce({ id: saved.jobId, projectId: studio.get().project.id, status: 'completed', mode: 'live', guideAssetId: saved.guideAssetId!, prompt: 'A warm cinematic scene', duration: 4, resolution: '480p', referenceAssetIds: [], outputAssetId: 'provider-video', createdAt: new Date().toISOString() });
    await createWorkflowMedia(id, 'resume');
    expect(api.generate).toHaveBeenCalledOnce();
    expect(graph().nodes.find(node => node.id === id)!.execution).toBeUndefined();
    expect(graph().nodes.filter(node => node.type === 'generated')).toHaveLength(1);
  });

  it('supports image review and direct prompt-to-object through Stable Fast 3D', async () => {
    studio.editWorkflowProject(synchronizeWorkflow);
    const object = createWorkflowNode('object', { prompt: 'A ceramic mug', imageProvider: 'flux' });
    studio.editWorkflowProject(project => ({ ...project, workflow: addWorkflowNode(project.workflow!, object) }));
    await createWorkflowMedia(object.id, 'image');
    expect(api.createObjectJob).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'concept', imageProvider: 'flux' }));
    expect(api.createObjectJob).toHaveBeenCalledOnce();
    await createWorkflowMedia(object.id, 'object');
    expect(api.createObjectJob).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'mesh', sourceAssetId: 'object-concept' }));
    expect(graph().nodes.find(node => node.id === object.id)).toMatchObject({ status: 'completed', config: { modelAssetId: 'object-model' } });
    const direct = createWorkflowNode('object', { prompt: 'A wooden chair' });
    studio.editWorkflowProject(project => ({ ...project, workflow: addWorkflowNode(project.workflow!, direct) }));
    await createWorkflowMedia(direct.id, 'direct-object');
    expect(api.createObjectJob).toHaveBeenCalledTimes(4);
    expect(graph().nodes.find(node => node.id === direct.id)).toMatchObject({ status: 'completed', config: { sourceAssetId: 'object-concept', modelAssetId: 'object-model' } });
  });
});
