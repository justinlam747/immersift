import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertClip } from '../src/core/clips';
import { CAMERA_ID, makeCamera, makeObject, makeProject, motionTime, parseProject, putKey, sample, type AnimationAsset, type Project } from '../src/core/project';
import { appendShot, createShotSequence, moveShot, shotPlayback, splitShot, trimShot } from '../src/core/shots';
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

function rotation(project: Project, time: number) {
  const source = shotPlayback(project, time);
  return sample(source.project, 'head', 'rotation', source.time, actorId)[0];
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() });
  studio = (await import('../src/core/store')).studio;
  session = await import('../src/core/workflowSession');
});
afterEach(() => { studio.end(); studio.openProject(makeProject()); vi.unstubAllGlobals(); });

describe('detecting existing motion before Text to Motion replacement', () => {
  function withoutActorMotion(project: Project): Project {
    return { ...project, clips: project.clips?.filter(clip => clip.objectId !== actorId),
      tracks: project.tracks.filter(track => track.objectId !== actorId),
      velocities: project.velocities?.filter(track => track.objectId !== actorId) };
  }

  it.each(['clip', 'keyframes', 'velocity'] as const)('detects authored %s motion on the selected humanoid', source => {
    const { project, nodeId } = readyMotion(), clean = withoutActorMotion(project);
    if (source === 'clip') clean.clips = project.clips;
    if (source === 'keyframes') clean.tracks = project.tracks;
    if (source === 'velocity') clean.velocities = project.velocities;
    expect(session.workflowTextMotionHasExistingMotion(clean, nodeId)).toBe(true);
  });

  it('ignores static placement, empty animation tracks, and another humanoid motion', () => {
    const { project, nodeId } = readyMotion(), clean = withoutActorMotion(project);
    clean.tracks.push({ ...project.tracks.find(track => track.objectId === actorId)!, keys: [] });
    clean.velocities!.push({ objectId: actorId, keys: [] });
    expect(clean.clips!.some(clip => clip.objectId === 'humanoid')).toBe(true);
    expect(clean.objects.find(object => object.id === actorId)!.rotation).toEqual([0, 45, 0]);
    expect(session.workflowTextMotionHasExistingMotion(clean, nodeId)).toBe(false);
  });

  it('checks the selected shot independently and ignores unused main-composition motion', () => {
    const { project, nodeId } = readyMotion(), sequence = appendShot(createShotSequence(project));
    sequence.shots![0].composition = withoutActorMotion(sequence.shots![0].composition);
    const first = { scope: 'shot' as const, shotId: sequence.shots![0].id }, second = { scope: 'shot' as const, shotId: sequence.shots![1].id };
    expect(session.workflowTextMotionHasExistingMotion(sequence, nodeId, first)).toBe(false);
    expect(session.workflowTextMotionHasExistingMotion(sequence, nodeId, second)).toBe(true);
    expect(session.workflowTextMotionHasExistingMotion(sequence, nodeId, { scope: 'scene' })).toBe(true);
    sequence.shots![1].composition = withoutActorMotion(sequence.shots![1].composition);
    expect(sequence.clips!.some(clip => clip.objectId === actorId)).toBe(true);
    expect(session.workflowTextMotionHasExistingMotion(sequence, nodeId, { scope: 'scene' })).toBe(false);
  });

  it('ignores hidden and missing performers in shots that application skips', () => {
    const { project, nodeId } = readyMotion(), sequence = appendShot(appendShot(createShotSequence(project)));
    sequence.shots![0].composition = withoutActorMotion(sequence.shots![0].composition);
    sequence.shots![1].composition.objects.find(object => object.id === actorId)!.hidden = true;
    sequence.shots![1].composition.clips = sequence.shots![1].composition.clips!.filter(clip => clip.objectId !== actorId);
    sequence.shots![2].composition.objects = sequence.shots![2].composition.objects.filter(object => object.id !== actorId);
    expect(session.workflowTextMotionHasExistingMotion(sequence, nodeId)).toBe(false);
  });

  it('checks the canonical scene from a clean open precomp without including sibling motion in This shot', () => {
    const { project, nodeId } = readyMotion(), sequence = appendShot(createShotSequence(project));
    sequence.shots![0].composition = withoutActorMotion(sequence.shots![0].composition);
    studio.openProject(sequence); studio.openShot(sequence.shots![0].id);
    const draft = studio.get().project;
    expect(session.workflowTextMotionHasExistingMotion(draft, nodeId)).toBe(true);
    expect(session.workflowTextMotionHasExistingMotion(draft, nodeId, { scope: 'shot', shotId: sequence.shots![0].id })).toBe(false);
  });

  it('retains target validation instead of offering replacement for an unavailable shot or humanoid', () => {
    const { project, nodeId } = readyMotion(), sequence = createShotSequence(project);
    expect(() => session.workflowTextMotionHasExistingMotion(sequence, nodeId, { scope: 'shot', shotId: 'deleted-shot' })).toThrow('Choose an available shot');
    sequence.shots![0].composition.objects.find(object => object.id === actorId)!.hidden = true;
    expect(() => session.workflowTextMotionHasExistingMotion(sequence, nodeId, { scope: 'shot', shotId: sequence.shots![0].id })).toThrow('visible in the selected shot');
    expect(() => session.workflowTextMotionHasExistingMotion(sequence, nodeId)).toThrow('appears in at least one shot');
  });
});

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
      expect(shot.composition.duration).toBe(original.composition.duration);
      expect(shot.composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ objectId: actorId, start: shot.sourceStart, duration: 1, sourceStart: index, sourceEnd: index + 1, name: 'Walk' }]);
      expect(shot.composition.clips!.filter(clip => clip.objectId !== actorId)).toEqual(original.composition.clips!.filter(clip => clip.objectId !== actorId));
      expect(shot.composition.camera).toEqual(original.composition.camera);
      expect(shot.composition.objects).toEqual(original.composition.objects);
    }
    for (const key of ['objects', 'tracks', 'clips', 'velocities', 'camera', 'environment', 'workflow'] as const) expect(applied[key]).toEqual(initial[key]);
    expect(rotation(applied, .5)).toBeCloseTo(1);
    expect(rotation(applied, 1.5)).toBeCloseTo(3);
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(initial);
    studio.redo(); expect(studio.get().project).toEqual(applied);
  });

  it('applies across the full edit from an open precomp and keeps global motion undoable', () => {
    const { project, nodeId } = readyMotion(10), sequence = appendShot(createShotSequence(project));
    studio.openProject(sequence); studio.openShot(sequence.shots![1].id);
    const initial = studio.get().project, id = session.applyWorkflowTextMotion(nodeId), draft = studio.get().project;
    expect(draft.clips!.find(clip => clip.id === id)).toMatchObject({ objectId: actorId, start: 0, duration: 5, sourceStart: 5, sourceEnd: 10 });
    const document = studio.projectDocument();
    expect(studio.get().editingShotId).toBe(sequence.shots![1].id);
    expect(document.shots![0].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ duration: 5, start: 0, sourceStart: 0, sourceEnd: 5, name: 'Walk' }]);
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
    expect(applied.shots![2].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ name: 'Walk', start: 0, duration: 5 }]);
    expect(rotation(applied, 11)).toBe(20);
  });

  it('retains late source windows without offsetting a shared motion beyond source bounds', () => {
    const { project, nodeId } = readyMotion(10);
    const source = createShotSequence({ ...project, duration: 60 });
    studio.openProject(trimShot(source, source.shots![0].id, 55, 56));
    session.applyWorkflowTextMotion(nodeId);
    const applied = studio.get().project;
    expect(applied.duration).toBe(1);
    expect(applied.shots![0]).toMatchObject({ sourceStart: 55, sourceEnd: 56, duration: 1, composition: { duration: 60 } });
    expect(applied.shots![0].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ start: 55, duration: 1, sourceStart: 0, sourceEnd: 1 }]);
    expect(rotation(applied, .5)).toBeCloseTo(1);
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

  it('captures the shot at the playhead or open precomp, and uses the scene when there is no edit', () => {
    const { project } = readyMotion(), sequence = appendShot(createShotSequence(project));
    const editor = { project: sequence, time: 5, editingShotId: null, motionApplyScope: 'shot' as const };
    expect(session.resolveMotionApplicationTarget(editor)).toEqual({ scope: 'shot', shotId: sequence.shots![1].id });
    expect(session.resolveMotionApplicationTarget({ ...editor, motionApplyScope: 'scene' })).toEqual({ scope: 'scene' });
    expect(session.resolveMotionApplicationTarget({ ...editor, project })).toEqual({ scope: 'scene' });
    studio.openProject(sequence); studio.openShot(sequence.shots![1].id); studio.seek(0);
    expect(session.resolveMotionApplicationTarget({ ...studio.get(), motionApplyScope: 'shot' })).toEqual({ scope: 'shot', shotId: sequence.shots![1].id });
  });

  it('applies only to a captured shot after the playhead moves, retaining the cached output and one undo step', () => {
    const { project, nodeId } = readyMotion(10), sequence = appendShot(createShotSequence(project));
    studio.openProject(sequence);
    const target = session.resolveMotionApplicationTarget({ ...studio.get(), motionApplyScope: 'shot' });
    studio.seek(6);
    const before = studio.get().project, fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const id = session.applyWorkflowTextMotion(nodeId, target), applied = studio.get().project;
    expect(applied.shots![0].composition.clips!.find(clip => clip.id === id)).toMatchObject({ objectId: actorId, sourceStart: 0, sourceEnd: 5, duration: 5 });
    expect(applied.shots![1]).toEqual(before.shots![1]);
    expect(applied.workflow).toEqual(before.workflow);
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(before);
    studio.redo(); expect(studio.get().project).toEqual(applied);
    session.applyWorkflowTextMotion(nodeId, { scope: 'scene' });
    expect(rotation(studio.get().project, 6)).toBeCloseTo(12);
    expect(studio.get().project.workflow).toEqual(before.workflow);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('applies only to the open precomp and persists that isolated change without touching siblings', () => {
    const { project, nodeId } = readyMotion(3), sequence = appendShot(createShotSequence(project));
    studio.openProject(sequence); studio.openShot(sequence.shots![1].id);
    const initial = studio.get().project, target = session.resolveMotionApplicationTarget({ ...studio.get(), motionApplyScope: 'shot' });
    session.applyWorkflowTextMotion(nodeId, target);
    const document = studio.projectDocument();
    expect(document.shots![0]).toEqual(sequence.shots![0]);
    expect(document.shots![1].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ name: 'Walk', start: 0, duration: 3 }]);
    expect(rotation(document, 6.5)).toBeCloseTo(10);
    studio.persistNow(); expect(parseProject(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1])).toEqual(document);
    studio.undo(); expect(studio.get().project).toEqual(initial); expect(studio.projectDocument()).toEqual(sequence);
    studio.redo(); expect(studio.projectDocument()).toEqual(document);
  });

  it('starts individual shot motion at a late visible source window without extending its source or edit', () => {
    const { project, nodeId } = readyMotion(10), sequence = createShotSequence({ ...project, duration: 60 });
    const source = trimShot(sequence, sequence.shots![0].id, 55, 60);
    studio.openProject(source);
    session.applyWorkflowTextMotion(nodeId, { scope: 'shot', shotId: source.shots![0].id });
    const applied = studio.get().project;
    expect(applied.duration).toBe(5);
    expect(applied.shots![0]).toMatchObject({ sourceStart: 55, sourceEnd: 60, duration: 5, composition: { duration: 60 } });
    expect(applied.shots![0].composition.clips!.filter(clip => clip.objectId === actorId)).toMatchObject([{ start: 55, duration: 5, sourceStart: 0, sourceEnd: 5 }]);
    expect(rotation(applied, 2)).toBeCloseTo(4);
  });

  it.each(['missing', 'hidden', 'deleted'] as const)('rejects an unavailable individual target (%s) before preparation or application', kind => {
    const { project, nodeId } = readyMotion(), sequence = appendShot(createShotSequence(project));
    const target = { scope: 'shot' as const, shotId: sequence.shots![1].id };
    if (kind === 'deleted') { target.shotId = 'deleted-shot'; }
    else {
      const source = sequence.shots![1].composition;
      if (kind === 'hidden') {
        source.objects = source.objects.map(object => object.id === actorId ? { ...object, hidden: true } : object);
        source.clips = source.clips?.filter(clip => clip.objectId !== actorId);
      }
      else {
        source.objects = source.objects.filter(object => object.id !== actorId);
        source.tracks = source.tracks.filter(track => track.objectId !== actorId);
        source.clips = source.clips?.filter(clip => clip.objectId !== actorId);
        source.velocities = source.velocities?.filter(track => track.objectId !== actorId);
      }
    }
    studio.openProject(sequence); const before = studio.get(), fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect(() => session.workflowTextMotionTargets(before.project, nodeId, target)).toThrow(kind === 'deleted' ? 'Choose an available shot' : 'visible in the selected shot');
    expect(() => session.applyWorkflowTextMotion(nodeId, target)).toThrow();
    expect(studio.get()).toBe(before); expect(fetch).not.toHaveBeenCalled();
  });

  it('maps independent appended and reordered shots onto one continuous edit-time performance', () => {
    const { project, nodeId } = readyMotion(10);
    let sequence = appendShot(createShotSequence(project));
    sequence = trimShot(sequence, sequence.shots![0].id, 3, 5);
    sequence = trimShot(sequence, sequence.shots![1].id, 0, 3);
    sequence = moveShot(sequence, sequence.shots![1].id, -1);
    studio.openProject(sequence); session.applyWorkflowTextMotion(nodeId, { scope: 'scene' });
    const applied = studio.get().project;
    expect(applied.shots!.map(shot => [shot.sourceStart, shot.sourceEnd])).toEqual([[0, 3], [3, 5]]);
    for (const time of [.5, 2.5, 3, 3.5, 4.5]) expect(rotation(applied, time)).toBeCloseTo(time * 2);
    const sources = applied.shots!.map(shot => shot.composition.clips!.find(clip => clip.objectId === actorId)!);
    expect(sources.map(clip => [clip.sourceStart, clip.sourceEnd])).toEqual([[0, 3], [3, 5]]);
  });

  it('holds the exact final pose in and after the shot where motion ends instead of restarting', () => {
    const { project, nodeId } = readyMotion(7), sequence = appendShot(appendShot(createShotSequence(project)));
    studio.openProject(sequence); session.applyWorkflowTextMotion(nodeId, { scope: 'scene' });
    const applied = studio.get().project;
    for (const time of [7, 9.5, 10, 12.5, 15]) expect(rotation(applied, time)).toBeCloseTo(20);
    expect(rotation(applied, 6)).toBeCloseTo(120 / 7);
    expect(applied.shots![2].composition.clips!.filter(clip => clip.objectId === actorId)).toHaveLength(1);
    expect(applied.shots![2].composition.clips!.find(clip => clip.objectId === actorId)!.tracks[0].keys).toHaveLength(1);
  });

  it('preserves a trimmed motion range and its velocity timing, including the exact held endpoint', () => {
    const { project, nodeId } = readyMotion(3);
    const motion = { ...animation('Retimed', 10), range: { start: 2, end: 8, duration: 3 },
      velocityKeys: [{ id: 'slow', time: 0, speed: 0 }, { id: 'fast', time: 10, speed: 2 }] };
    project.workflow!.nodes.find(node => node.id === nodeId)!.revisions[0].outputs = [{ portId: 'motion', type: 'motion', animation: motion }];
    const sequence = appendShot(createShotSequence(project));
    studio.openProject(sequence); session.applyWorkflowTextMotion(nodeId, { scope: 'scene' });
    const applied = studio.get().project;
    expect(rotation(applied, 1.5)).toBeCloseTo(5);
    for (const time of [3, 4, 5, 7.5, 10]) expect(rotation(applied, time)).toBeCloseTo(12.8);
    expect(applied.workflow).toEqual(project.workflow);
  });

  it('uses the shared scope preference without invalidating the prepared motion or adding an undo entry', () => {
    const { project, nodeId } = readyMotion(10), sequence = appendShot(createShotSequence(project));
    studio.openProject(sequence); studio.seek(6);
    const before = studio.get().project;
    studio.setMotionApplyScope('shot');
    expect(studio.get().project).toBe(before); expect(studio.get().undoCount).toBe(0);
    session.applyWorkflowTextMotion(nodeId);
    expect(studio.get().project.shots![0]).toEqual(before.shots![0]);
    expect(rotation(studio.get().project, 6)).toBeCloseTo(2);
    studio.setMotionApplyScope('scene');
    expect(studio.get().project.workflow).toEqual(before.workflow); expect(studio.get().undoCount).toBe(1);
    session.applyWorkflowTextMotion(nodeId);
    expect(rotation(studio.get().project, 6)).toBeCloseTo(12);
    expect(studio.get().project.workflow).toEqual(before.workflow);
  });
});
