import { describe, expect, it } from 'vitest';
import { CAMERA_ID, HUMANOID_ID, makeCamera, makeObject, makeProject, putKey, type Project } from '../src/core/project';
import { cameraPoseAt } from '../src/core/cameraPose';
import { projectPreview } from '../src/core/projectPreview';
import { createSceneSampler } from '../src/core/sceneSampler';
import { appendShot, createShotSequence, replaceShotComposition, trimShot } from '../src/core/shots';
import { importedScene, portableScene, sceneAssetReferences } from '../src/core/sceneFile';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';
import { sceneSignature } from '../src/core/proposals';
import { compositionSnapshot } from '../src/core/cameraTakes';
import { workflowSceneSnapshot } from '../src/core/workflowSession';

function sequence(): Project {
  let project: Project = { ...makeProject(), camera: makeCamera() };
  project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 5, [5, 0, 0], 'linear');
  project = putKey(putKey(project, 'model', 'position', 0, [0, 1, 5], 'linear', undefined, CAMERA_ID), 'model', 'position', 5, [5, 1, 5], 'linear', undefined, CAMERA_ID);
  project = createShotSequence(project);
  project = trimShot(project, project.shots![0].id, 1, 2);
  project = appendShot(project);
  const shot = project.shots![1], source = structuredClone(shot.composition);
  source.tracks = [];
  source.camera!.position = [40, 2, 8]; source.objects[0].position = [20, 0, 0];
  source.camera!.lens!.focalLength = 85;
  source.objects[0].pose = { head: [0, 90, 0] };
  project = replaceShotComposition(project, shot.id, source);
  return trimShot(project, shot.id, 2, 3);
}

describe('shot sequence rendering and portability', () => {
  it('never resumes provider jobs retained inside a portable shot composition', () => {
    const project = sequence(), source = project.shots![1].composition;
    const request = { name: 'Office', prompt: 'Office', quality: 'standard' as const };
    source.sceneKnowledge = { ...makeSceneKnowledge(), run: { id: 'old-job', signature: '', request,
      job: { ...request, id: 'old-job', projectId: project.id, status: 'running', createdAt: '', operationId: 'provider-operation' } } };
    expect(portableScene(project).shots![1].composition.sceneKnowledge?.run).toBeUndefined();
    expect(source.sceneKnowledge.run?.job?.operationId).toBe('provider-operation');
  });
  it('uses the exact same trimmed source window for cameras, compiled poses and preview snapshots', () => {
    const project = sequence(), sample = createSceneSampler(project);
    for (const time of [0, .5, 1 - 1 / 30]) {
      expect(cameraPoseAt(project, time)!.position[0]).toBeCloseTo(1 + time);
      expect(sample(time)('model', 'position', HUMANOID_ID)[0]).toBeCloseTo(1 + time);
      expect(projectPreview(project, time).objects[0].position[0]).toBeCloseTo(1 + time);
    }
    for (const time of [1, 1 + 1 / 30, 1.5, 2]) {
      expect(cameraPoseAt(project, time)!.position).toEqual([40, 2, 8]);
      expect(cameraPoseAt(project, time)!.lens!.focalLength).toBe(85);
      expect(sample(time)('model', 'position', HUMANOID_ID)).toEqual([20, 0, 0]);
      expect(sample(time)('head', 'rotation', HUMANOID_ID)).toEqual([0, 90, 0]);
      expect(projectPreview(project, time)).toMatchObject({ camera: { position: [40, 2, 8] }, poses: { [HUMANOID_ID]: { head: [0, 90, 0] } } });
    }
  });

  it('includes assets used only inside a shot and rebinds precomp identity on import', () => {
    const project = sequence(), second = project.shots![1].composition;
    second.objects.push({ ...makeObject('box'), id: 'shot-only-prop', modelAssetId: 'shot-model', referenceAssetIds: ['shot-reference'] });
    second.objects[0].appearance = { preset: 'mannequin', textureAssetId: 'shot-texture' };
    expect(sceneAssetReferences(project)).toEqual(expect.arrayContaining([
      { id: 'shot-model', role: 'model' }, { id: 'shot-reference', role: 'reference' }, { id: 'shot-texture', role: 'texture' },
    ]));
    const imported = importedScene(project);
    expect(imported.id).not.toBe(project.id);
    expect(imported.shots!.every(shot => shot.composition.id === imported.id)).toBe(true);
    expect(sceneAssetReferences(imported)).toEqual(sceneAssetReferences(project));
    expect(compositionSnapshot(project)).not.toHaveProperty('shots');
    expect(workflowSceneSnapshot(project).shots).toEqual(project.shots);
  });

  it('invalidates a guide when a shot composition changes and ignores a shot display name', () => {
    const project = sequence(), before = sceneSignature(project), changed = structuredClone(project);
    changed.shots![1].composition.camera!.position[0] = 99;
    expect(sceneSignature(changed)).not.toBe(before);
    const renamed = structuredClone(project); renamed.shots![0].name = 'Opening';
    expect(sceneSignature(renamed)).toBe(before);
  });
});
