import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeObject, makeProject, parseProject, putKey, type Project } from '../src/core/project';
import { createShotSequence, trimShot } from '../src/core/shots';
import { addWorkflowNode, beginWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, type WorkflowNode } from '../src/core/workflow';
import { insertClip } from '../src/core/clips';
import { preparedMotion } from '../src/core/preparedMotion';
import type { WorkflowServices } from '../src/core/workflowSession';

let studio: typeof import('../src/core/store')['studio'];
let session: typeof import('../src/core/workflowSession');
let ApiError: typeof import('../src/core/api')['ApiError'];
const firstId = 'humanoid', secondId = 'second-actor';

function projectWithMotion(config: Partial<WorkflowNode<'text-to-motion'>['config']> = {}, connectedId?: string): { project: Project; motion: WorkflowNode<'text-to-motion'> } {
  const first = makeObject('humanoid'), second = { ...makeObject('humanoid'), id: secondId, name: 'Second actor', position: [2, 0, 0] as [number, number, number] };
  const motion = createWorkflowNode('text-to-motion', { prompt: 'Walk forward', model: 'fal-ai/hunyuan-motion', ...config });
  let workflow = addWorkflowNode(createWorkflow(), motion);
  if (connectedId) {
    const character = createWorkflowNode('character', { objectId: connectedId });
    workflow = connectWorkflow(addWorkflowNode(workflow, character), { fromNodeId: motion.id, fromPortId: 'motion', toNodeId: character.id, toPortId: 'motion' });
  }
  return { project: { ...makeProject(), objects: [first, second], workflow }, motion };
}

function fakeServices() {
  const motion = vi.fn<WorkflowServices['motion']>(async (project, prompt, duration, id, _signal, objectId) => ({
    id, projectId: project.id, objectId, prompt, duration, model: 'fal-ai/hunyuan-motion', baseSignature: 'motion-source', status: 'completed',
    createdAt: new Date().toISOString(), animation: preparedMotion('walk', duration),
  }));
  const motionJob = vi.fn<WorkflowServices['motionJob']>(async () => { throw new ApiError(404, 'JOB_NOT_FOUND', 'Missing'); });
  const save = vi.fn<WorkflowServices['save']>(async project => project);
  return { motion, motionJob, save };
}

beforeEach(async () => {
  vi.resetModules();
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  studio = (await import('../src/core/store')).studio;
  session = await import('../src/core/workflowSession');
  ApiError = (await import('../src/core/api')).ApiError;
});
afterEach(() => { studio.persistNow(); vi.unstubAllGlobals(); });

