import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertClip } from '../src/core/clips';
import { CAMERA_ID, makeCamera, makeObject, makeProject, motionTime, parseProject, putKey, sample, type AnimationAsset, type Project } from '../src/core/project';
import { appendShot, createShotSequence, shotPlayback, splitShot, trimShot } from '../src/core/shots';
import { addWorkflowNode, beginWorkflowNode, completeWorkflowNode, createWorkflow, createWorkflowNode, updateWorkflowNode } from '../src/core/workflow';

let studio: typeof import('../src/core/store')['studio'];
let session: typeof import('../src/core/workflowSession');
const actorId = 'motion-actor';

function animation(name: string, duration: number): AnimationAsset {
  return { id: `${name}-animation`, name, source: 'prepared', kind: 'humanoid', duration,
    tracks: [{ objectId: actorId, target: 'head', channel: 'rotation', keys: [
      { id: `${name}-start`, time: 0, value: [0, 0, 0], ease: 'linear' },
      { id: `${name}-end`, time: duration, value: [20, 0, 0], ease: 'linear' },
    ] }] };
}

function readyMotion(duration = 3) {
  const actor = { ...makeObject('humanoid'), id: actorId, name: 'Selected performer', position: [3, 0, 2] as [number, number, number],
    rotation: [0, 45, 0] as [number, number, number], globalPosition: [1, 0, 0] as [number, number, number] };
  const node = createWorkflowNode('text-to-motion', { objectId: actorId, prompt: 'Walk forward', model: 'prepared-clips', fallbackClipId: 'walk', duration });
  const workflow = completeWorkflowNode(beginWorkflowNode(addWorkflowNode(createWorkflow(), node), node.id), node.id,
    [{ portId: 'motion', type: 'motion', animation: animation('Walk', duration) }]);
  let project: Project = { ...makeProject(), objects: [makeObject('humanoid'), actor, { ...makeObject('box'), id: 'prop' }], camera: makeCamera(), workflow,
    environment: { assetId: 'splat', name: 'Office', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'Office', prompt: 'Office', quality: 'standard', source: 'imported', model: 'imported' } } };
  project = putKey(project, 'model', 'position', 5, [0, 1, 8], 'linear', undefined, CAMERA_ID);
  project = putKey(project, 'head', 'rotation', 0, [0, 12, 0], 'linear', undefined, actorId);
  project = insertClip(insertClip(project, animation('Idle', 5), 'humanoid', 0), animation('Idle', 5), actorId, 0);
  project.velocities = ['humanoid', actorId].map(objectId => ({ objectId, duration: 5, keys: [{ id: `${objectId}-speed`, time: 0, speed: 1 }] }));
  return { project, nodeId: node.id };
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() });
  studio = (await import('../src/core/store')).studio;
  session = await import('../src/core/workflowSession');
});
afterEach(() => { studio.end(); studio.openProject(makeProject()); vi.unstubAllGlobals(); });

