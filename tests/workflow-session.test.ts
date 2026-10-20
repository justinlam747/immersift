import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeProject, parseProject, sample, type Project } from '../src/core/project';
import type { Job } from '../src/core/api';
import { addWorkflowNode, branchWorkflowNode, connectWorkflow, createWorkflowNode, currentWorkflowRevision, renameWorkflowNode, updateWorkflowNode, type WorkflowGraph } from '../src/core/workflow';
import type { WorkflowServices } from '../src/core/workflowSession';
import { insertClip } from '../src/core/clips';
import { preparedMotion } from '../src/core/preparedMotion';

let studio: typeof import('../src/core/store')['studio'];
let session: typeof import('../src/core/workflowSession');
let ApiErrorConstructor: typeof import('../src/core/api')['ApiError'];
let storage: Map<string, string>;

function fakeServices() {
  const jobs = new Map<string, Job>(), saved: Project[] = [];
  let uploadCount = 0;
  const render = vi.fn<WorkflowServices['render']>(async options => ({ blob: new Blob(['reference'], { type: 'video/mp4' }), project: options!.project! }));
  const upload = vi.fn<WorkflowServices['upload']>(async (_blob, role, duration) => ({ id: `reference_${++uploadCount}`, role, duration, mimeType: 'video/mp4', size: 9, createdAt: new Date().toISOString(), width: 1280, height: 720 }));
  const frame = vi.fn<WorkflowServices['frame']>(async id => ({ id: `thumbnail_${id}`, role: 'guide', mimeType: 'image/jpeg', size: 9, createdAt: new Date().toISOString() }));
  const generate = vi.fn<WorkflowServices['generate']>(async (project, prompt, id) => {
    const job: Job = { id, projectId: project.id, status: 'completed', mode: 'live', guideAssetId: project.generation!.guideAssetId,
      referenceAssetIds: project.generation!.referenceAssetIds ?? [], prompt, duration: project.duration, resolution: '480p', createdAt: new Date().toISOString(), outputAssetId: `video_${id}` };
    jobs.set(id, job); return job;
  });
  const job = vi.fn<WorkflowServices['job']>(async id => {
    const value = jobs.get(id); if (!value) throw new ApiErrorConstructor(404, 'JOB_NOT_FOUND', 'Missing'); return value;
  });
  const save = vi.fn<WorkflowServices['save']>(async project => { saved.push(structuredClone(project)); return project; });
  const motion = vi.fn<WorkflowServices['motion']>(async () => { throw new Error('A motion backend must be optional.'); });
  const motionJob = vi.fn<WorkflowServices['motionJob']>(async () => { throw new Error('A motion backend must be optional.'); });
  const wait = vi.fn<WorkflowServices['wait']>(async () => undefined);
  const assemble = vi.fn<WorkflowServices['assemble']>(async () => ({ id: 'joined-video', role: 'output', mimeType: 'video/mp4', size: 12, duration: 6.5, width: 1280, height: 720, createdAt: new Date().toISOString() }));
  return { services: { render, upload, frame, generate, job, save, motion, motionJob, wait, assemble }, jobs, saved };
}

function nodes(graph = studio.get().project.workflow!) {
  return { scene: graph.nodes.find(node => node.type === 'scene')!, camera: graph.nodes.find(node => node.type === 'camera-take')!,
    render: graph.nodes.find(node => node.type === 'reference-render')!, generation: graph.nodes.find(node => node.type === 'ai-generation')!,
    output: graph.nodes.find(node => node.type === 'output')! };
}
function branch() {
  const id = studio.saveCurrentCameraTake('Push in');
  studio.editWorkflowProject(project => session.addTakeBranch(project, id));
  const selected = nodes();
  studio.editWorkflowProject(project => ({ ...project, workflow: updateWorkflowNode(project.workflow!, selected.generation.id, { prompt: 'A cinematic forest' }) }));
  return { id, ...selected };
}
function editGraph(operation: (graph: WorkflowGraph) => WorkflowGraph) {
  studio.editWorkflowProject(project => ({ ...project, workflow: operation(project.workflow!) }));
}

