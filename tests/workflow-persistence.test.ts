import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { FileStore } from '../server/storage';
import { createApp } from '../server/app';
import { exportSceneFile, importSceneFile } from '../server/sceneFiles';
import { createCameraTake } from '../src/core/cameraTakes';
import { cameraTake } from '../src/core/phoneMotion';
import { CAMERA_ID, makeCamera, makeProject, parseProject, validateProject, type Project } from '../src/core/project';
import { importedScene, portableScene, sceneAssetReferences } from '../src/core/sceneFile';
import { addWorkflowNode, completeWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, deleteWorkflowNode, updateWorkflowNode, type WorkflowOutput, type WorkflowSceneSnapshot } from '../src/core/workflow';
import { mockProviders } from './fixtures/providers';
import { seedSceneKnowledge } from '../src/core/sceneKnowledge';

describe('portable workflow assets and project identity', () => {
  let directory: string, source: FileStore, target: FileStore;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'immersift-workflow-files-'));
    source = new FileStore(path.join(directory, 'source')); target = new FileStore(path.join(directory, 'target'));
    await source.init(); await target.init();
  });
  afterEach(async () => { const resolved = path.resolve(directory); if (resolved.startsWith(path.join(os.tmpdir(), 'immersift-workflow-files-'))) await rm(resolved, { recursive: true, force: true }); });

  async function asset(name: string, role: Parameters<FileStore['asset']>[2], mimeType = 'video/mp4') {
    return (await source.asset(Buffer.from(`workflow-test-${name}`), mimeType, role)).id;
  }
  async function fixture() {
    const ids = {
      environment: await asset('historical-environment', 'environment-mesh', 'model/gltf-binary'),
      character: await asset('historical-character', 'character', 'model/gltf-binary'),
      texture: await asset('historical-texture', 'texture', 'image/png'),
      thumbnail: await asset('take-thumbnail', 'reference', 'image/png'),
      firstAppearance: await asset('first-appearance', 'reference', 'image/png'),
      secondAppearance: await asset('second-appearance', 'reference', 'image/png'),
      reference: await asset('saved-reference', 'guide'),
      firstVideo: await asset('first-result', 'output'),
      secondVideo: await asset('second-result', 'output'),
    };
    const project: Project = { ...makeProject(), camera: makeCamera() };
    const original: WorkflowSceneSnapshot = { ...structuredClone(project),
      objects: project.objects.map(object => ({ ...object, modelAssetId: ids.character, appearance: { preset: 'mannequin', textureAssetId: ids.texture }, referenceAssetIds: [ids.firstAppearance] })),
      environment: { assetId: ids.environment, meshAssetId: ids.environment, format: 'glb', renderMode: 'mesh', name: 'Original park',
        position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
        provenance: { name: 'Original park', prompt: '', model: 'imported-glb', quality: 'standard', source: 'imported' } } };
    original.sceneKnowledge = seedSceneKnowledge();
    original.sceneKnowledge.run = { id: 'historical-world', signature: 'saved-world', request: { name: 'Original park', prompt: 'A park', quality: 'standard' },
      job: { id: 'historical-world', projectId: project.id, status: 'completed', createdAt: new Date().toISOString(), name: 'Original park', prompt: 'A park', quality: 'standard', environment: original.environment } };
    const trajectory = cameraTake(Array.from({ length: 31 }, (_, frame) => ({ time: frame / 30, position: [frame / 30, 1.6, 3], quaternion: [0, 0, 0, 1] })));
    const take = { ...createCameraTake(project, trajectory, { source: 'phone', cameraId: CAMERA_ID }), thumbnailAssetId: ids.thumbnail, referenceAssetIds: [ids.reference] };
    const scene = createWorkflowNode('scene', { projectSnapshot: original }), camera = createWorkflowNode('camera-take', { takeId: take.id });
    const reference = createWorkflowNode('reference-render', { duration: 5 });
    const generation = createWorkflowNode('ai-generation', { prompt: 'First look', appearanceAssetIds: [ids.firstAppearance], duration: 5 });
    const output = createWorkflowNode('output');
    let graph = createWorkflow();
    for (const node of [scene, camera, reference, generation, output]) graph = addWorkflowNode(graph, node);
    for (const edge of [
      { fromNodeId: scene.id, fromPortId: 'scene', toNodeId: reference.id, toPortId: 'scene' },
      { fromNodeId: camera.id, fromPortId: 'trajectory', toNodeId: reference.id, toPortId: 'camera' },
      { fromNodeId: reference.id, fromPortId: 'video', toNodeId: generation.id, toPortId: 'reference' },
      { fromNodeId: reference.id, fromPortId: 'video', toNodeId: output.id, toPortId: 'reference' },
      { fromNodeId: generation.id, fromPortId: 'video', toNodeId: output.id, toPortId: 'generated' },
    ]) graph = connectWorkflow(graph, edge);
    graph = completeWorkflowNode(graph, scene.id, [{ portId: 'scene', type: 'scene', sceneId: project.id, projectSnapshot: original }], { projectSnapshot: original });
    graph = completeWorkflowNode(graph, camera.id, [{ portId: 'trajectory', type: 'camera-trajectory', takeId: take.id }]);
    graph = completeWorkflowNode(graph, reference.id, [{ portId: 'video', type: 'reference-video', assetId: ids.reference, format: 'mp4', duration: 5 },
      { portId: 'metadata', type: 'render-metadata', metadata: { fps: 30, aspectRatio: '16:9' } }], { projectSnapshot: original });
    const generated = (id: string): WorkflowOutput[] => [{ portId: 'video', type: 'generated-video', assetId: id, format: 'mp4', duration: 5 },
      { portId: 'metadata', type: 'generation-metadata', metadata: { referenceAssetId: ids.reference } }];
    graph = completeWorkflowNode(graph, generation.id, generated(ids.firstVideo), { projectSnapshot: original });
    graph = updateWorkflowNode(graph, generation.id, { prompt: 'Second look', appearanceAssetIds: [ids.secondAppearance] });
    graph = completeWorkflowNode(graph, generation.id, generated(ids.secondVideo), { projectSnapshot: original });
    graph = completeWorkflowNode(graph, output.id, [{ portId: 'comparison', type: 'comparison', referenceAssetId: ids.reference,
      outputAssetIds: [ids.firstVideo, ids.secondVideo], selectedAssetId: ids.secondVideo }]);
    return { project: validateProject({ ...project, objects: [], cameraTakes: [take], selectedCameraTakeId: take.id, workflow: graph }), ids, scene, camera, reference, generation, output, original };
  }

  it('packages frozen scenes, appearance inputs and every completed result after source nodes are deleted', async () => {
    const test = await fixture();
    let graph = test.project.workflow!;
    for (const node of [test.scene, test.camera, test.reference]) graph = deleteWorkflowNode(graph, node.id, true);
    const project = { ...test.project, workflow: graph };
    const refs = new Map(sceneAssetReferences(project).map(ref => [ref.id, ref.role]));
    expect(refs).toEqual(new Map([
      [test.ids.environment, 'environment-mesh'], [test.ids.character, 'character'], [test.ids.texture, 'texture'],
      [test.ids.thumbnail, 'reference'], [test.ids.firstAppearance, 'reference'], [test.ids.secondAppearance, 'reference'],
      [test.ids.reference, 'guide'], [test.ids.firstVideo, 'output'], [test.ids.secondVideo, 'output'],
    ]));
    await expect(source.references(project)).resolves.toBeUndefined();
    const exported = await exportSceneFile(source, project), bytes = await readFile(exported.file);
    await unlink(exported.file);
    const restored = await importSceneFile(target, bytes);
    expect(restored.id).not.toBe(project.id);
    expect(restored.cameraTakes![0].projectId).toBe(restored.id);
    expect(restored.workflow!.nodes.find(node => node.id === test.generation.id)!.revisions).toHaveLength(2);
    expect(sceneAssetReferences(restored)).toEqual(sceneAssetReferences(project));
    for (const [id, role] of refs) {
      expect(await target.requireAsset(id, role)).toMatchObject({ id, role });
      expect(await readFile(target.file('assets', id, 'bin'))).toEqual(await readFile(source.file('assets', id, 'bin')));
    }
    expect(validateProject(restored)).toEqual(restored);
  });

  it('rebinds all frozen scene identities and takes on import while clearing provider execution', async () => {
    const test = await fixture(), project = structuredClone(test.project);
    const generation = project.workflow!.nodes.find(node => node.id === test.generation.id)!;
    generation.status = 'running'; generation.jobId = 'workspace-paid-job';
    project.workflow!.nodes.find(node => node.id === test.output.id)!.status = 'stale';
    generation.execution = { jobId: 'workspace-paid-job', kind: 'generation', configRevision: generation.configRevision,
      inputRevisionIds: Object.values(generation.revisions.at(-1)!.inputRevisionIds).flat(), startedAt: new Date().toISOString(), projectSnapshot: test.original };
    const imported = importedScene(validateProject(project));
    expect(imported.id).not.toBe(project.id);
    expect(imported.workflow!.id).not.toBe(project.workflow!.id);
    expect(imported.cameraTakes![0].projectId).toBe(imported.id);
    const importedGeneration = imported.workflow!.nodes.find(node => node.id === generation.id)!;
    expect(importedGeneration.execution).toBeUndefined();
    expect(importedGeneration.jobId).toBeUndefined();
    expect(importedGeneration.status).toBe('stale');
    for (const node of imported.workflow!.nodes) {
      if (node.type === 'scene') expect(node.config.projectSnapshot!.id).toBe(imported.id);
      for (const revision of node.revisions) {
        if (revision.projectSnapshot) expect(revision.projectSnapshot.id).toBe(imported.id);
        if ('projectSnapshot' in revision.config && revision.config.projectSnapshot) expect(revision.config.projectSnapshot.id).toBe(imported.id);
        for (const output of [...revision.outputs, ...Object.values(revision.inputOutputs ?? {}).flat()]) if (output.type === 'scene') {
          expect(output.sceneId).toBe(imported.id); expect(output.projectSnapshot!.id).toBe(imported.id);
        }
      }
    }
    expect(parseProject(JSON.stringify(imported))).toEqual(JSON.parse(JSON.stringify(imported)));
    expect(portableScene(project).id).toBe(project.id);
    expect(project.workflow!.nodes.find(node => node.id === generation.id)!.execution!.jobId).toBe('workspace-paid-job');
  });

  it('saves graph revisions and takes through the real project API and rejects missing historical media', async () => {
    const test = await fixture(), { app } = await createApp({ dataDir: source.root, providers: mockProviders });
    await request(app).put(`/api/projects/${test.project.id}`).send(test.project).expect(200);
    const restored = (await request(app).get(`/api/projects/${test.project.id}`).expect(200)).body as Project;
    expect(restored.workflow).toEqual(JSON.parse(JSON.stringify(test.project.workflow)));
    expect(restored.cameraTakes).toEqual(JSON.parse(JSON.stringify(test.project.cameraTakes)));
    await source.remove('assets', test.ids.firstVideo);
    const rejected = await request(app).put(`/api/projects/${test.project.id}`).send({ ...test.project, name: 'Rejected edit' }).expect(404);
    expect(rejected.body.error.message).toContain('could not be found');
    const stillSaved = (await request(app).get(`/api/projects/${test.project.id}`).expect(200)).body as Project;
    expect(stillSaved.name).toBe(test.project.name);
    expect(stillSaved.workflow!.nodes.find(node => node.id === test.generation.id)!.revisions).toHaveLength(2);
  });

  it('saves and packages branch history beyond the old single-shot 8 MB JSON limit', async () => {
    const video = await asset('large-history-result', 'output');
    const node = createWorkflowNode('ai-generation', { prompt: 'p'.repeat(3900) });
    node.revisions = Array.from({ length: 720 }, (_, index) => ({ id: `saved_revision_${index}`, createdAt: new Date().toISOString(), configRevision: 1, config: structuredClone(node.config), inputRevisionIds: {},
      outputs: [{ portId: 'video', type: 'generated-video' as const, assetId: video, format: 'mp4' as const, duration: 5 }, { portId: 'metadata', type: 'generation-metadata' as const, metadata: { detail: 'a'.repeat(3900), context: 'b'.repeat(3900) } }] }));
    node.activeRevisionId = node.revisions.at(-1)!.id; node.status = 'completed';
    const project = validateProject({ ...makeProject(), workflow: { ...createWorkflow(), nodes: [node] } });
    expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8_000_000);
    const { app } = await createApp({ dataDir: source.root, providers: mockProviders });
    await request(app).put(`/api/projects/${project.id}`).send(project).expect(200);
    const packaged = await exportSceneFile(source, project);
    const reopened = await importSceneFile(target, await readFile(packaged.file));
    expect(reopened.workflow!.nodes[0].revisions).toHaveLength(720);
  }, 30000);
});
