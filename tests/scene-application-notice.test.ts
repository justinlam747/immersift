import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studio } from '../src/core/store';
import { makeCamera, makeProject, type Project } from '../src/core/project';
import { makeSceneTheme } from '../src/core/sceneTheme';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';
import { addWorkflowNode, beginWorkflowNode, createWorkflow, createWorkflowNode } from '../src/core/workflow';
import { createShotSequence, splitShot } from '../src/core/shots';
import { sceneSignature } from '../src/core/proposals';
import type { Environment } from '../src/core/environment';

const environment = (assetId = 'test-splat'): Environment => ({
  assetId, name: 'Imported scene', format: 'spz', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
  provenance: { name: 'Imported scene', prompt: '', quality: 'standard', model: 'import', source: 'imported' },
});
function applyLook(strength = 1) {
  studio.applySceneLook([{ kind: 'set_scene_theme', theme: makeSceneTheme('cartoon', strength) }]);
  const notice = studio.get().sceneApplication;
  expect(notice).not.toBeNull();
  return notice!;
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-19T12:00:00Z'));
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() });
  studio.end(); studio.patch({ exporting: false, phoneControl: false, preview: null, playing: false });
  studio.openProject(makeProject());
});
afterEach(() => {
  studio.end(); studio.patch({ exporting: false, phoneControl: false, preview: null, playing: false });
  studio.openProject(makeProject()); studio.persistNow();
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});