describe('Text to Motion character selection', () => {
  it.each([1, 5])('previews selected motion independently of a trimmed shot edit while preserving other source motion (%ss)', async duration => {
    const { project, motion } = projectWithMotion({ objectId: secondId, model: 'prepared-clips', fallbackClipId: 'walk', duration });
    const source = putKey(project, 'model', 'position', 5, [3, 0, 0]);
    const sequence = createShotSequence(source), trimmed = trimShot(sequence, sequence.shots![0].id, 0, 1);
    studio.openProject(trimmed);
    await session.runWorkflowNode(motion.id, { services: fakeServices() });
    const saved = studio.get().project, preview = session.previewWorkflowMotion(saved, motion.id);
    expect(preview.shots).toBeUndefined();
    expect(preview.duration).toBe(5);
    expect(preview.clips?.find(clip => clip.objectId === secondId)?.duration).toBe(duration);
    expect(preview.tracks).toEqual(source.tracks);
    expect(saved.shots).toEqual(trimmed.shots);
  });
  it('uses the selected second actor for generation and preview even when connected to another Character', async () => {
    const { project, motion } = projectWithMotion({ objectId: secondId }, firstId), services = fakeServices();
    const original = insertClip(insertClip(project, preparedMotion('idle', 5), firstId, 0), preparedMotion('idle', 5), secondId, 0);
    studio.openProject(original);
    await session.runWorkflowNode(motion.id, { services });
    expect(services.motion).toHaveBeenCalledOnce();
    expect(services.motion.mock.calls[0][5]).toBe(secondId);
    const saved = studio.get().project, preview = session.previewWorkflowMotion(saved, motion.id);
    expect(preview.clips!.find(clip => clip.objectId === firstId)).toEqual(original.clips!.find(clip => clip.objectId === firstId));
    expect(preview.clips!.find(clip => clip.objectId === secondId)?.name).toContain('Walk');
    expect(preview.clips!.find(clip => clip.objectId === secondId)?.tracks.every(track => track.objectId === secondId)).toBe(true);
    expect(preview.objects).toEqual(saved.objects);
    expect(saved.clips).toEqual(original.clips);
  });

  it.each([undefined, secondId])('keeps legacy fallback to the connected Character or first visible actor (%s)', async connectedId => {
    const { project, motion } = projectWithMotion({}, connectedId), services = fakeServices();
    studio.openProject(project);
    expect(session.workflowMotionCharacterId(project, motion.id)).toBe(connectedId ?? firstId);
    await session.runWorkflowNode(motion.id, { services });
    expect(services.motion.mock.calls[0][5]).toBe(connectedId ?? firstId);
  });

  it.each(['missing', 'hidden', 'box'] as const)('rejects an unavailable explicit target before a paid request (%s)', async kind => {
    const { project, motion } = projectWithMotion({ objectId: secondId }, firstId), services = fakeServices();
    project.objects = kind === 'missing' ? project.objects.filter(object => object.id !== secondId) : project.objects.map(object => object.id !== secondId ? object : kind === 'hidden' ? { ...object, hidden: true } : { ...makeObject('box'), id: secondId });
    studio.openProject(project);
    expect(session.workflowMotionCharacterId(project, motion.id)).toBe(secondId);
    await expect(session.runWorkflowNode(motion.id, { services })).rejects.toThrow('Choose an available humanoid');
    expect(services.motionJob).not.toHaveBeenCalled();
    expect(services.motion).not.toHaveBeenCalled();
  });

  it('requires an available actor when preparing a local clip and revalidates before preview', async () => {
    const { project, motion } = projectWithMotion({ objectId: secondId, model: 'prepared-clips', fallbackClipId: 'walk' }), services = fakeServices();
    studio.openProject(project);
    await session.runWorkflowNode(motion.id, { services });
    const unavailable = { ...studio.get().project, objects: project.objects.filter(object => object.id !== secondId) };
    expect(() => session.previewWorkflowMotion(unavailable, motion.id)).toThrow('Choose an available humanoid');
    studio.openProject({ ...project, objects: [] });
    await expect(session.runWorkflowNode(motion.id, { services })).rejects.toThrow('Choose an available humanoid');
    expect(services.motion).not.toHaveBeenCalled();
    expect(services.motionJob).not.toHaveBeenCalled();
  });

  it('recovers a missing submitted job from its frozen actor setup', async () => {
    const { project, motion } = projectWithMotion({ objectId: secondId }), services = fakeServices();
    const snapshot = session.workflowSceneSnapshot(project);
    project.workflow = beginWorkflowNode(project.workflow!, motion.id, {
      kind: 'motion', jobId: 'saved-motion-job', configRevision: motion.configRevision, inputRevisionIds: [], projectSnapshot: snapshot, startedAt: new Date().toISOString(),
    });
    project.objects = project.objects.map(object => object.id === secondId ? { ...object, hidden: true, position: [8, 0, 0] } : object);
    studio.openProject(parseProject(JSON.stringify(project)));
    await session.runWorkflowNode(motion.id, { services });
    expect(services.motion.mock.calls[0][0].objects.find(object => object.id === secondId)).toMatchObject({ position: [2, 0, 0] });
    expect(services.motion.mock.calls[0][0].objects.find(object => object.id === secondId)?.hidden).not.toBe(true);
    expect(services.motion.mock.calls[0][3]).toBe('saved-motion-job');
    expect(services.motion.mock.calls[0][5]).toBe(secondId);
  });

  it.each([undefined, secondId])('round-trips the optional character selection (%s)', objectId => {
    const { project, motion } = projectWithMotion(objectId ? { objectId } : {});
    const restored = parseProject(JSON.stringify(project)).workflow!.nodes.find(node => node.id === motion.id)!;
    expect(restored.type === 'text-to-motion' && restored.config.objectId).toBe(objectId);
  });
});
