import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeObject, makeProject, parseProject, putKey, sample, type Project } from '../src/core/project';
import { addWorkflowNode, beginWorkflowNode, completeWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, currentWorkflowRevision, updateWorkflowNode, type WorkflowGraph } from '../src/core/workflow';
import { cameraPoseAt } from '../src/core/cameraPose';
import { makeCameraLock } from '../src/core/cameraLock';
import { createShotSequence, setShotCamera, shotPlayback, splitShot, trimShot } from '../src/core/shots';

let studio: typeof import('../src/core/store')['studio'];
let session: typeof import('../src/core/workflowSession');
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  studio = (await import('../src/core/store')).studio;
  session = await import('../src/core/workflowSession');
});
afterEach(() => { studio.persistNow(); vi.unstubAllGlobals(); });

async function renderPrefix(source: Project) {
  studio.openProject(source);
  const takeId = studio.saveCurrentCameraTake('Saved trajectory');
  studio.editWorkflowProject(project => session.addTakeBranch(project, takeId));
  const renderId = studio.get().project.workflow!.nodes.find(node => node.type === 'reference-render')!.id;
  const character = createWorkflowNode('character', { objectId: HUMANOID_ID, position: [2, 0, -3], rotation: [0, 45, 0] });
  studio.editWorkflowProject(project => {
    let graph = addWorkflowNode(project.workflow!, character);
    graph = connectWorkflow(graph, { fromNodeId: character.id, fromPortId: 'character', toNodeId: renderId, toPortId: 'characters' });
    return { ...project, workflow: updateWorkflowNode(graph, renderId, { duration: 5 }) };
  });
  let rendered: Project | undefined;
  await session.runWorkflowNode(renderId, { services: {
    render: async options => { rendered = options!.project!; return { blob: new Blob(['video']), project: rendered }; },
    upload: async (_blob, role) => ({ id: 'saved-reference', role, size: 5, createdAt: new Date().toISOString(), mimeType: 'video/mp4' }),
    save: async project => project,
    frame: async () => { throw new Error('Optional thumbnail extraction'); },
  } });
  return rendered!;
}
function animatedScene() {
  let project: Project = { ...makeProject(), camera: makeCamera(), duration: 10 };
  project = putKey(project, 'model', 'position', 0, [0, 0, 0], 'smooth');
  project = putKey(project, 'model', 'position', 10, [10, 0, 0]);
  project = putKey(project, 'model', 'rotation', 0, [0, 0, 0], 'linear');
  return putKey(project, 'model', 'rotation', 10, [0, 180, 0]);
}
function sceneRender(source: Project, duration = source.duration) {
  const render = createWorkflowNode('reference-render', { duration });
  const project = session.synchronizeWorkflow({ ...source, workflow: addWorkflowNode(source.workflow ?? createWorkflow(), render) });
  return { project, render, graph: project.workflow! };
}
function completeScene(project: Project, graph: WorkflowGraph) {
  const scene = graph.nodes.find(node => node.type === 'scene')!;
  if (scene.type !== 'scene') throw new Error('Missing Scene');
  return completeWorkflowNode(beginWorkflowNode(graph, scene.id), scene.id, [{ portId: 'scene', type: 'scene', sceneId: project.id, projectSnapshot: scene.config.projectSnapshot }]);
}
async function renderCurrent(source: Project, duration = source.duration) {
  const { project, render } = sceneRender(source, duration);
  studio.openProject(project);
  const renderSpy = vi.fn(async (options?: { project?: Project }) => ({ blob: new Blob(['video']), project: options!.project! }));
  await session.runWorkflowNode(render.id, { services: {
    render: renderSpy,
    upload: async (_blob, role) => ({ id: 'scene-reference', role, size: 5, createdAt: new Date().toISOString(), mimeType: 'video/mp4' }),
    save: async project => project,
    frame: async () => { throw new Error('Optional thumbnail extraction'); },
  } });
  return { rendered: renderSpy.mock.calls[0][0]!.project!, render, renderSpy };
}
describe('reference scene preservation', () => {
  it('renders the scene camera, humanoid and prop motion without separate takes or characters', async () => {
    let source = animatedScene();
    source = { ...source, objects: [...source.objects, { ...makeObject('box'), id: 'scene-prop' }] };
    source = putKey(source, 'model', 'position', 0, [0, 1, 4], 'smooth', undefined, CAMERA_ID);
    source = putKey(source, 'model', 'position', 10, [4, 2, 2], 'linear', undefined, CAMERA_ID);
    source = putKey(source, 'model', 'position', 10, [3, 0, 0], 'linear', undefined, 'scene-prop');
    source.velocities = [{ objectId: CAMERA_ID, duration: 10, keys: [{ id: 'camera-speed', time: 0, speed: .5 }, { id: 'camera-fast', time: 10, speed: 2 }] }];
    const { rendered } = await renderCurrent(source, 5);
    expect(rendered.objects).toEqual(source.objects);
    expect(rendered.camera).toEqual(source.camera);
    expect(rendered.duration).toBe(5);
    expect(rendered.cameraTakes).toBeUndefined();
    for (const time of [0, 1, 2.5, 5]) for (const id of [HUMANOID_ID, CAMERA_ID, 'scene-prop']) {
      expect(sample(rendered, 'model', 'position', time, id)).toEqual(sample(source, 'model', 'position', time, id));
    }
  });
  it('renders a static scene without requiring a recorded camera or animation', async () => {
    const source = makeProject(), { rendered } = await renderCurrent(source);
    expect(rendered.objects).toEqual(source.objects);
    expect(rendered.camera).toEqual(makeCamera());
    expect(rendered.clips?.length ?? 0).toBe(0);
  });
  it('resolves a bare Reference Render directly from the supplied scene and keeps its source immutable', () => {
    const source = animatedScene(), render = createWorkflowNode('reference-render', { duration: 5 });
    const graph = addWorkflowNode(createWorkflow(), render), original = structuredClone(source);
    const result = session.referenceProject(source, graph, render);
    expect(sample(result, 'model', 'position', 2.5, HUMANOID_ID)).toEqual(sample(source, 'model', 'position', 2.5, HUMANOID_ID));
    expect(source).toEqual(original);
    expect(result.workflow).toBeUndefined();
  });
  it('adds one live Scene dependency to legacy unconnected renders and invalidates cached results after camera edits', async () => {
    const { render, renderSpy } = await renderCurrent(animatedScene(), 5);
    let project = studio.get().project;
    expect(project.workflow!.connections.filter(edge => edge.toNodeId === render.id && edge.toPortId === 'scene')).toHaveLength(1);
    const revision = structuredClone(currentWorkflowRevision(project.workflow!.nodes.find(node => node.id === render.id)!)!);
    const synchronized = session.synchronizeWorkflow(project);
    expect(synchronized.workflow).toBe(project.workflow);
    project = session.synchronizeWorkflow({ ...project, camera: { ...project.camera!, position: [3, 2, 5] } });
    expect(project.workflow!.nodes.find(node => node.id === render.id)!.status).toBe('stale');
    expect(project.workflow!.nodes.find(node => node.id === render.id)!.revisions[0]).toEqual(revision);
    const cameraTracks = putKey(project, 'model', 'rotation', 2, [0, 30, 0], 'linear', undefined, CAMERA_ID);
    const changed = session.synchronizeWorkflow(cameraTracks);
    const scene = changed.workflow!.nodes.find(node => node.type === 'scene')!;
    expect(scene.config).toMatchObject({ projectSnapshot: { camera: project.camera, tracks: cameraTracks.tracks } });
    expect(renderSpy).toHaveBeenCalledOnce();
  });
  it('does not reconnect or refresh a scene while a recoverable paid run owns its inputs', () => {
    const source = animatedScene(), render = createWorkflowNode('reference-render', { duration: 5 });
    const motion = createWorkflowNode('text-to-motion', { prompt: 'Walk forward' });
    let graph = addWorkflowNode(addWorkflowNode(createWorkflow(), render), motion);
    graph = beginWorkflowNode(graph, motion.id, { kind: 'motion', jobId: 'pending-motion', configRevision: motion.configRevision, inputRevisionIds: [], startedAt: new Date().toISOString() });
    const result = session.synchronizeWorkflow({ ...source, workflow: graph });
    expect(result.workflow!.connections.some(edge => edge.toNodeId === render.id)).toBe(false);
    expect(result.workflow!.nodes.find(node => node.id === motion.id)!.execution?.jobId).toBe('pending-motion');
  });
  it('keeps an explicit connected Scene and rejects its missing cached snapshot instead of silently using the current editor', () => {
    const source = animatedScene(), scene = createWorkflowNode('scene'), render = createWorkflowNode('reference-render');
    let graph = addWorkflowNode(addWorkflowNode(createWorkflow(), scene), render);
    graph = connectWorkflow(graph, { fromNodeId: scene.id, fromPortId: 'scene', toNodeId: render.id, toPortId: 'scene' });
    graph = completeWorkflowNode(beginWorkflowNode(graph, scene.id), scene.id, [{ portId: 'scene', type: 'scene', sceneId: source.id }]);
    expect(() => session.referenceProject(source, graph, render)).toThrow('Run the Scene');
  });
  it('uses the connected Scene snapshot instead of the editor scene and refuses a connected missing camera take', () => {
    const source = animatedScene(), { project, render, graph } = sceneRender(source, 5);
    let ready = completeScene(project, graph);
    const editor = { ...source, objects: [] as Project['objects'], tracks: [] };
    const result = session.referenceProject(editor, ready, render);
    expect(result.objects).toEqual(source.objects);
    const camera = createWorkflowNode('camera-take', { takeId: 'removed-take' });
    ready = addWorkflowNode(ready, camera);
    ready = completeWorkflowNode(beginWorkflowNode(ready, camera.id), camera.id, [{ portId: 'trajectory', type: 'camera-trajectory', takeId: 'removed-take' }]);
    ready = connectWorkflow(ready, { fromNodeId: camera.id, fromPortId: 'trajectory', toNodeId: render.id, toPortId: 'camera' });
    expect(() => session.referenceProject(editor, ready, render)).toThrow('Choose a saved camera take');
  });
  it('keeps scene cuts, source windows and camera/performer timing when rendering a prefix', async () => {
    let source = animatedScene();
    source = putKey(source, 'model', 'position', 0, [0, 1, 4], 'smooth', undefined, CAMERA_ID);
    source = putKey(source, 'model', 'position', 10, [6, 2, 1], 'linear', undefined, CAMERA_ID);
    source = createShotSequence(source);
    source = splitShot(source, source.shots![0].id, 2);
    const { rendered } = await renderCurrent(source, 5);
    expect(rendered.duration).toBe(5);
    expect(rendered.shots!.map(shot => [shot.duration, shot.sourceStart, shot.sourceEnd])).toEqual([[2, 0, 2], [3, 2, 5]]);
    expect(rendered.shots![1].composition).toEqual(source.shots![1].composition);
    for (const time of [0, 1, 2, 2.5, 5]) {
      const actual = shotPlayback(rendered, time), expected = shotPlayback(source, time);
      expect(sample(actual.project, 'model', 'position', actual.time, HUMANOID_ID)).toEqual(sample(expected.project, 'model', 'position', expected.time, HUMANOID_ID));
      expect(cameraPoseAt(rendered, time)).toEqual(cameraPoseAt(source, time));
    }
    expect(parseProject(JSON.stringify(rendered)).duration).toBe(5);
  });
  it('holds the final source pose and constrained camera when padding an edit instead of stretching or restarting motion', async () => {
    let composition = animatedScene();
    composition = putKey(composition, 'model', 'position', 0, [1, 2, 6], 'linear', undefined, CAMERA_ID);
    composition = putKey(composition, 'model', 'position', 10, [5, 2, 4], 'linear', undefined, CAMERA_ID);
    composition.camera!.cameraLock = { ...makeCameraLock(HUMANOID_ID), mode: 'orbit' };
    composition.velocities = [{ objectId: HUMANOID_ID, duration: 10, keys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 10, speed: 2 }] }];
    let source = createShotSequence(composition);
    source = trimShot(source, source.shots![0].id, 2, 5);
    const { rendered } = await renderCurrent(source, 5);
    expect(rendered.shots!.map(shot => [shot.duration, shot.sourceStart, shot.sourceEnd])).toEqual([[3, 2, 5], [2, 0, 2]]);
    for (const time of [3, 3.5, 5]) {
      const actual = shotPlayback(rendered, time);
      expect(sample(actual.project, 'model', 'position', actual.time, HUMANOID_ID)).toEqual(sample(composition, 'model', 'position', 5, HUMANOID_ID));
      expect(cameraPoseAt(rendered, time)).toEqual(cameraPoseAt(composition, 5));
    }
    expect(rendered.duration).toBe(5);
    expect(parseProject(JSON.stringify(rendered)).shots).toHaveLength(2);
  });
  it('holds a selected named camera and lens with velocity-only actors in a late trimmed source window', async () => {
    const composition = { ...makeProject(), duration: 60, camera: makeCamera(),
      cameras: [{ ...makeCamera(), id: 'side-camera', name: 'Side', position: [7, 3, 5] as [number, number, number],
        lens: { focalLength: 50, focusDistance: 4, aperture: 4, exposure: .5 } }] };
    composition.objects[0].position = [3, 0, 2];
    const sourceWithVelocity: Project = { ...composition, velocities: [{ objectId: HUMANOID_ID, duration: 60, keys: [{ id: 'only-speed', time: 0, speed: .5 }] }] };
    let source = createShotSequence(sourceWithVelocity);
    source = setShotCamera(source, source.shots![0].id, 'side-camera');
    source = trimShot(source, source.shots![0].id, 57, 60);
    const { rendered } = await renderCurrent(source, 5), expected = shotPlayback(source, 3);
    expect(rendered.shots![0].cameraId).toBe('side-camera');
    expect(rendered.shots![1].composition.duration).toBe(2);
    for (const time of [3, 4, 5]) {
      const actual = shotPlayback(rendered, time);
      expect(sample(actual.project, 'model', 'position', actual.time, HUMANOID_ID)).toEqual([3, 0, 2]);
      expect(cameraPoseAt(rendered, time)).toEqual(cameraPoseAt(expected.project, expected.time));
      expect(cameraPoseAt(rendered, time)!.lens).toEqual(composition.cameras[0].lens);
    }
  });
  it('renders the current open precomp without switching back to the full sequence', async () => {
    let source = createShotSequence(animatedScene());
    source = splitShot(source, source.shots![0].id, 2);
    const { project, render } = sceneRender(source, 5);
    studio.openProject(project); studio.openShot(source.shots![1].id);
    let rendered: Project | undefined;
    await session.runWorkflowNode(render.id, { services: {
      render: async options => { rendered = options!.project!; return { blob: new Blob(['video']), project: rendered }; },
      upload: async (_blob, role) => ({ id: 'precomp-reference', role, size: 5, createdAt: new Date().toISOString(), mimeType: 'video/mp4' }),
      save: async project => project,
      frame: async () => { throw new Error('Optional thumbnail extraction'); },
    } });
    expect(rendered!.shots).toBeUndefined();
    expect(studio.get().editingShotId).toBe(source.shots![1].id);
    expect(sample(rendered!, 'model', 'position', 2.5, HUMANOID_ID)).toEqual(sample(source.shots![1].composition, 'model', 'position', 2.5, HUMANOID_ID));
  });
  it('repositions a whole animated path and preserves easing toward keys after the exported shot', async () => {
    const source = animatedScene(), rendered = await renderPrefix(source);
    expect(rendered.duration).toBe(5);
    for (const time of [0, 1, 2.5, 5]) {
      const position = sample(source, 'model', 'position', time, HUMANOID_ID);
      expect(sample(rendered, 'model', 'position', time, HUMANOID_ID)).toEqual([position[0] + 2, position[1], position[2] - 3]);
      expect(sample(rendered, 'model', 'rotation', time, HUMANOID_ID)).toEqual([0, sample(source, 'model', 'rotation', time, HUMANOID_ID)[1] + 45, 0]);
    }
    expect(source.objects[0].position).toEqual([0, 0, 0]);
    expect(source.objects[0].globalPosition).toBeUndefined();
  });
  it('keeps the original velocity curve while shortening the visible shot', async () => {
    const source = animatedScene();
    source.velocities = [{ objectId: HUMANOID_ID, duration: 10, keys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 10, speed: 2 }] }];
    const rendered = await renderPrefix(source);
    expect(rendered.velocities).toBeUndefined();
    expect(rendered.clips?.find(clip => clip.objectId === HUMANOID_ID)).toMatchObject({ duration: 5, sourceDuration: 10, sourceEnd: 5 });
    for (const time of [0, 1, 2.5, 5]) {
      expect(sample(rendered, 'model', 'position', time, HUMANOID_ID)[0]).toBeCloseTo(sample(source, 'model', 'position', time, HUMANOID_ID)[0] + 2);
      expect(sample(rendered, 'model', 'rotation', time, HUMANOID_ID)[1]).toBeCloseTo(sample(source, 'model', 'rotation', time, HUMANOID_ID)[1] + 45);
    }
  });
});
