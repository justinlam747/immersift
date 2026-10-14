import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HUMANOID_ID, makeCamera, makeProject, putKey, sample, type Project } from '../src/core/project';
import { addWorkflowNode, connectWorkflow, createWorkflowNode, updateWorkflowNode } from '../src/core/workflow';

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
describe('reference scene preservation', () => {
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