describe('applying a saved Text to Motion result', () => {
  it('replaces only the selected performer, persists it, and supports undo and redo without losing the saved output', () => {
    const { project, nodeId } = readyMotion(); studio.openProject(project);
    const initial = studio.get().project, id = session.applyWorkflowTextMotion(nodeId), applied = studio.get().project;
    const clip = applied.clips!.find(clip => clip.id === id)!;
    expect(clip).toMatchObject({ objectId: actorId, start: 0, duration: 3 });
    expect(clip.name).toContain('Walk');
    expect(clip.tracks.every(track => track.objectId === actorId)).toBe(true);
    expect(applied.clips!.filter(clip => clip.objectId === actorId)).toHaveLength(1);
    expect(applied.tracks).toEqual(initial.tracks.filter(track => track.objectId !== actorId));
    expect(applied.clips!.filter(clip => clip.objectId !== actorId)).toEqual(initial.clips!.filter(clip => clip.objectId !== actorId));
    expect(applied.velocities).toEqual(initial.velocities!.filter(track => track.objectId !== actorId));
    for (const key of ['objects', 'camera', 'environment', 'workflow'] as const) expect(applied[key]).toEqual(initial[key]);
    expect(sample(applied, 'model', 'position', 0, actorId)).toEqual([4, 0, 2]);
    expect(sample(applied, 'model', 'rotation', 0, actorId)).toEqual([0, 45, 0]);
    expect(studio.get().undoCount).toBe(1);
    studio.persistNow(); expect(JSON.stringify(parseProject(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1]))).toBe(JSON.stringify(applied));
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo(); expect(studio.get().project).toEqual(applied);
  });

  it('reapplies the saved result without appending duplicate performer clips or making network requests', () => {
    const { project, nodeId } = readyMotion();
    project.clips = project.clips!.map(clip => clip.objectId === 'humanoid' ? { ...clip, start: 2 } : clip); project.duration = 7;
    studio.openProject(project);
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const first = session.applyWorkflowTextMotion(nodeId), second = session.applyWorkflowTextMotion(nodeId);
    expect(second).not.toBe(first);
    expect(studio.get().project.clips!.filter(clip => clip.objectId === actorId).map(clip => clip.id)).toEqual([second]);
    expect(studio.get().project.workflow).toEqual(project.workflow);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves another actor\'s implicit velocity timing when the applied motion extends the scene', () => {
    const { project, nodeId } = readyMotion(10);
    project.velocities = [{ objectId: 'humanoid', keys: [{ id: 'slow', time: 0, speed: 0 }, { id: 'fast', time: 5, speed: 2 }] }];
    studio.openProject(project);
    const before = motionTime(studio.get().project, 2.5, 'humanoid');
    session.applyWorkflowTextMotion(nodeId);
    const applied = studio.get().project;
    expect(applied.duration).toBe(10);
    expect(applied.velocities!.find(track => track.objectId === 'humanoid')!.duration).toBe(5);
    expect(motionTime(applied, 2.5, 'humanoid')).toBeCloseTo(before);
  });

  it.each(['prompt', 'duration', 'objectId', 'model'] as const)('rejects the previous output after %s changes without mutation', field => {
    const { project, nodeId } = readyMotion();
    const config = { prompt: 'Jump instead', duration: 4, objectId: 'humanoid', model: 'fal-ai/hunyuan-motion' };
    project.workflow = updateWorkflowNode(project.workflow!, nodeId, { [field]: config[field] });
    studio.openProject(project); const before = studio.get();
    expect(() => session.applyWorkflowTextMotion(nodeId)).toThrow('Prepare this motion with the current settings');
    expect(studio.get()).toBe(before);
  });

  it.each(['missing', 'hidden', 'prop'] as const)('rejects an unavailable selected performer (%s)', kind => {
    const { project, nodeId } = readyMotion();
    project.tracks = project.tracks.filter(track => track.objectId !== actorId);
    project.clips = project.clips?.filter(clip => clip.objectId !== actorId);
    project.velocities = project.velocities?.filter(track => track.objectId !== actorId);
    project.objects = kind === 'missing' ? project.objects.filter(object => object.id !== actorId)
      : project.objects.map(object => object.id !== actorId ? object : kind === 'hidden' ? { ...object, hidden: true } : { ...makeObject('box'), id: actorId });
    studio.openProject(project); const before = studio.get();
    expect(() => session.applyWorkflowTextMotion(nodeId)).toThrow('Choose an available humanoid');
    expect(studio.get()).toBe(before);
  });

  it.each(['phoneControl', 'exporting', 'playing', 'preview'] as const)('rejects the %s lock without mutation', lock => {
    const { project, nodeId } = readyMotion(); studio.openProject(project);
    studio.patch({ [lock]: lock === 'preview' ? project : true }); const before = studio.get();
    expect(() => session.applyWorkflowTextMotion(nodeId)).toThrow('Finish playback or capture');
    expect(studio.get()).toBe(before);
  });

  it('rejects another running workflow step and an incomplete node', () => {
    const { project, nodeId } = readyMotion(), other = createWorkflowNode('reference', { description: 'Actor reference' });
    project.workflow = beginWorkflowNode(addWorkflowNode(project.workflow!, other), other.id);
    studio.openProject(project); const before = studio.get();
    expect(() => session.applyWorkflowTextMotion(nodeId)).toThrow('Wait for this workflow run');
    expect(studio.get()).toBe(before);
    studio.openProject({ ...project, workflow: addWorkflowNode(createWorkflow(), createWorkflowNode('text-to-motion', {}, { id: nodeId })) });
    expect(() => session.applyWorkflowTextMotion(nodeId)).toThrow('Prepare this motion with the current settings');
  });

  it('applies to every shot while preserving the edit windows, cameras, and other performers', () => {
    const { project, nodeId } = readyMotion(10);
    let sequence = createShotSequence(project);
    sequence = trimShot(sequence, sequence.shots![0].id, 0, 1);
    sequence = appendShot(sequence);
    sequence = trimShot(sequence, sequence.shots![1].id, 2, 3);
    studio.openProject(sequence); studio.seek(1);
    const initial = studio.get().project, id = session.applyWorkflowTextMotion(nodeId), applied = studio.get().project;
    expect(applied.shots).toHaveLength(2); expect(applied.duration).toBe(2);
    expect(applied.shots!.some(shot => shot.composition.clips!.some(clip => clip.id === id))).toBe(true);
    for (const [index, shot] of applied.shots!.entries()) {
      const original = initial.shots![index];
      expect({ ...shot, composition: undefined }).toEqual({ ...original, composition: undefined });
      expect(shot.composition.duration).toBe(10);
      expect(shot.composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ objectId: actorId, start: 0, duration: 10, name: 'Walk' }]);
      expect(shot.composition.clips!.filter(clip => clip.objectId !== actorId)).toEqual(original.composition.clips!.filter(clip => clip.objectId !== actorId));
      expect(shot.composition.camera).toEqual(original.composition.camera);
      expect(shot.composition.objects).toEqual(original.composition.objects);
    }
    for (const key of ['objects', 'tracks', 'clips', 'velocities', 'camera', 'environment', 'workflow'] as const) expect(applied[key]).toEqual(initial[key]);
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo(); expect(studio.get().project).toEqual(applied);
  });

  it('applies across the full edit from an open precomp and keeps global motion undoable', () => {
    const { project, nodeId } = readyMotion(10), sequence = appendShot(createShotSequence(project));
    studio.openProject(sequence); studio.openShot(sequence.shots![1].id);
    const initial = studio.get().project, id = session.applyWorkflowTextMotion(nodeId), draft = studio.get().project;
    expect(draft.clips!.find(clip => clip.id === id)).toMatchObject({ objectId: actorId, start: 0, duration: 10 });
    const document = studio.projectDocument();
    expect(studio.get().editingShotId).toBe(sequence.shots![1].id);
    expect(document.shots![0].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ duration: 10, start: 0, name: 'Walk' }]);
    expect(document.shots![1].composition.clips!.some(clip => clip.id === id)).toBe(true);
    expect(document.shots![1].duration).toBe(sequence.shots![1].duration);
    studio.persistNow(); expect(JSON.stringify(parseProject(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1]))).toBe(JSON.stringify(document));
    studio.undo(); expect(studio.get().project).toEqual(initial); expect(studio.projectDocument()).toEqual(sequence);
    studio.redo(); expect(studio.get().project).toEqual(draft); expect(studio.projectDocument()).toEqual(document);
    studio.closeShot(); expect(studio.get().project).toEqual(document);
    studio.undo(); expect(studio.get().project).toEqual(sequence);
  });

  it('skips shots without a visible selected character and updates every matching performer', () => {
    const { project, nodeId } = readyMotion(), sequence = appendShot(appendShot(createShotSequence(project))), shot = sequence.shots![0];
    shot.composition.objects = shot.composition.objects.filter(object => object.id !== actorId);
    shot.composition.tracks = shot.composition.tracks.filter(track => track.objectId !== actorId);
    shot.composition.clips = shot.composition.clips?.filter(clip => clip.objectId !== actorId);
    shot.composition.velocities = shot.composition.velocities?.filter(track => track.objectId !== actorId);
    sequence.shots![1].composition.objects.find(object => object.id === actorId)!.hidden = true;
    sequence.shots![1].composition.clips = sequence.shots![1].composition.clips!.filter(clip => clip.objectId !== actorId);
    studio.openProject(sequence);
    session.applyWorkflowTextMotion(nodeId);
    const applied = studio.get().project;
    expect(applied.shots![0]).toEqual(shot);
    expect(applied.shots![1]).toEqual(sequence.shots![1]);
    expect(applied.shots![2].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ name: 'Walk', start: 0, duration: 3 }]);
  });

  it('retains late source windows without offsetting a shared motion beyond source bounds', () => {
    const { project, nodeId } = readyMotion(10);
    const source = createShotSequence({ ...project, duration: 60 });
    studio.openProject(trimShot(source, source.shots![0].id, 55, 56));
    session.applyWorkflowTextMotion(nodeId);
    const applied = studio.get().project;
    expect(applied.duration).toBe(1);
    expect(applied.shots![0]).toMatchObject({ sourceStart: 55, sourceEnd: 56, duration: 1, composition: { duration: 60 } });
    expect(applied.shots![0].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ start: 0, duration: 10 }]);
  });

  it('keeps one performance continuous across a cut and replaces it without duplicate clips', () => {
    const { project, nodeId } = readyMotion(5);
    const sequence = createShotSequence(project);
    studio.openProject(splitShot(sequence, sequence.shots![0].id, 2));
    session.applyWorkflowTextMotion(nodeId);
    const pose = (time: number) => { const source = shotPlayback(studio.get().project, time); return sample(source.project, 'head', 'rotation', source.time, actorId); };
    expect(pose(1.5)).toEqual([6, 0, 0]);
    expect(pose(2)).toEqual([8, 0, 0]);
    expect(pose(2.5)).toEqual([10, 0, 0]);
    session.applyWorkflowTextMotion(nodeId);
    expect(studio.get().project.shots!.every(shot => shot.composition.clips!.filter(clip => clip.objectId === actorId).length === 1)).toBe(true);
  });

  it('rejects before preparation if the selected character appears in no shots', () => {
    const { project, nodeId } = readyMotion(), sequence = createShotSequence(project), source = sequence.shots![0].composition;
    source.objects = source.objects.filter(object => object.id !== actorId);
    source.tracks = source.tracks.filter(track => track.objectId !== actorId);
    source.clips = source.clips?.filter(clip => clip.objectId !== actorId);
    source.velocities = source.velocities?.filter(track => track.objectId !== actorId);
    studio.openProject(sequence); const before = studio.get();
    expect(() => session.workflowTextMotionTargets(before.project, nodeId)).toThrow('appears in at least one shot');
    expect(() => session.applyWorkflowTextMotion(nodeId)).toThrow('appears in at least one shot');
    expect(studio.get()).toBe(before);
  });
});
