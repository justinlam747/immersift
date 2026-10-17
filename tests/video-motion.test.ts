import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/core/api';
import { bodyPoseTake } from '../src/core/bodyRecording';
import { HUMANOID_ID, makeCamera, makeProject, sample, sampleHumanoidPose } from '../src/core/project';
import { studio } from '../src/core/store';
import { addWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, currentWorkflowRevision } from '../src/core/workflow';
import { addTakeBranch, addWorkflowVideoMotion, previewWorkflowMotion, runWorkflowNode } from '../src/core/workflowSession';
import type { WorkflowServices } from '../src/core/workflowSession';
import { sceneAssetReferences } from '../src/core/sceneFile';
import * as mannequin from '../src/scene/mannequin';
import { loadMotionRig } from '../src/scene/videoMotion';

function source() {
  const project = makeProject(); project.objects[0].position = [4, 2, -3]; project.objects[0].rotation = [0, 40, 0];
  project.objects[0].globalPosition = [2, 0, 1];
  const node = createWorkflowNode('video-to-motion', { videoAssetId: 'reference-video', objectId: HUMANOID_ID }, { id: 'video-motion' });
  return { ...project, workflow: addWorkflowNode(createWorkflow(), node) };
}
function animation() {
  const pose = sampleHumanoidPose(makeProject(), 0);
  return { ...bodyPoseTake([{ time: 0, joints: pose }, { time: 2, joints: { ...pose, 'arm.L': [-70, 0, 20] } }], HUMANOID_ID, 2), name: 'Reference video motion' };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  studio.patch({ phoneControl: false, exporting: false, preview: null, playing: false }); studio.openProject(source());
  vi.spyOn(api, 'saveProject').mockImplementation(async project => project);
});
afterEach(() => { studio.persistNow(); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('reference video motion workflow', () => {
  it('saves reusable motion without changing the scene, caches extraction, and anchors preview/insertion', async () => {
    const original = studio.get().project, videoMotion = vi.fn(async () => animation());
    await runWorkflowNode('video-motion', { services: { save: api.saveProject, videoMotion } });
    expect(videoMotion).toHaveBeenCalledOnce();
    expect(studio.get().project.objects).toEqual(original.objects);
    expect(studio.get().project.clips).toEqual(original.clips);
    expect(currentWorkflowRevision(studio.get().project.workflow!.nodes.find(node => node.id === 'video-motion')!)?.outputs[0].type).toBe('motion');
    await runWorkflowNode('video-motion', { services: { save: api.saveProject, videoMotion } }); expect(videoMotion).toHaveBeenCalledOnce();
    const preview = previewWorkflowMotion(studio.get().project, 'video-motion');
    expect(sample(preview, 'model', 'position', 1, HUMANOID_ID)).toEqual([6, 2, -2]);
    expect(sample(preview, 'model', 'rotation', 1, HUMANOID_ID)).toEqual([0, 40, 0]);
    const id = addWorkflowVideoMotion('video-motion');
    expect(studio.get().project.clips!.find(clip => clip.id === id)).toMatchObject({ name: 'Reference video motion', objectId: HUMANOID_ID, duration: 2 });
    expect(sample(studio.get().project, 'model', 'position', 1, HUMANOID_ID)).toEqual([6, 2, -2]);
    expect(sample(studio.get().project, 'arm.L', 'rotation', 2, HUMANOID_ID)[0]).toBeCloseTo(-70);
    expect(sceneAssetReferences(studio.get().project)).toContainEqual({ id: 'reference-video', role: 'scene-video' });
  });

  it('connects to a Character motion input and retains source video in frozen revisions', async () => {
    studio.editWorkflowProject(project => {
      let graph = addWorkflowNode(project.workflow!, createWorkflowNode('character', { objectId: HUMANOID_ID }, { id: 'actor' }));
      graph = connectWorkflow(graph, { fromNodeId: 'video-motion', fromPortId: 'motion', toNodeId: 'actor', toPortId: 'motion' });
      return { ...project, workflow: graph };
    });
    await runWorkflowNode('actor', { services: { save: api.saveProject, videoMotion: async () => animation() } });
    expect(studio.get().project.workflow!.nodes.find(node => node.id === 'actor')!.status).toBe('completed');
    expect(sceneAssetReferences(studio.get().project)).toContainEqual({ id: 'reference-video', role: 'scene-video' });
  });

  it('fails cleanly without changing scene animation when tracking fails', async () => {
    const original = studio.get().project;
    await expect(runWorkflowNode('video-motion', { services: { save: api.saveProject, videoMotion: async () => { throw new Error('No visible body'); } } })).rejects.toThrow('No visible body');
    expect(studio.get().project.clips).toEqual(original.clips);
    expect(studio.get().project.workflow!.nodes.find(node => node.id === 'video-motion')!.status).toBe('failed');
    expect(() => addWorkflowVideoMotion('video-motion')).toThrow('Extract');
  });

  it.each([false, true])('anchors connected render motion before applying Character overrides: %s', async override => {
    studio.openProject({ ...studio.get().project, camera: makeCamera() });
    const takeId = studio.saveCurrentCameraTake('Demo');
    studio.editWorkflowProject(project => {
      const next = addTakeBranch(project, takeId);
      const render = next.workflow!.nodes.find(node => node.type === 'reference-render')!;
      let graph = addWorkflowNode(next.workflow!, createWorkflowNode('character', { objectId: HUMANOID_ID, ...(override ? { position: [9, 1, -7] as [number, number, number], rotation: [0, 90, 0] as [number, number, number] } : {}) }, { id: 'actor' }));
      graph = connectWorkflow(graph, { fromNodeId: 'video-motion', fromPortId: 'motion', toNodeId: 'actor', toPortId: 'motion' });
      graph = connectWorkflow(graph, { fromNodeId: 'actor', fromPortId: 'character', toNodeId: render.id, toPortId: 'characters' });
      return { ...next, workflow: graph };
    });
    const renderId = studio.get().project.workflow!.nodes.find(node => node.type === 'reference-render')!.id;
    const render = vi.fn<WorkflowServices['render']>(async options => {
      expect(sample(options!.project!, 'model', 'position', 1, HUMANOID_ID)).toEqual(override ? [9, 1, -7] : [6, 2, -2]);
      expect(sample(options!.project!, 'model', 'rotation', 1, HUMANOID_ID)).toEqual(override ? [0, 90, 0] : [0, 40, 0]);
      expect(sample(options!.project!, 'hips', 'position', 1, HUMANOID_ID)).toEqual(sample(source(), 'hips', 'position', 0, HUMANOID_ID));
      return { blob: new Blob(['video']), project: options!.project! };
    });
    await runWorkflowNode(renderId, { services: { save: api.saveProject, videoMotion: async () => animation(), render,
      upload: async () => ({ id: 'render', role: 'guide', mimeType: 'video/mp4', size: 5, createdAt: new Date().toISOString() }),
      frame: async () => ({ id: 'frame', role: 'guide', mimeType: 'image/jpeg', size: 5, createdAt: new Date().toISOString() }),
    } });
    expect(render).toHaveBeenCalledOnce();
  });
});

describe('motion rig loading', () => {
  it.each(['cancel', 'timeout'])('releases a stalled load on %s and disposes its late rig', async reason => {
    let finish!: (model: mannequin.Mannequin) => void;
    vi.spyOn(mannequin, 'createMannequin').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const controller = new AbortController(), pending = loadMotionRig(undefined, controller.signal);
    const rejected = expect(pending).rejects.toThrow(reason === 'cancel' ? 'cancelled' : 'could not load');
    if (reason === 'cancel') controller.abort(); else await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    const dispose = vi.fn(); finish({ dispose } as unknown as mannequin.Mannequin);
    await Promise.resolve(); expect(dispose).toHaveBeenCalledOnce();
  });
});