beforeEach(async () => {
  vi.resetModules(); storage = new Map();
  vi.stubGlobal('localStorage', { getItem: (id: string) => storage.get(id) ?? null, setItem: (id: string, value: string) => storage.set(id, value), removeItem: (id: string) => storage.delete(id) });
  studio = (await import('../src/core/store')).studio;
  session = await import('../src/core/workflowSession');
  ApiErrorConstructor = (await import('../src/core/api')).ApiError;
  studio.openProject({ ...makeProject(), name: 'Spatial experiment', camera: makeCamera() });
});
afterEach(() => { studio.persistNow(); vi.unstubAllGlobals(); });

describe('saved reference-to-generation workflows', () => {
  it('renders from a Splat Reference scene output and invalidates it when the environment changes', async () => {
    const selected = branch(), fake = fakeServices();
    const splat = createWorkflowNode('splat-reference');
    const environment: NonNullable<Project['environment']> = { assetId: 'splat-one', name: 'Office', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'Office', prompt: 'Reference office', quality: 'standard', worldId: 'world-one', model: 'marble-1.1' } };
    studio.editWorkflowProject(project => {
      let graph = addWorkflowNode(project.workflow!, splat);
      graph = { ...graph, connections: graph.connections.filter(edge => edge.toNodeId !== selected.render.id || edge.toPortId !== 'scene') };
      graph = connectWorkflow(graph, { fromNodeId: splat.id, fromPortId: 'scene', toNodeId: selected.render.id, toPortId: 'scene' });
      return session.synchronizeWorkflow({ ...project, environment, workflow: graph });
    });
    await session.runWorkflowNode(selected.render.id, { services: fake.services });
    expect(fake.services.render.mock.calls[0][0]!.project!.environment).toEqual(environment);
    expect(currentWorkflowRevision(studio.get().project.workflow!.nodes.find(node => node.id === splat.id)!)!.outputs[0]).toMatchObject({ type: 'scene', projectSnapshot: { environment } });
    studio.editWorkflowProject(project => session.synchronizeWorkflow({ ...project, environment: { ...environment, assetId: 'splat-two' } }));
    expect(studio.get().project.workflow!.nodes.find(node => node.id === splat.id)!.status).toBe('stale');
    expect(nodes().render.status).toBe('stale');
    expect(parseProject(JSON.stringify(studio.get().project)).workflow!.nodes.find(node => node.id === splat.id)!.type).toBe('splat-reference');
  });
  it('passes full HD framing to rendering and upload and invalidates the cached 720p render', async () => {
    const { render } = branch(), fake = fakeServices();
    await session.runWorkflowNode(render.id, { services: fake.services });
    editGraph(graph => updateWorkflowNode(graph, render.id, { resolution: '1080p', aspectRatio: '9:16' }));
    expect(nodes().render.status).toBe('stale');
    fake.services.upload.mockImplementationOnce(async () => ({ id: 'full-hd', role: 'guide', mimeType: 'video/mp4', size: 9, createdAt: new Date().toISOString() }));
    await session.runWorkflowNode(render.id, { services: fake.services });
    expect(fake.services.render).toHaveBeenCalledTimes(2);
    expect(fake.services.render.mock.calls[1][0]).toMatchObject({ resolution: '1080p', aspectRatio: '9:16' });
    expect(fake.services.upload.mock.calls[1][3]).toMatchObject({ resolution: '1080p', aspectRatio: '9:16' });
    expect(currentWorkflowRevision(nodes().render)!.outputs.find(output => output.type === 'render-metadata')).toMatchObject({ metadata: { width: 1080, height: 1920 } });
  });
  it('imports individual blocks, renders only the chosen shot, then joins and reorders cached videos', async () => {
    let project = studio.get().project;
    for (const [name, duration, start] of [['Push in', 2.5, 1], ['Orbit cup', 4, 4]] as const) project = insertClip(project, {
      id: `asset-${Math.round(duration * 30)}`, name, kind: 'camera', source: 'edited', duration,
      tracks: [{ objectId: CAMERA_ID, target: 'model', channel: 'position', keys: [
        { id: `start-${Math.round(duration * 30)}`, time: 0, value: [0, 1, 3], ease: 'smooth' },
        { id: `end-${Math.round(duration * 30)}`, time: duration, value: [2, 1, 1], ease: 'linear' },
      ] }],
    }, CAMERA_ID, start);
    const source = structuredClone(project);
    studio.openProject(session.importCameraBlocks(project, project.clips!.map(clip => clip.id)));
    const renders = studio.get().project.workflow!.nodes.filter(node => node.type === 'reference-render');
    expect(renders.map(node => node.config.duration)).toEqual([2.5, 4]);
    expect(studio.get().project.cameraTakes!.map(take => take.name)).toEqual(['Push in', 'Orbit cup']);
    expect(studio.get().project.workflow!.nodes.filter(node => node.type === 'ai-generation')).toHaveLength(1);
    expect(studio.get().project.clips).toEqual(source.clips);
    const fake = fakeServices();
    await session.runWorkflowNode(renders[0].id, { services: fake.services });
    expect(fake.services.render).toHaveBeenCalledOnce();
    expect(fake.services.render.mock.calls[0][0]!.duration).toBe(2.5);
    expect(sample(fake.services.render.mock.calls[0][0]!.project!, 'model', 'position', 1, CAMERA_ID)).toEqual(sample(source, 'model', 'position', 2, CAMERA_ID));
    expect(studio.get().project.workflow!.nodes.find(node => node.id === renders[1].id)!.status).toBe('pending');
    const joined = createWorkflowNode('video-output');
    editGraph(graph => {
      let next = addWorkflowNode(graph, joined);
      for (const [index, render] of renders.entries()) next = connectWorkflow(next, { id: `join-${index}`, fromNodeId: render.id, fromPortId: 'video', toNodeId: joined.id, toPortId: 'clips' });
      return updateWorkflowNode(next, joined.id, { clipOrder: ['join-1', 'join-0'] });
    });
    await session.runWorkflowNode(joined.id, { services: fake.services });
    expect(fake.services.render).toHaveBeenCalledTimes(2);
    expect(fake.services.generate).not.toHaveBeenCalled();
    expect(fake.services.assemble).toHaveBeenLastCalledWith({ assetIds: ['reference_2', 'reference_1'], fps: 30, aspectRatio: '16:9' });
    const firstRevision = structuredClone(currentWorkflowRevision(studio.get().project.workflow!.nodes.find(node => node.id === joined.id)!)!);
    editGraph(graph => updateWorkflowNode(graph, joined.id, { clipOrder: ['join-0', 'join-1'] }));
    await session.runWorkflowNode(joined.id, { services: fake.services });
    expect(fake.services.assemble).toHaveBeenLastCalledWith({ assetIds: ['reference_1', 'reference_2'], fps: 30, aspectRatio: '16:9' });
    expect(fake.services.render).toHaveBeenCalledTimes(2);
    expect(studio.get().project.workflow!.nodes.find(node => node.id === joined.id)!.revisions[0]).toEqual(firstRevision);
    expect(parseProject(JSON.stringify(studio.get().project)).workflow!.nodes.find(node => node.id === joined.id)!.revisions).toHaveLength(2);
  });

  it('renders a one-frame block without padding the media to the scene minimum', async () => {
    const project = insertClip(studio.get().project, { id: 'one-frame', name: 'Cut', kind: 'camera', source: 'edited', duration: 1 / 30, tracks: [] }, CAMERA_ID, 0);
    studio.openProject(session.importCameraBlocks(project, [project.clips![0].id]));
    const render = studio.get().project.workflow!.nodes.find(node => node.type === 'reference-render')!;
    const fake = fakeServices();
    await session.runWorkflowNode(render.id, { services: fake.services });
    expect(fake.services.render.mock.calls[0][0]).toMatchObject({ duration: 1 / 30, project: { duration: 2 } });
    expect(fake.services.upload.mock.calls[0][2]).toBe(1 / 30);
    expect(() => session.importCameraBlocks(studio.get().project, ['missing-block'])).toThrow();
    expect(studio.get().project.cameraTakes).toHaveLength(1);
  });
  it('passes reusable reference images and descriptions through chains and preserves frozen generation inputs', async () => {
    const first = branch(), fake = fakeServices();
    const reference = createWorkflowNode('reference', { assetIds: ['appearance-a'], description: 'Preserve the red coat.' }, { label: 'Wardrobe' });
    const direction = createWorkflowNode('reference', { description: 'Use warm window light.' }, { label: 'Lighting' });
    editGraph(graph => {
      let next = addWorkflowNode(addWorkflowNode(graph, reference), direction);
      next = connectWorkflow(next, { fromNodeId: reference.id, fromPortId: 'references', toNodeId: direction.id, toPortId: 'references' });
      next = connectWorkflow(next, { fromNodeId: direction.id, fromPortId: 'references', toNodeId: first.generation.id, toPortId: 'appearance' });
      return connectWorkflow(next, { fromNodeId: reference.id, fromPortId: 'references', toNodeId: first.generation.id, toPortId: 'appearance' });
    });
    await session.runWorkflowNode(first.generation.id, { services: fake.services });
    expect(fake.services.generate).toHaveBeenCalledOnce();
    const [source, prompt] = fake.services.generate.mock.calls[0];
    expect(source.generation!.referenceAssetIds).toEqual(['appearance-a']);
    expect(prompt.match(/Preserve the red coat\./g)).toHaveLength(1); expect(prompt).toContain('Use warm window light.');
    const revision = structuredClone(nodes().generation.revisions[0]);
    expect(revision.inputOutputs!.appearance[0]).toMatchObject({ type: 'reference-context', references: [{ description: 'Preserve the red coat.' }, { description: 'Use warm window light.' }] });
    editGraph(graph => updateWorkflowNode(graph, reference.id, { description: 'Preserve the blue coat.' }));
    expect(nodes().generation.status).toBe('stale');
    await session.runWorkflowNode(first.generation.id, { services: fake.services });
    expect(fake.services.render).toHaveBeenCalledOnce();
    expect(fake.services.generate.mock.calls[1][1]).toContain('Preserve the blue coat.');
    expect(nodes().generation.revisions[0]).toEqual(revision);
    editGraph(graph => renameWorkflowNode(graph, reference.id, 'Coat identity'));
    expect(nodes().generation.status).toBe('stale');
    await session.runWorkflowNode(first.generation.id, { services: fake.services });
    expect(fake.services.generate.mock.calls[2][1]).toContain('Reference direction (Coat identity)');
    expect(parseProject(JSON.stringify(studio.get().project)).workflow).toEqual(JSON.parse(JSON.stringify(studio.get().project.workflow)));
  });
  it('rejects combined reference limits before submitting video generation', async () => {
    const first = branch(), fake = fakeServices();
    const reference = createWorkflowNode('reference', { assetIds: Array.from({ length: 9 }, (_, i) => `appearance-${i}`), description: 'Keep this look.' });
    editGraph(graph => connectWorkflow(addWorkflowNode(updateWorkflowNode(graph, first.generation.id, { appearanceAssetIds: ['additional'] }), reference), { fromNodeId: reference.id, fromPortId: 'references', toNodeId: first.generation.id, toPortId: 'appearance' }));
    await expect(session.runWorkflowNode(first.generation.id, { services: fake.services })).rejects.toThrow('up to nine');
    expect(fake.services.generate).not.toHaveBeenCalled();
  });
  it('renders once for two styles, reruns only an edited generation and preserves each completed revision', async () => {
    const first = branch(), fake = fakeServices();
    let secondId = '';
    editGraph(graph => {
      let next = branchWorkflowNode(graph, first.generation.id, { label: 'Animated style' });
      secondId = next.nodes.at(-1)!.id;
      next = updateWorkflowNode(next, secondId, { prompt: 'An animated forest' });
      return connectWorkflow(next, { fromNodeId: secondId, fromPortId: 'video', toNodeId: first.output.id, toPortId: 'generated' });
    });
    await session.runWorkflowNode(first.output.id, { services: fake.services });
    expect(fake.services.render).toHaveBeenCalledOnce();
    expect(fake.services.generate).toHaveBeenCalledTimes(2);
    expect(fake.services.render.mock.calls[0][0]!.project!.objects).toEqual(studio.get().project.objects);
    expect(fake.services.motion).not.toHaveBeenCalled();
    expect(fake.services.motionJob).not.toHaveBeenCalled();
    const reference = nodes().render.revisions[0], initialStyle = nodes().generation.revisions[0];
    expect(studio.get().project.cameraTakes![0].referenceAssetIds).toEqual(['reference_1']);
    expect(studio.get().project.cameraTakes![0].thumbnailAssetId).toBe('thumbnail_reference_1');
    const compared = currentWorkflowRevision(nodes().output)!.outputs[0];
    expect(compared).toMatchObject({ type: 'comparison', referenceAssetId: 'reference_1' });
    if (compared.type === 'comparison') expect(compared.outputAssetIds).toHaveLength(2);
    editGraph(graph => updateWorkflowNode(graph, first.generation.id, { prompt: 'A new camera-lighting style' }));
    await session.runWorkflowNode(first.output.id, { services: fake.services });
    expect(fake.services.render).toHaveBeenCalledOnce();
    expect(fake.services.generate).toHaveBeenCalledTimes(3);
    expect(nodes().render.revisions).toEqual([reference]);
    expect(nodes().generation.revisions).toHaveLength(2);
    expect(nodes().generation.revisions[0]).toEqual(initialStyle);
    expect(studio.get().project.workflow!.nodes.find(node => node.id === secondId)!.revisions).toHaveLength(1);
    expect(fake.services.generate.mock.calls.map(call => call[0].generation!.guideAssetId)).toEqual(['reference_1', 'reference_1', 'reference_1']);
    expect(parseProject(JSON.stringify(studio.get().project)).workflow).toEqual(JSON.parse(JSON.stringify(studio.get().project.workflow)));
  });

  it('preserves references and successful siblings when a regenerated branch fails', async () => {
    const first = branch(), fake = fakeServices();
    let siblingId = '';
    editGraph(graph => { const next = branchWorkflowNode(graph, first.generation.id); siblingId = next.nodes.at(-1)!.id; return next; });
    await session.runWorkflowNode(first.generation.id, { services: fake.services });
    await session.runWorkflowNode(siblingId, { services: fake.services });
    const saved = structuredClone(studio.get().project.workflow!);
    editGraph(graph => updateWorkflowNode(graph, first.generation.id, { prompt: 'Retry this variation' }));
    fake.services.generate.mockRejectedValueOnce(new Error('Provider budget unavailable'));
    await expect(session.runWorkflowNode(first.generation.id, { services: fake.services })).rejects.toThrow('Provider budget unavailable');
    expect(nodes().generation.status).toBe('failed');
    expect(nodes().generation.error?.message).toBe('Provider budget unavailable');
    expect(nodes().render.revisions).toEqual(saved.nodes.find(node => node.id === first.render.id)!.revisions);
    expect(nodes().generation.revisions).toEqual(saved.nodes.find(node => node.id === first.generation.id)!.revisions);
    expect(studio.get().project.workflow!.nodes.find(node => node.id === siblingId)).toEqual(saved.nodes.find(node => node.id === siblingId));
    expect(fake.services.render).toHaveBeenCalledOnce();
  });

  it('can explicitly rerender a cached reference and marks dependent generations stale without losing results', async () => {
    const first = branch(), fake = fakeServices();
    await session.runWorkflowNode(first.output.id, { services: fake.services });
    const previous = structuredClone(nodes().generation.revisions);
    await session.runWorkflowNode(first.render.id, { force: true, services: fake.services });
    expect(fake.services.render).toHaveBeenCalledTimes(2);
    expect(nodes().render.revisions).toHaveLength(2);
    expect(nodes().generation.status).toBe('stale');
    expect(nodes().generation.revisions).toEqual(previous);
    expect(fake.services.generate).toHaveBeenCalledOnce();
  });

  it('reopens a submitted paid job using its saved ID without rerendering or resubmitting', async () => {
    const first = branch(), fake = fakeServices();
    fake.services.generate.mockImplementationOnce(async (project, prompt, id) => {
      const job: Job = { id, projectId: project.id, prompt, duration: project.duration, status: 'queued', guideAssetId: project.generation!.guideAssetId,
        mode: 'live', referenceAssetIds: [], resolution: '480p', createdAt: new Date().toISOString() };
      fake.jobs.set(id, job); return job;
    });
    fake.services.wait.mockRejectedValueOnce(new Error('Connection interrupted after submission'));
    await expect(session.runWorkflowNode(first.generation.id, { services: fake.services })).rejects.toThrow('Connection interrupted');
    const pendingId = fake.services.generate.mock.calls[0][2];
    const persisted = fake.saved.at(-1)!;
    const pending = persisted.workflow!.nodes.find(node => node.id === first.generation.id)!;
    expect(pending.execution?.jobId ?? pending.jobId).toBe(pendingId);
    expect(fake.saved.some(project => project.workflow?.nodes.some(node => node.id === first.generation.id && (node.execution?.jobId ?? node.jobId) === pendingId))).toBe(true);
    studio.openProject(parseProject(JSON.stringify(persisted)));
    fake.jobs.set(pendingId, { ...fake.jobs.get(pendingId)!, status: 'completed', outputAssetId: 'resumed_video' });
    await session.runWorkflowNode(first.generation.id, { services: fake.services });
    expect(fake.services.generate).toHaveBeenCalledOnce();
    expect(fake.services.render).toHaveBeenCalledOnce();
    expect(nodes().generation.status).toBe('completed');
    expect(currentWorkflowRevision(nodes().generation)!.outputs[0]).toMatchObject({ assetId: 'resumed_video' });
  });

  it('renders optional local motion on an explicitly connected character and preserves placement, framing and duration', async () => {
    const first = branch(), fake = fakeServices();
    const character = createWorkflowNode('character', { objectId: HUMANOID_ID, position: [2, 0, -3], rotation: [0, 45, 0] });
    const motion = createWorkflowNode('text-to-motion', { model: 'prepared-clips', fallbackClipId: 'walk', prompt: 'Walk forward', duration: 5 });
    editGraph(graph => {
      let next = addWorkflowNode(addWorkflowNode(graph, character), motion);
      next = connectWorkflow(next, { fromNodeId: motion.id, fromPortId: 'motion', toNodeId: character.id, toPortId: 'motion' });
      next = connectWorkflow(next, { fromNodeId: character.id, fromPortId: 'character', toNodeId: first.render.id, toPortId: 'characters' });
      return updateWorkflowNode(next, first.render.id, { aspectRatio: '9:16', fps: 24 });
    });
    await session.runWorkflowNode(first.render.id, { services: fake.services });
    const rendered = fake.services.render.mock.calls[0][0]!;
    expect(rendered).toMatchObject({ aspectRatio: '9:16', fps: 24 });
    expect(rendered.project!.duration).toBe(5);
    expect(sample(rendered.project!, 'model', 'position', 0, HUMANOID_ID)).toEqual([2, 0, -3]);
    expect(sample(rendered.project!, 'model', 'rotation', 0, HUMANOID_ID)).toEqual([0, 45, 0]);
    expect(rendered.project!.clips!.find(clip => clip.objectId === HUMANOID_ID)?.source).toBe('prepared');
    expect(sample(rendered.project!, 'model', 'position', 2, CAMERA_ID)).toEqual(studio.get().project.cameraTakes![0].startingTransform.position);
    expect(fake.services.motion).not.toHaveBeenCalled();
    expect(fake.services.generate).not.toHaveBeenCalled();
    const restored = parseProject(JSON.stringify(studio.get().project));
    expect(restored.workflow!.nodes.find(node => node.id === motion.id)!.revisions[0].outputs[0].type).toBe('motion');
  });

  it('previews a ten-second motion across its full duration without the five-second scene or old clip clamping playback', async () => {
    const original = insertClip(studio.get().project, preparedMotion('idle', 5), HUMANOID_ID, 0);
    studio.openProject(original);
    const motion = createWorkflowNode('text-to-motion', { model: 'prepared-clips', fallbackClipId: 'walk', duration: 10 });
    studio.editWorkflowProject(project => {
      const next = session.synchronizeWorkflow(project);
      return { ...next, workflow: addWorkflowNode(next.workflow!, motion) };
    });
    await session.runWorkflowNode(motion.id, { services: fakeServices().services });
    const preview = session.previewWorkflowMotion(studio.get().project, motion.id);
    studio.patch({ preview, objectId: HUMANOID_ID, editingClip: original.clips![0].id, playing: false, time: 0 });
    studio.seek(8);
    expect(studio.get().time).toBe(8);
    studio.togglePlay(); studio.tick(.1);
    expect(studio.get().time).toBeCloseTo(8.1);
    studio.patch({ time: 9.95, playing: true, loop: true }); studio.tick(.1);
    expect(studio.get().time).toBeCloseTo(.05);
    studio.patch({ time: 9.95, playing: true, loop: false }); studio.tick(.1);
    expect(studio.get().time).toBe(10);
    expect(studio.get().playing).toBe(false);
    expect(studio.get().project.duration).toBe(5);
    expect(studio.get().project.clips![0]).toEqual(original.clips![0]);
  });
});
