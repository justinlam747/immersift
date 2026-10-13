import type { Asset } from './api';
import type { Environment } from './environment';
import { environmentSourceIds } from './environment';
import { skinSettings } from './humanoidAppearance';
import { uid, type Project } from './project';
import { sceneSignature } from './proposals';

export const MAX_SCENE_FILE_BYTES = 1_000_000_000;
export const MAX_SCENE_JSON_BYTES = 8_000_000;
export const SCENE_FILE_ACCEPT = '.immersift,.json,application/json';
export const sceneFileName = (name: string) => `${name.replace(/[^a-z0-9_-]/gi, '-').slice(0, 120) || 'scene'}.immersift`;

// A portable file also includes provenance, retained outputs and cached media.
export function sceneAssetReferences(project: Project): { id: string; role: Asset['role'] }[] {
  const refs = new Map<string, Asset['role']>();
  function add(id: string | undefined, role: Asset['role']) {
    if (!id) return;
    if (refs.has(id) && refs.get(id) !== role) throw new Error('Invalid conflicting asset roles.');
    refs.set(id, role);
  }
  function environment(value: Environment) {
    add(value.assetId, 'environment'); add(value.colliderAssetId, 'collider');
    add(value.meshAssetId, 'environment-mesh'); add(value.thumbnailAssetId, 'reference');
    environmentSourceIds(value.provenance).forEach(id => add(id, 'reference'));
  }
  for (const object of project.objects) {
    add(object.modelAssetId, object.kind === 'humanoid' ? 'character' : 'model');
    add(skinSettings(object.appearance).textureAssetId, 'texture');
    object.referenceAssetIds.forEach(id => add(id, 'reference'));
  }
  if (project.environment) environment(project.environment);
  add(project.skybox?.assetId, 'skybox');
  for (const source of project.sceneKnowledge?.sources ?? []) {
    add(source.assetId, source.kind === 'video' ? 'scene-video' : 'reference');
    source.frames?.forEach(frame => add(frame.assetId, 'reference'));
  }
  const run = project.sceneKnowledge?.run;
  if (run) {
    environmentSourceIds(run.request).forEach(id => add(id, 'reference'));
    if (run.job?.environment) environment(run.job.environment);
  }
  const generation = project.generation;
  if (generation) {
    add(generation.guideAssetId, 'guide'); add(generation.outputGuideAssetId, 'guide');
    add(generation.outputAssetId, 'output'); add(generation.baselineAssetId, 'reference');
    for (const ids of [generation.imageAssetIds, generation.referenceAssetIds, generation.uploadedImageAssetIds,
      generation.dismissedImageAssetIds, generation.excludedReferenceAssetIds, generation.imageRequest?.referenceAssetIds]) {
      ids?.forEach(id => add(id, 'reference'));
    }
    add(generation.imageRequest?.guideAssetId, 'guide');
    for (const [id, guide] of Object.entries(generation.imageSources ?? {})) { add(id, 'reference'); add(guide, 'guide'); }
    for (const [first, last] of Object.entries(generation.imagePairs ?? {})) { add(first, 'reference'); add(last, 'reference'); }
  }
  return [...refs].map(([id, role]) => ({ id, role }));
}

export function portableScene(project: Project): Project {
  const copy = structuredClone(project);
  // Provider jobs belong to the original workspace; a file never resumes them.
  if (copy.generation) { delete copy.generation.jobId; delete copy.generation.imageRequest; }
  const run = copy.sceneKnowledge?.run;
  if (run) {
    if (run.job?.status !== 'completed') delete copy.sceneKnowledge!.run;
    else { delete run.job.operationId; delete run.job.assets; }
  }
  return copy;
}

export function importedScene(project: Project): Project {
  const copy = portableScene(project);
  const current = copy.generation?.sourceSignature === sceneSignature(copy);
  copy.id = uid();
  if (copy.sceneKnowledge?.run?.job) copy.sceneKnowledge.run.job.projectId = copy.id;
  if (current && copy.generation) copy.generation.sourceSignature = sceneSignature(copy);
  return copy;
}
