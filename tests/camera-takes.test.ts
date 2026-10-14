import { beforeEach, describe, expect, it } from 'vitest';
import { createCameraTake, previewCameraTake, sampleCameraTake } from '../src/core/cameraTakes';
import { cameraTake, type MotionSample } from '../src/core/phoneMotion';
import { CAMERA_ID, makeCamera, makeProject, parseProject, sample, toQuaternion, validateProject } from '../src/core/project';
import { insertClip, transformClip } from '../src/core/clips';
import { studio } from '../src/core/store';
import { addWorkflowNode, beginWorkflowNode, completeWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, disconnectWorkflow, updateWorkflowNode } from '../src/core/workflow';
import { preparedMotion } from '../src/core/preparedMotion';

function captured() {
  const samples: MotionSample[] = Array.from({ length: 61 }, (_, frame) => ({ time: 50 + frame / 60, position: [frame / 60, 1, 3], quaternion: toQuaternion([0, frame * 6, 0]).toArray() }));
  return { samples, asset: cameraTake(samples, { intervalFrames: 10, ease: 'linear' }) };
}
const scene = () => ({ ...makeProject(), camera: makeCamera() });

describe('independent saved camera takes', () => {
  beforeEach(() => { studio.openProject(scene()); studio.patch({ exporting: false, phoneControl: false }); });

  it('preserves capture timestamps, coordinate metadata and full rotation turns after save and replay', () => {
    const { samples, asset } = captured(), project = scene();
    const take = createCameraTake(project, asset, { samples, movementScale: 5, source: 'phone', settings: { intervalFrames: 10, ease: 'linear' }, trackingQuality: 'normal' });
    expect(take.samples).toHaveLength(61);
    expect(take.samples[30].time).toBeCloseTo(.5);
    expect(take.startingTransform.position).toEqual([0, 1, 3]);
    expect(take.recording).toMatchObject({ source: 'phone', sampleCount: 61, trackingQuality: 'normal' });
    expect(take.fieldOfView).toBeGreaterThan(20);
    const saved = parseProject(JSON.stringify({ ...project, cameraTakes: [take], selectedCameraTakeId: take.id }));
    const preview = previewCameraTake(saved, take.id);
    expect(sample(preview, 'model', 'position', .5, CAMERA_ID)[0]).toBeCloseTo(.5);
    expect(sample(preview, 'model', 'rotation', .5, CAMERA_ID)[1]).toBeCloseTo(180);
    expect(sample(preview, 'model', 'rotation', 1, CAMERA_ID)[1]).toBeCloseTo(360);
    samples[0].position[0] = 9; asset.tracks[0].keys[0].value[0] = 9;
    expect(take.samples[0].position[0]).toBe(0);
    expect(take.tracks[0].keys[0].value[0]).toBe(0);
    expect(saved.cameraTakes![0]).toEqual(JSON.parse(JSON.stringify(take)));
  });

  it('samples variable-rate camera data by timestamps instead of assuming frame indices', () => {
    const samples: MotionSample[] = [0, .1, .26, .4].map(time => ({ time: 100 + time, position: [time * 10, 0, 0], quaternion: [0, 0, 0, 1] }));
    const project = scene(), take = createCameraTake(project, cameraTake(samples), { samples });
    expect(sampleCameraTake(take, .18).position[0]).toBeCloseTo(1.8);
    expect(sampleCameraTake(take, -.5).position[0]).toBe(0);
    expect(sampleCameraTake(take, 10).position[0]).toBeCloseTo(4);
  });

  it('interpolates the retained final sample when capture ends between editor frames', () => {
    const samples: MotionSample[] = [0, .05, .1, .15].map(time => ({ time: 100 + time, position: [time * 10, 0, 0], quaternion: [0, 0, 0, 1] }));
    const take = createCameraTake(scene(), cameraTake(samples), { samples });
    expect(take.duration).toBeCloseTo(4 / 30);
    expect(take.samples.at(-1)!.time).toBe(take.duration);
    expect(sampleCameraTake(take, take.duration).position[0]).toBeCloseTo(4 / 3);
  });

  it('saves multiple recordings and duplicates without aliasing originals or their rendered references', () => {
    const { asset } = captured();
    const firstClip = studio.recordPhoneTake(asset, 0, studio.get().project, CAMERA_ID);
    studio.recordPhoneTake(asset, 1, studio.get().project, CAMERA_ID);
    expect(studio.get().project.cameraTakes).toHaveLength(2);
    const original = structuredClone(studio.get().project.cameraTakes![0]);
    const duplicateId = studio.duplicateCameraTake(original.id);
    studio.renameCameraTake(duplicateId, 'Orbit variation');
    studio.applyCameraTake(duplicateId);
    studio.cameraPose({ position: [9, 8, 7], rotation: [0, 0, 0] }, CAMERA_ID, 0);
    expect(studio.get().project.cameraTakes![0]).toEqual(original);
    expect(studio.get().project.cameraTakes!.find(take => take.id === duplicateId)!.tracks[0].keys[0].value).toEqual([0, 1, 3]);
    expect(original.recording.originalClipId).toBe(firstClip);
    expect(parseProject(JSON.stringify(studio.get().project)).cameraTakes).toHaveLength(3);
  });

  it('migrates retimed legacy clips into stable independent trajectories without losing timeline playback', () => {
    const { asset } = captured();
    let project = insertClip(scene(), asset, CAMERA_ID, 1);
    project = transformClip(project, project.clips![0].id, 1, 2);
    const raw = JSON.stringify(project), migrated = parseProject(raw);
    expect(migrated.cameraTakes).toHaveLength(1);
    expect(migrated.cameraTakes![0].duration).toBe(2);
    expect(migrated.cameraTakes![0].recording.source).toBe('legacy');
    expect(sample(previewCameraTake(migrated, migrated.cameraTakes![0].id), 'model', 'position', 1, CAMERA_ID)).toEqual(sample(project, 'model', 'position', 2, CAMERA_ID));
    expect(parseProject(raw).cameraTakes).toEqual(migrated.cameraTakes);
    expect(parseProject(JSON.stringify(migrated))).toEqual(JSON.parse(JSON.stringify(migrated)));
  });

  it('records alternative shots at the same starting time while keeping every original recording', () => {
    const { asset, samples } = captured();
    studio.recordPhoneTake(asset, 0, studio.get().project, CAMERA_ID, { samples, replaceTimeline: true });
    const original = structuredClone(studio.get().project.cameraTakes![0]);
    const alternateSamples = samples.map(sample => ({ ...sample, position: [sample.position[0], 3, 8] as [number, number, number] }));
    studio.recordPhoneTake(cameraTake(alternateSamples), 0, studio.get().project, CAMERA_ID, { samples: alternateSamples, replaceTimeline: true });
    expect(studio.get().project.cameraTakes).toHaveLength(2);
    expect(studio.get().project.cameraTakes![0]).toEqual(original);
    expect(studio.get().project.clips).toHaveLength(1);
    expect(sample(previewCameraTake(studio.get().project, original.id), 'model', 'position', .5, CAMERA_ID)).toEqual([.5, 1, 3]);
  });

  it('rejects malformed samples, orphan take selections and cross-project snapshots', () => {
    const project = scene(), take = createCameraTake(project, captured().asset);
    expect(() => validateProject({ ...project, cameraTakes: [{ ...take, projectId: 'other-project' }] })).toThrow();
    expect(() => validateProject({ ...project, cameraTakes: [take, take] })).toThrow();
    expect(() => validateProject({ ...project, cameraTakes: [take], selectedCameraTakeId: 'missing' })).toThrow();
    expect(() => validateProject({ ...project, cameraTakes: [{ ...take, samples: [{ ...take.samples[0], time: .2 }, ...take.samples.slice(1)] }] })).toThrow();
    expect(() => validateProject({ ...project, cameraTakes: [{ ...take, movementScale: Infinity }] })).toThrow();
  });

  it('requires confirmation for referenced takes and disconnects only their workflow branch', () => {
    const id = studio.saveCurrentCameraTake();
    const camera = createWorkflowNode('camera-take', { takeId: id }), reference = createWorkflowNode('reference-render');
    let graph = addWorkflowNode(addWorkflowNode(createWorkflow(), camera), reference);
    graph = connectWorkflow(graph, { fromNodeId: camera.id, fromPortId: 'trajectory', toNodeId: reference.id, toPortId: 'camera' });
    studio.editWorkflowProject(project => ({ ...project, workflow: graph }));
    expect(() => studio.deleteCameraTake(id)).toThrow(/Confirm/);
    studio.deleteCameraTake(id, true);
    expect(studio.get().project.cameraTakes).toEqual([]);
    expect(studio.get().project.workflow!.nodes.map(node => node.id)).toEqual([reference.id]);
    expect(studio.get().project.workflow!.connections).toEqual([]);
    studio.undo();
    expect(studio.get().project.cameraTakes![0].id).toBe(id);
  });

  it('retains completed workflow revisions across configuration undo and redo', () => {
    const project = scene(), node = createWorkflowNode('scene');
    let graph = addWorkflowNode(createWorkflow(), node);
    graph = completeWorkflowNode(graph, node.id, [{ type: 'scene', portId: 'scene', sceneId: project.id }]);
    studio.openProject({ ...project, workflow: graph });
    studio.editWorkflowProject(latest => ({ ...latest, workflow: updateWorkflowNode(latest.workflow!, node.id, { sceneSignature: 'new-scene' }) }));
    studio.editWorkflowProject(latest => ({ ...latest, workflow: completeWorkflowNode(latest.workflow!, node.id, [{ type: 'scene', portId: 'scene', sceneId: project.id }]) }), { history: false });
    expect(studio.get().undoCount).toBe(1);
    studio.undo();
    expect(studio.get().project.workflow!.nodes[0].config).toEqual({});
    expect(studio.get().project.workflow!.nodes[0].revisions).toHaveLength(2);
    studio.redo();
    expect(studio.get().project.workflow!.nodes[0].config).toEqual({ sceneSignature: 'new-scene' });
    expect(studio.get().project.workflow!.nodes[0].revisions).toHaveLength(2);
  });

  it('does not publish a new editor snapshot when workflow synchronization makes no change', () => {
    const state = studio.get();
    studio.editWorkflowProject(project => project, { history: false });
    expect(studio.get()).toBe(state);
    expect(studio.get().undoCount).toBe(0);
  });

  it('restores edited settings with a new configuration revision while preserving newer completed outputs', () => {
    const node = createWorkflowNode('text-to-motion', { duration: 5, fallbackClipId: 'walk' });
    studio.openProject({ ...scene(), workflow: addWorkflowNode(createWorkflow(), node) });
    studio.editWorkflowProject(project => ({ ...project, workflow: updateWorkflowNode(project.workflow!, node.id, { duration: 6 }) }));
    studio.editWorkflowProject(project => ({ ...project, workflow: completeWorkflowNode(project.workflow!, node.id,
      [{ portId: 'motion', type: 'motion', animation: preparedMotion('walk', 6) }]) }), { history: false });
    studio.undo();
    const restored = studio.get().project.workflow!.nodes[0];
    expect(restored.config).toMatchObject({ duration: 5 });
    expect(restored.configRevision).toBe(3);
    expect(restored.status).toBe('stale');
    expect(restored.revisions[0].configRevision).toBe(2);
    expect(() => validateProject(studio.get().project)).not.toThrow();
    studio.redo();
    expect(studio.get().project.workflow!.nodes[0].configRevision).toBe(4);
    expect(() => validateProject(studio.get().project)).not.toThrow();
  });

  it('invalidates cached reference outputs when undo restores different camera connections', () => {
    const first = studio.saveCurrentCameraTake(), second = studio.saveCurrentCameraTake();
    const source = createWorkflowNode('scene'), a = createWorkflowNode('camera-take', { takeId: first }), b = createWorkflowNode('camera-take', { takeId: second });
    const render = createWorkflowNode('reference-render');
    let graph = createWorkflow();
    for (const node of [source, a, b, render]) graph = addWorkflowNode(graph, node);
    graph = connectWorkflow(graph, { fromNodeId: source.id, fromPortId: 'scene', toNodeId: render.id, toPortId: 'scene' });
    graph = connectWorkflow(graph, { fromNodeId: a.id, fromPortId: 'trajectory', toNodeId: render.id, toPortId: 'camera' });
    graph = completeWorkflowNode(graph, source.id, [{ portId: 'scene', type: 'scene', sceneId: studio.get().project.id }]);
    graph = completeWorkflowNode(graph, a.id, [{ portId: 'trajectory', type: 'camera-trajectory', takeId: first }]);
    graph = completeWorkflowNode(graph, b.id, [{ portId: 'trajectory', type: 'camera-trajectory', takeId: second }]);
    const outputs = [{ portId: 'video', type: 'reference-video' as const, assetId: 'reference-a', format: 'mp4' as const, duration: 5 },
      { portId: 'metadata', type: 'render-metadata' as const, metadata: { fps: 30 } }];
    graph = completeWorkflowNode(graph, render.id, outputs);
    studio.openProject({ ...studio.get().project, workflow: graph });
    studio.editWorkflowProject(project => {
      let next = disconnectWorkflow(project.workflow!, project.workflow!.connections.find(edge => edge.fromNodeId === a.id)!.id);
      next = connectWorkflow(next, { fromNodeId: b.id, fromPortId: 'trajectory', toNodeId: render.id, toPortId: 'camera' });
      return { ...project, workflow: next };
    });
    studio.editWorkflowProject(project => ({ ...project, workflow: completeWorkflowNode(project.workflow!, render.id,
      outputs.map(output => output.type === 'reference-video' ? { ...output, assetId: 'reference-b' } : output)) }), { history: false });
    studio.undo();
    const restored = studio.get().project.workflow!.nodes.find(node => node.id === render.id)!;
    expect(restored.status).toBe('stale');
    expect(restored.revisions).toHaveLength(2);
    expect(studio.get().project.workflow!.connections.find(edge => edge.toPortId === 'camera')!.fromNodeId).toBe(a.id);
    expect(() => validateProject(studio.get().project)).not.toThrow();
  });

  it('retains a pending paid execution only when undo leaves its settings and inputs compatible', () => {
    const node = createWorkflowNode('text-to-motion', { model: 'fal-ai/hunyuan-motion', duration: 5, prompt: 'Walk' });
    studio.openProject({ ...scene(), workflow: addWorkflowNode(createWorkflow(), node) });
    studio.editWorkflowProject(project => ({ ...project, workflow: updateWorkflowNode(project.workflow!, node.id, { prompt: 'Run' }) }));
    studio.editWorkflowProject(project => ({ ...project, workflow: beginWorkflowNode(project.workflow!, node.id,
      { kind: 'motion', jobId: 'paid-motion-job', configRevision: 2, inputRevisionIds: [], startedAt: new Date().toISOString() }) }), { history: false });
    studio.undo();
    const restored = studio.get().project.workflow!.nodes[0];
    expect(restored.config).toMatchObject({ prompt: 'Walk' });
    expect(restored.execution).toBeUndefined();
    expect(restored.status).toBe('pending');
    expect(() => validateProject(studio.get().project)).not.toThrow();
  });
});
