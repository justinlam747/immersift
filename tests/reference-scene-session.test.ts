import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/core/api';
import { makeCamera, makeObject, makeProject, parseProject, putKey, type Project } from '../src/core/project';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';
import { sceneKnowledgeSession } from '../src/core/sceneKnowledgeSession';
import type { ReferenceScenePlan } from '../src/core/referenceScene';
import { studio } from '../src/core/store';
import { addWorkflowNode, createWorkflow, createWorkflowNode, deleteWorkflowNode, updateWorkflowNode } from '../src/core/workflow';

const plan = (): ReferenceScenePlan => ({ objects: [
  { name: 'Office building', template: 'building', dimensions: [3, 6, 2], position: [-2, 0, -3], rotation: [0, 10, 0], windowRows: 3, windowColumns: 3 },
  { name: 'Street tree', template: 'tree', dimensions: [2, 3, 2], position: [2, 0, -1], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 },
] });
function sourceProject(): Project {
  return { ...makeProject(), sceneKnowledge: { ...makeSceneKnowledge(), sources: [
    { id: 'city-photo', assetId: 'city-image', kind: 'image', label: 'City photo', role: 'composition', enabled: true },
  ] } };
}
function workflowProject(): Project {
  const reference = createWorkflowNode('reference', { assetIds: ['workflow-city-image'], description: 'City scene' }, { id: 'city-reference' });
  return { ...makeProject(), workflow: addWorkflowNode(createWorkflow(), reference) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function pendingPlan() {
  const response = deferred<ReferenceScenePlan>(), started = deferred<void>();
  vi.spyOn(api, 'createReferenceScene').mockImplementation(() => { started.resolve(); return response.promise; });
  return { ...response, started: started.promise };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() });
  studio.end(); studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false });
  studio.openProject(sourceProject());
  vi.spyOn(api, 'saveProject').mockImplementation(async project => project);
});
afterEach(() => {
  sceneKnowledgeSession.activate(false);
  studio.end(); studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false });
  studio.persistNow();
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('photo reference scene session', () => {
  it('keeps polling until the last reference workspace releases its subscription', async () => {
    const project = studio.get().project, knowledge = makeSceneKnowledge();
    const request = { name: 'Office', prompt: 'An office', quality: 'standard' as const };
    const job = { ...request, id: 'shared-job', projectId: project.id, createdAt: '', status: 'running' as const };
    studio.setSceneKnowledge({ ...knowledge, run: { id: job.id, request, signature: '', job } });
    const poll = vi.spyOn(api, 'environmentJob').mockResolvedValue(job);
    const releaseFirst = sceneKnowledgeSession.retain(), releaseSecond = sceneKnowledgeSession.retain();
    try {
      releaseFirst();
      await vi.advanceTimersByTimeAsync(1800);
      expect(poll).toHaveBeenCalledTimes(1);
      releaseSecond();
      await vi.advanceTimersByTimeAsync(3600);
      expect(poll).toHaveBeenCalledTimes(1);
    } finally { releaseFirst(); releaseSecond(); }
  });
  it('builds new surroundings around the current visible humanoid without moving it or changing its animation', async () => {
    const source = sourceProject(), hero = source.objects[0];
    hero.position = [4, 2, -3]; hero.globalPosition = [2, 0, 1]; hero.rotation = [0, 90, 0];
    const initial = putKey(source, 'model', 'position', 1, [8, 4, -7]);
    studio.openProject(initial); studio.seek(1);
    vi.spyOn(api, 'createReferenceScene').mockResolvedValue({ ...plan(), layout: 'surround' });
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(true);
    const changed = studio.get().project;
    expect(changed.objects[0]).toEqual(initial.objects[0]); expect(changed.tracks).toEqual(initial.tracks);
    const ground = changed.objects.at(-1)!;
    expect(ground.position).toEqual([10, 1.95, -6]);
    expect(ground.dimensions[0] * ground.scale[0]).toBeGreaterThan(20);
    expect(changed.objects.slice(1).some(object => object.name.startsWith('Inferred'))).toBe(true);
    expect(changed.camera!.position[0]).toBeGreaterThan(10); expect(changed.camera!.position[2]).toBeCloseTo(-6);
    expect(studio.get().undoCount).toBe(1); studio.undo(); expect(studio.get().project).toEqual(initial);
  });
  it('surrounds the selected visible actor and preserves an existing camera', () => {
    const initial = sourceProject(), second = { ...makeObject('humanoid'), id: 'second-actor', position: [12, 0, 8] as [number, number, number] };
    initial.objects.push(second); initial.camera = makeCamera();
    studio.openProject(initial); studio.selectObject(second.id);
    const objects = studio.addReferenceScene({ ...plan(), layout: 'surround' }, 'city-image');
    expect(objects.at(-1)!.position).toEqual([12, -.05, 8]);
    expect(studio.get().project.camera).toEqual(initial.camera);
    expect(studio.get().project.objects.slice(0, 2)).toEqual(initial.objects);
  });
  it('saves editable gray shapes with source provenance and preserves existing camera and animation in one undo', async () => {
    studio.openProject(putKey({ ...sourceProject(), camera: makeCamera() }, 'model', 'position', 1, [1, 0, 0]));
    const initial = studio.get().project;
    const create = vi.spyOn(api, 'createReferenceScene').mockResolvedValue(plan());
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(true);
    const changed = studio.get().project;
    expect(create).toHaveBeenCalledExactlyOnceWith('city-image', '');
    expect(changed.objects.slice(0, initial.objects.length)).toEqual(initial.objects);
    expect(changed.objects.slice(initial.objects.length)).toMatchObject([
      { name: 'Office building', referenceAssetIds: ['city-image'], geometry: { lowPoly: true } },
      { name: 'Street tree', referenceAssetIds: ['city-image'], geometry: { lowPoly: true } },
    ]);
    expect(changed.objects.slice(initial.objects.length).flatMap(object => object.geometry!.parts).every(part => part.color === '#b3b3b3')).toBe(true);
    expect(changed.camera).toEqual(initial.camera);
    expect(changed.tracks).toEqual(initial.tracks);
    expect(changed.sceneKnowledge).toEqual(initial.sceneKnowledge);
    expect(parseProject(JSON.stringify(changed))).toEqual(changed);
    expect(api.saveProject).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.saveProject).mock.calls.map(([project]) => project)).toEqual([initial, changed]);
    expect(JSON.parse(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1])).toEqual(changed);
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo(); expect(studio.get().project).toEqual(changed);
  });

  it('adds a framing camera when the scene has none and undoes it with the shapes', async () => {
    const initial = studio.get().project;
    vi.spyOn(api, 'createReferenceScene').mockResolvedValue(plan());
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(true);
    expect(studio.get().project.camera).toMatchObject({ position: expect.any(Array), rotation: expect.any(Array) });
    expect(studio.get().camera).toBe('shot');
    studio.undo(); expect(studio.get().project).toEqual(initial);
  });

  it('discards a late response after switching projects, even if the original project is reopened', async () => {
    const initial = studio.get().project, request = pendingPlan();
    const result = sceneKnowledgeSession.createReferenceScene('city-photo');
    await request.started;
    studio.openProject(sourceProject()); studio.openProject(initial);
    request.resolve(plan());
    expect(await result).toBe(false);
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().undoCount).toBe(0);
    expect(api.saveProject).toHaveBeenCalledTimes(1);
  });

  it.each(['disabled', 'removed', 'replaced'] as const)('discards a late response when its source is %s', async change => {
    const initial = studio.get().project, request = pendingPlan();
    const result = sceneKnowledgeSession.createReferenceScene('city-photo');
    await request.started;
    if (change === 'removed') sceneKnowledgeSession.removeSource('city-photo');
    else sceneKnowledgeSession.updateSource('city-photo', change === 'disabled' ? { enabled: false } : { assetId: 'replacement-image' });
    const edited = studio.get().project;
    request.resolve(plan());
    expect(await result).toBe(false);
    expect(studio.get().project).toEqual(edited);
    expect(studio.get().project.objects).toEqual(initial.objects);
    expect(studio.get().undoCount).toBe(0);
    expect(api.saveProject).toHaveBeenCalledTimes(1);
  });

  it.each(['missing', 'disabled', 'video'] as const)('requires an enabled image before calling the generation API (%s)', async invalid => {
    if (invalid === 'disabled') sceneKnowledgeSession.updateSource('city-photo', { enabled: false });
    if (invalid === 'video') sceneKnowledgeSession.updateSource('city-photo', { kind: 'video', frames: [{ assetId: 'city-frame', time: 0, enabled: true }] });
    const initial = studio.get().project, create = vi.spyOn(api, 'createReferenceScene');
    expect(await sceneKnowledgeSession.createReferenceScene(invalid === 'missing' ? 'absent' : 'city-photo')).toBe(false);
    expect(create).not.toHaveBeenCalled(); expect(api.saveProject).not.toHaveBeenCalled();
    expect(studio.get().project).toEqual(initial);
  });

  it('rejects a malformed returned plan without partial scene changes or undo history', async () => {
    const initial = studio.get().project;
    const invalid = plan(); invalid.objects[1].dimensions[0] = -1;
    vi.spyOn(api, 'createReferenceScene').mockResolvedValue(invalid);
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(false);
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().undoCount).toBe(0);
    expect(api.saveProject).toHaveBeenCalledTimes(1);
  });

  it('keeps the original scene intact when generation fails', async () => {
    const initial = studio.get().project;
    vi.spyOn(api, 'createReferenceScene').mockRejectedValue(new Error('Provider unavailable'));
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(false);
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().undoCount).toBe(0);
    expect(api.saveProject).toHaveBeenCalledTimes(1);
  });

  it('checks capture guards again when a response arrives after generation started', async () => {
    const initial = studio.get().project, request = pendingPlan();
    const result = sceneKnowledgeSession.createReferenceScene('city-photo');
    await request.started; studio.patch({ exporting: true }); request.resolve(plan());
    expect(await result).toBe(false);
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().undoCount).toBe(0);
    expect(api.saveProject).toHaveBeenCalledTimes(1);
  });
});