describe('scene application notices', () => {
  it('announces an application for three seconds and undoes its own history entry', () => {
    const previous = studio.get().project, notice = applyLook();
    expect(notice.expiresAt).toBe(Date.now() + 3000);
    expect(studio.canUndoSceneApplication(notice.id)).toBe(true);
    expect(studio.undoSceneApplication(notice.id)).toBe(true);
    expect(studio.get().project).toEqual(previous);
    expect(studio.get().sceneApplication).toBeNull();
    expect(studio.get().redoCount).toBe(1);
    expect(studio.undoSceneApplication(notice.id)).toBe(false);
  });
  it('enforces expiration even before the UI dismisses the notice', () => {
    const notice = applyLook();
    vi.advanceTimersByTime(2999); expect(studio.canUndoSceneApplication(notice.id)).toBe(true);
    vi.advanceTimersByTime(1); expect(studio.undoSceneApplication(notice.id)).toBe(false);
    expect(studio.get().project.sceneTheme).toBeDefined();
    studio.dismissSceneApplication(notice.id); expect(studio.get().sceneApplication).toBeNull();
    studio.undo(); expect(studio.get().project.sceneTheme).toBeUndefined();
  });
  it('restarts the deadline for a new application and ignores old timer and undo callbacks', () => {
    const first = applyLook(); vi.advanceTimersByTime(2000);
    const previous = studio.get().project, second = applyLook(.5);
    expect(second.id).not.toBe(first.id); expect(second.expiresAt - first.expiresAt).toBe(2000);
    studio.dismissSceneApplication(first.id); expect(studio.get().sceneApplication).toEqual(second);
    expect(studio.undoSceneApplication(first.id)).toBe(false);
    expect(studio.undoSceneApplication(second.id)).toBe(true); expect(studio.get().project).toEqual(previous);
  });
  it('dismisses without changing the scene or normal undo history and never persists the notice', () => {
    const notice = applyLook(), applied = studio.get().project;
    studio.persistNow();
    const saved = vi.mocked(localStorage.setItem).mock.calls.at(-1)![1];
    expect(JSON.parse(saved)).not.toHaveProperty('sceneApplication');
    studio.dismissSceneApplication(notice.id);
    expect(studio.get().project).toBe(applied); expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project.sceneTheme).toBeUndefined();
  });
  it('invalidates the notice when a newer unrelated edit commits', () => {
    const notice = applyLook();
    studio.rename('Newer edit');
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.undoSceneApplication(notice.id)).toBe(false);
    expect(studio.get().project.name).toBe('Newer edit'); expect(studio.get().project.sceneTheme).toBeDefined();
  });
  it('clears on a new gesture, normal undo and redo', () => {
    const first = applyLook(); studio.begin();
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.undoSceneApplication(first.id)).toBe(false); studio.end();
    applyLook(.5); studio.undo(); expect(studio.get().sceneApplication).toBeNull();
    studio.redo(); expect(studio.get().sceneApplication).toBeNull();
  });
  it('keeps the notice across autosave, status and workflow metadata synchronization', () => {
    const notice = applyLook();
    studio.patch({ status: 'Saved.' }); studio.persistNow(); studio.setSceneKnowledge(makeSceneKnowledge());
    studio.editWorkflowProject(project => ({ ...project, workflow: createWorkflow() }), { history: false });
    expect(studio.get().sceneApplication).toEqual(notice);
    expect(studio.undoSceneApplication(notice.id)).toBe(true); expect(studio.get().project.sceneTheme).toBeUndefined();
  });
  it('invalidates scene changes made outside history instead of undoing over them', () => {
    const notice = applyLook();
    studio.editWorkflowProject(project => ({ ...project, sceneTheme: makeSceneTheme('gritty_realistic') }), { history: false });
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.undoSceneApplication(notice.id)).toBe(false);
    expect(studio.get().project.sceneTheme?.preset).toBe('gritty_realistic');
  });
  it.each(['exporting', 'phoneControl', 'preview'] as const)('cannot undo during %s and restores the action when the lock clears', lock => {
    const notice = applyLook();
    studio.patch({ [lock]: lock === 'preview' ? studio.get().project : true });
    expect(studio.canUndoSceneApplication(notice.id)).toBe(false); expect(studio.undoSceneApplication(notice.id)).toBe(false);
    studio.patch({ [lock]: lock === 'preview' ? null : false });
    expect(studio.undoSceneApplication(notice.id)).toBe(true);
  });
  it('cannot undo while a background workflow request is running', () => {
    const notice = applyLook(), node = createWorkflowNode('text-to-motion');
    studio.editWorkflowProject(project => ({ ...project, workflow: beginWorkflowNode(addWorkflowNode(createWorkflow(), node), node.id) }), { history: false });
    expect(studio.get().sceneApplication).toEqual(notice);
    expect(studio.undoSceneApplication(notice.id)).toBe(false); expect(studio.get().project.sceneTheme).toBeDefined();
  });
  it('invalidates notifications when opening a project, even with the same project ID', () => {
    const notice = applyLook(), project = studio.get().project;
    studio.openProject(structuredClone(project));
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.undoSceneApplication(notice.id)).toBe(false);
  });
  it('invalidates notices when opening and closing shot precomps', () => {
    studio.openProject(createShotSequence(studio.get().project));
    const mainNotice = applyLook(); studio.openShot(studio.get().project.shots![0].id);
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.undoSceneApplication(mainNotice.id)).toBe(false);
    const shotNotice = applyLook(.5); studio.closeShot();
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.undoSceneApplication(shotNotice.id)).toBe(false);
  });
  it('undoes an application across sibling shots from an open precomp', () => {
    const sequence = createShotSequence(studio.get().project), original = splitShot(sequence, sequence.shots![0].id, 2);
    studio.openProject(original); studio.openShot(original.shots![0].id);
    const before = studio.get().project;
    studio.editProjectDocument(document => ({ ...document, shots: document.shots!.map(shot => ({ ...shot, composition: { ...shot.composition,
      objects: shot.composition.objects.map(object => ({ ...object, position: [3, 0, 0] })),
    } })) }));
    expect(studio.notifySceneApplied(before)).toBe(true);
    expect(studio.projectDocument().shots!.every(shot => shot.composition.objects[0].position[0] === 3)).toBe(true);
    expect(studio.undoSceneApplication(studio.get().sceneApplication!.id)).toBe(true);
    expect(studio.projectDocument().shots).toEqual(original.shots);
  });
  it('requires a successful new undoable scene commit before announcing', () => {
    const original = studio.get().project;
    expect(studio.notifySceneApplied(original)).toBe(false);
    studio.editWorkflowProject(project => project); expect(studio.notifySceneApplied(original)).toBe(false);
    studio.editWorkflowProject(project => ({ ...project, workflow: createWorkflow() }));
    expect(studio.notifySceneApplied(original)).toBe(false);
    const metadata = studio.get().project;
    studio.editWorkflowProject(project => ({ ...project, sceneTheme: makeSceneTheme('cartoon') }));
    expect(studio.notifySceneApplied(original)).toBe(false); expect(studio.notifySceneApplied(metadata)).toBe(true);
    expect(studio.notifySceneApplied(metadata)).toBe(false);
  });
  it('does not announce blocked application to the main shot edit', () => {
    studio.openProject(createShotSequence(studio.get().project));
    studio.addReferenceScene({ objects: [{ name: 'Tree', template: 'tree', dimensions: [2, 3, 2], position: [2, 0, -1], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 }] }, 'reference');
    expect(studio.get().sceneApplication).toBeNull(); expect(studio.get().undoCount).toBe(0);
  });
});

