import { beforeEach, expect, it } from 'vitest';
import { makeCamera, makeProject, parseProject, validateProject } from '../src/core/project';
import { studio } from '../src/core/store';
import { createWorkflowNode } from '../src/core/workflow';
import { addTakeBranch, runWorkflowNode } from '../src/core/workflowSession';
import { directorContextSchema } from '../src/core/director';
import { compositionRulerTicks } from '../src/core/composition';
import { insertClip } from '../src/core/clips';
import { preparedMotion } from '../src/core/preparedMotion';
import { surfaceProbeSnapshotSchema } from '../src/core/surfaceProbes';

beforeEach(() => {
  studio.openProject({ ...makeProject(), camera: makeCamera() });
  studio.patch({ exporting: false, phoneControl: false, preview: null });
});

it('keeps the minute-long ruler readable while retaining its endpoint', () => {
  expect(compositionRulerTicks(60)).toEqual([0, 10, 20, 30, 40, 50, 60]);
  expect(compositionRulerTicks(5)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(compositionRulerTicks(45).at(-1)).toBe(45);
});

it('places a short motion clip late in a one-minute composition without clamping it to ten seconds', () => {
  const project = { ...makeProject(), duration: 60 };
  const next = insertClip(project, preparedMotion('walk', 5), 'humanoid', 50);
  expect(next.clips?.[0]).toMatchObject({ start: 50, duration: 5 });
});

it('saves a full minute camera take and rejects compositions longer than a minute', () => {
  studio.duration(60);
  const id = studio.saveCurrentCameraTake();
  const take = studio.get().project.cameraTakes!.find(take => take.id === id)!;
  expect(take.duration).toBe(60); expect(take.samples).toHaveLength(1801);
  expect(take.samples.at(-1)?.time).toBe(60);
  expect(parseProject(JSON.stringify(studio.get().project)).cameraTakes?.[0]).toEqual(take);
  studio.duration(61); expect(studio.get().project.duration).toBe(60);
  expect(() => validateProject({ ...studio.get().project, duration: 61 })).toThrow();
  expect(() => createWorkflowNode('reference-render', { duration: 61 })).toThrow();
  expect(() => createWorkflowNode('ai-generation', { duration: 60 })).toThrow();
  expect(directorContextSchema.parse({ objectId: null, clipId: null, time: 60, placement: null }).time).toBe(60);
  expect(surfaceProbeSnapshotSchema.shape.time.safeParse(60).success).toBe(true);
  expect(surfaceProbeSnapshotSchema.shape.time.safeParse(61).success).toBe(false);
});

it('renders a one-minute reference branch without creating an unsupported AI generation', async () => {
  studio.duration(60);
  const takeId = studio.saveCurrentCameraTake();
  studio.editWorkflowProject(project => addTakeBranch(project, takeId));
  const graph = studio.get().project.workflow!, render = graph.nodes.find(node => node.type === 'reference-render')!;
  expect(render.config).toMatchObject({ duration: 60 });
  expect(graph.nodes.some(node => node.type === 'ai-generation')).toBe(false);
  let renderedDuration = 0;
  await runWorkflowNode(render.id, { services: {
    render: async options => { renderedDuration = options!.project!.duration; return { blob: new Blob(['reference']), project: options!.project! }; },
    upload: async (_blob, role, duration) => ({ id: 'one-minute-reference', role, duration, size: 9, mimeType: 'video/mp4', createdAt: new Date().toISOString(), width: 1280, height: 720 }),
    save: async project => project,
    frame: async () => { throw new Error('No thumbnail'); },
  } });
  expect(renderedDuration).toBe(60);
  const completed = studio.get().project.workflow!.nodes.find(node => node.id === render.id)!;
  expect(completed.status).toBe('completed');
  expect(completed.revisions[0].outputs).toContainEqual(expect.objectContaining({ type: 'reference-video', duration: 60 }));
  expect(parseProject(JSON.stringify(studio.get().project)).duration).toBe(60);
});