describe('workflow reference images', () => {
  it('creates and persists the scene directly from an uploaded workflow photo without a scene knowledge graph', async () => {
    studio.openProject(workflowProject());
    const initial = studio.get().project;
    const create = vi.spyOn(api, 'createReferenceScene').mockResolvedValue(plan());
    expect(initial.sceneKnowledge).toBeUndefined();
    expect(await sceneKnowledgeSession.createReferenceScene('workflow-city-image', 'city-reference')).toBe(true);
    const changed = studio.get().project;
    expect(create).toHaveBeenCalledExactlyOnceWith('workflow-city-image', 'City scene');
    expect(changed.objects.slice(initial.objects.length)).toMatchObject([
      { name: 'Office building', referenceAssetIds: ['workflow-city-image'] },
      { name: 'Street tree', referenceAssetIds: ['workflow-city-image'] },
    ]);
    expect(changed.sceneKnowledge).toBeUndefined();
    expect(changed.workflow).toEqual(initial.workflow);
    expect(api.saveProject).toHaveBeenCalledTimes(2);
    expect(api.saveProject).toHaveBeenLastCalledWith(changed);
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(initial);
  });

  it.each(['image', 'node'] as const)('discards a late workflow response after the reference %s is removed', async removed => {
    studio.openProject(workflowProject());
    const initial = studio.get().project, request = pendingPlan();
    const result = sceneKnowledgeSession.createReferenceScene('workflow-city-image', 'city-reference');
    await request.started;
    studio.editWorkflowProject(project => ({ ...project, workflow: removed === 'image'
      ? updateWorkflowNode(project.workflow!, 'city-reference', { assetIds: [] })
      : deleteWorkflowNode(project.workflow!, 'city-reference') }), { history: false });
    const edited = studio.get().project;
    request.resolve(plan());
    expect(await result).toBe(false);
    expect(studio.get().project).toEqual(edited);
    expect(studio.get().project.objects).toEqual(initial.objects);
    expect(studio.get().project.sceneKnowledge).toBeUndefined();
    expect(studio.get().undoCount).toBe(0);
    expect(api.saveProject).toHaveBeenCalledTimes(1);
  });

  it('discards a late plan when its 3D scene description changes', async () => {
    studio.openProject(workflowProject());
    const request = pendingPlan(), result = sceneKnowledgeSession.createReferenceScene('workflow-city-image', 'city-reference');
    await request.started;
    studio.editWorkflowProject(project => ({ ...project, workflow: updateWorkflowNode(project.workflow!, 'city-reference', { description: 'A cafe instead' }) }));
    const edited = studio.get().project;
    request.resolve(plan());
    expect(await result).toBe(false);
    expect(studio.get().project).toEqual(edited);
    expect(sceneKnowledgeSession.get().error).toContain('description changed');
  });

  it.each(['image', 'node'] as const)('rejects a workflow %s that is not attached before calling the API', async absent => {
    studio.openProject(workflowProject());
    const initial = studio.get().project, create = vi.spyOn(api, 'createReferenceScene');
    expect(await sceneKnowledgeSession.createReferenceScene(absent === 'image' ? 'other-image' : 'workflow-city-image', absent === 'node' ? 'other-node' : 'city-reference')).toBe(false);
    expect(create).not.toHaveBeenCalled(); expect(api.saveProject).not.toHaveBeenCalled();
    expect(studio.get().project).toEqual(initial);
  });
});