describe('scene application event coverage', () => {
  it('announces applying a camera take and restores the prior scene with undo', () => {
    studio.openProject({ ...makeProject(), camera: makeCamera() });
    const takeId = studio.saveCurrentCameraTake();
    expect(studio.get().sceneApplication).toBeNull();
    studio.cameraPose({ position: [2, 3, 4], rotation: [0, 0, 0] });
    const previous = studio.get().project;
    studio.applyCameraTake(takeId);
    expect(studio.undoSceneApplication(studio.get().sceneApplication!.id)).toBe(true);
    expect(studio.get().project).toEqual(previous);
  });
  it('announces a Splat Reference application and undoes the environment', () => {
    studio.applyKnowledgeEnvironment(makeSceneKnowledge(), environment());
    const notice = studio.get().sceneApplication!;
    expect(notice).not.toBeNull(); expect(studio.get().project.environment?.assetId).toBe('test-splat');
    expect(studio.undoSceneApplication(notice.id)).toBe(true); expect(studio.get().project.environment).toBeUndefined();
  });
  it('announces imported environments while keeping transforms and removal quiet', () => {
    studio.setEnvironment(environment()); expect(studio.get().sceneApplication).not.toBeNull();
    studio.setEnvironment({ ...environment(), meshAssetId: 'background-mesh' }); expect(studio.get().sceneApplication).toBeNull();
    studio.setEnvironment({ ...environment(), position: [2, 0, 0] }); expect(studio.get().sceneApplication).toBeNull();
    studio.setEnvironment(environment('new-splat')); expect(studio.get().sceneApplication).not.toBeNull();
    studio.setEnvironment(undefined); expect(studio.get().sceneApplication).toBeNull();
  });
  it('announces new skyboxes while keeping settings and removal quiet', () => {
    const skybox = { assetId: 'sky', name: 'Sky', rotation: 0, brightness: 1, lighting: true, showFloor: false };
    studio.setSkybox(skybox); expect(studio.get().sceneApplication).not.toBeNull();
    studio.setSkybox({ ...skybox, rotation: 90 }); expect(studio.get().sceneApplication).toBeNull();
    studio.setSkybox(undefined); expect(studio.get().sceneApplication).toBeNull();
  });
  it('announces editable reference objects and AI proposals, while ordinary additions stay quiet', () => {
    studio.addBox(); expect(studio.get().sceneApplication).toBeNull();
    studio.addReferenceScene({ objects: [{ name: 'Tree', template: 'tree', dimensions: [2, 3, 2], position: [2, 0, -1], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 }] }, 'reference');
    expect(studio.get().sceneApplication).not.toBeNull();
    studio.applyProposal({ id: 'proposal', mode: 'live', baseSignature: sceneSignature(studio.get().project), prompt: 'Add a box', content: { kind: 'object', object: { kind: 'box', name: 'Box', dimensions: [1, 1, 1], referenceAssetIds: [] } } });
    expect(studio.get().sceneApplication).not.toBeNull();
    studio.removeObject(studio.get().objectId); expect(studio.get().sceneApplication).toBeNull();
  });
  it('announces applied Director scene changes but keeps placement-only actions quiet', () => {
    const execution = (project: Project, actions: import('../src/core/director').DirectorAction[]): import('../src/core/director').DirectorExecution => ({
      id: 'execution', status: 'ready', animations: {}, proposal: { id: 'proposal', sessionId: 'session', projectId: project.id, status: 'approved', baseSignature: sceneSignature(project), revision: 1, summary: 'Apply', actions },
    });
    studio.applyDirector(execution(studio.get().project, [{ kind: 'set_placement', location: { kind: 'absolute', position: [2, 0, 3] } }]));
    expect(studio.get().sceneApplication).toBeNull();
    studio.applyDirector(execution(studio.get().project, [{ kind: 'set_scene_theme', theme: makeSceneTheme('cartoon') }]));
    expect(studio.get().sceneApplication).not.toBeNull();
  });
});