describe('reference scene save recovery', () => {
  it('retries saving an applied scene without requesting another plan or adding duplicate shapes', async () => {
    const initial = studio.get().project;
    const create = vi.spyOn(api, 'createReferenceScene').mockResolvedValue(plan());
    vi.mocked(api.saveProject).mockResolvedValueOnce(initial).mockRejectedValueOnce(new Error('Save unavailable'));
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(false);
    const applied = studio.get().project;
    expect(applied.objects.length).toBe(initial.objects.length + 2);
    expect(sceneKnowledgeSession.get().error).toContain('retry saving without regenerating');
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(true);
    expect(studio.get().project).toEqual(applied);
    expect(create).toHaveBeenCalledTimes(1);
    expect(api.saveProject).toHaveBeenCalledTimes(3);
    expect(studio.get().undoCount).toBe(1);
  });

  it('keeps a newer project save retry when an older project save finishes', async () => {
    const first = studio.get().project, second = sourceProject();
    const firstSave = deferred<Project>(), firstStarted = deferred<void>();
    const secondSave = deferred<void>(), secondStarted = deferred<void>();
    let rejectSecond = true;
    const create = vi.spyOn(api, 'createReferenceScene').mockResolvedValue(plan());
    vi.mocked(api.saveProject).mockImplementation(async project => {
      if (project.id === first.id && project.objects.length > first.objects.length) { firstStarted.resolve(); return firstSave.promise; }
      if (project.id === second.id && project.objects.length > second.objects.length && rejectSecond) { secondStarted.resolve(); await secondSave.promise; throw new Error('Second save failed'); }
      return project;
    });
    const creatingFirst = sceneKnowledgeSession.createReferenceScene('city-photo');
    await firstStarted.promise;
    const appliedFirst = studio.get().project;
    studio.openProject(second);
    const creatingSecond = sceneKnowledgeSession.createReferenceScene('city-photo');
    await secondStarted.promise;
    const appliedSecond = studio.get().project;
    firstSave.resolve(appliedFirst);
    expect(await creatingFirst).toBe(false);
    secondSave.resolve();
    expect(await creatingSecond).toBe(false);
    rejectSecond = false;
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(true);
    expect(studio.get().project).toEqual(appliedSecond);
    expect(create).toHaveBeenCalledTimes(2);
  });
});

describe('atomic reference scene edits', () => {
  it('reports unsupported giant sets without changing the project or undo history', () => {
    const source = sourceProject(); source.objects[0].dimensions[1] = 4; source.objects[0].scale[1] = 10;
    studio.openProject(source); const initial = studio.get().project;
    expect(() => studio.addReferenceScene({ ...plan(), layout: 'surround' }, 'city-image')).toThrow('too large for the editor');
    expect(studio.get().project).toEqual(initial); expect(studio.get().undoCount).toBe(0);
  });
  it('counts inferred continuation and floor in the scene limit before applying the set', () => {
    const surround: ReferenceScenePlan = { layout: 'surround', objects: [plan().objects[0]] };
    studio.openProject({ ...sourceProject(), objects: Array.from({ length: 27 }, (_, index) => makeObject('box', index)) });
    studio.addReferenceScene(surround, 'city-image'); expect(studio.get().project.objects).toHaveLength(32);
    const initial = studio.get().project;
    expect(() => studio.addReferenceScene(surround, 'city-image')).toThrow(/32/);
    expect(studio.get().project).toEqual(initial); expect(studio.get().undoCount).toBe(1);
  });
  it('accepts exactly 32 total objects and rejects overflow before changing any object or camera', () => {
    studio.openProject({ ...sourceProject(), objects: Array.from({ length: 30 }, (_, index) => makeObject('box', index)) });
    studio.addReferenceScene(plan(), 'city-image');
    expect(studio.get().project.objects).toHaveLength(32);
    expect(studio.get().undoCount).toBe(1);
    const initial = studio.get().project;
    expect(() => studio.addReferenceScene(plan(), 'city-image')).toThrow(/32/);
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().undoCount).toBe(1);
  });

  it.each(['exporting', 'phoneControl', 'preview', 'playing', 'transaction'] as const)('prevents scene mutation during %s', async guard => {
    const initial = studio.get().project;
    if (guard === 'transaction') studio.begin();
    else if (guard === 'preview') studio.patch({ preview: initial });
    else studio.patch({ [guard]: true });
    expect(() => studio.addReferenceScene(plan(), 'city-image')).toThrow(/Finish/);
    const create = vi.spyOn(api, 'createReferenceScene');
    expect(await sceneKnowledgeSession.createReferenceScene('city-photo')).toBe(false);
    expect(create).not.toHaveBeenCalled(); expect(api.saveProject).not.toHaveBeenCalled();
    expect(studio.get().project).toEqual(initial);
    expect(studio.get().undoCount).toBe(0);
  });
});
