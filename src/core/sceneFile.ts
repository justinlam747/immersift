import type { Asset } from './api';
import type { Environment } from './environment';
import { environmentSourceIds } from './environment';
import { skinSettings } from './humanoidAppearance';
import { uid, type Project } from './project';
import { sceneSignature } from './proposals';
import type { WorkflowOutput, WorkflowSceneSnapshot } from './workflow';

export const MAX_SCENE_FILE_BYTES = 1_000_000_000;
// Canonical motion and frozen branch revisions can exceed the old single-shot limit.
export const MAX_SCENE_JSON_BYTES = 64_000_000;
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
    add(value.assetId, value.format === 'glb' ? 'environment-mesh' : 'environment'); add(value.colliderAssetId, 'collider');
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
  for (const take of project.cameraTakes ?? []) {
    add(take.thumbnailAssetId, 'reference'); take.referenceAssetIds?.forEach(id => add(id, 'guide'));
    snapshot(take.composition?.project);
  }
  for (const shot of project.shots ?? []) snapshot(shot.composition);
  function snapshot(value?: WorkflowSceneSnapshot) { if (value) sceneAssetReferences(value).forEach(ref => add(ref.id, ref.role)); }
  function output(value: WorkflowOutput) {
    if (value.type === 'reference-context') value.references.forEach(reference => reference.assetIds.forEach(id => add(id, 'reference')));
    if (value.type === 'reference-video') add(value.assetId, 'guide');
    else if (value.type === 'generated-video') add(value.assetId, 'output');
    else if (value.type === 'video-sequence') value.clips.forEach(clip => add(clip.assetId, 'output'));
    else if (value.type === 'object') add(value.modelAssetId, 'model');
    else if (value.type === 'scene') snapshot(value.projectSnapshot);
    else if (value.type === 'comparison') { add(value.referenceAssetId, 'guide'); value.outputAssetIds.forEach(id => add(id, 'output')); }
    else if (value.type === 'generation-metadata' && typeof value.metadata.referenceAssetId === 'string') add(value.metadata.referenceAssetId, 'guide');
  }
  for (const node of project.workflow?.nodes ?? []) {
    if (node.type === 'take') add(node.config.firstFrameAssetId, 'reference');
    if (node.type === 'generated') add(node.config.assetId, 'output');
    if (node.type === 'object') { add(node.config.sourceAssetId, 'reference'); add(node.config.modelAssetId, 'model'); }
    if (node.type === 'reference') node.config.assetIds.forEach(id => add(id, 'reference'));
    if (node.type === 'video-to-motion') add(node.config.videoAssetId, 'scene-video');
    if (node.type === 'scene' || node.type === 'splat-reference') snapshot(node.config.projectSnapshot);
    if (node.type === 'ai-generation') node.config.appearanceAssetIds.forEach(id => add(id, 'reference'));
    snapshot(node.execution?.projectSnapshot);
    add(node.execution?.guideAssetId, 'guide');
    for (const revision of node.revisions) {
      revision.outputs.forEach(output); Object.values(revision.inputOutputs ?? {}).flat().forEach(output);
      snapshot(revision.projectSnapshot);
      if ('projectSnapshot' in revision.config) snapshot(revision.config.projectSnapshot);
      if ('appearanceAssetIds' in revision.config) revision.config.appearanceAssetIds.forEach(id => add(id, 'reference'));
      if ('assetIds' in revision.config) revision.config.assetIds.forEach(id => add(id, 'reference'));
      if ('videoAssetId' in revision.config) add(revision.config.videoAssetId, 'scene-video');
      if ('firstFrameAssetId' in revision.config) add(revision.config.firstFrameAssetId, 'reference');
      if ('sourceAssetId' in revision.config) add(revision.config.sourceAssetId, 'reference');
      if ('modelAssetId' in revision.config) add(revision.config.modelAssetId, 'model');
    }
  }
  return [...refs].map(([id, role]) => ({ id, role }));
}

export function portableScene(project: Project): Project {
  const copy = structuredClone(project);
  const cleanSnapshot = (source?: WorkflowSceneSnapshot) => {
    if (!source) return;
    const run = source.sceneKnowledge?.run;
    if (run) {
      if (run.job?.status !== 'completed') delete source.sceneKnowledge!.run;
      else { delete run.job.operationId; delete run.job.assets; }
    }
    source.shots?.forEach(shot => cleanSnapshot(shot.composition));
  };
  const cleanOutput = (output: WorkflowOutput) => { if (output.type === 'scene') cleanSnapshot(output.projectSnapshot); };
  // Provider jobs belong to the original workspace; a file never resumes them.
  if (copy.generation) { delete copy.generation.jobId; delete copy.generation.imageRequest; }
  for (const node of copy.workflow?.nodes ?? []) {
    delete node.jobId; delete node.execution;
    if (node.status === 'running') { node.status = node.revisions.length ? 'stale' : 'pending'; delete node.error; }
    if ('projectSnapshot' in node.config) cleanSnapshot(node.config.projectSnapshot);
    for (const revision of node.revisions) {
      cleanSnapshot(revision.projectSnapshot);
      if ('projectSnapshot' in revision.config) cleanSnapshot(revision.config.projectSnapshot);
      revision.outputs.forEach(cleanOutput);
      Object.values(revision.inputOutputs ?? {}).flat().forEach(cleanOutput);
    }
  }
  cleanSnapshot(copy);
  copy.cameraTakes?.forEach(take => cleanSnapshot(take.composition?.project));
  return copy;
}

export function importedScene(project: Project): Project {
  const copy = portableScene(project);
  const current = copy.generation?.sourceSignature === sceneSignature(copy);
  copy.id = uid();
  const rebindSnapshot = (value?: WorkflowSceneSnapshot) => { if (value) { value.id = copy.id; if (value.sceneKnowledge?.run?.job) value.sceneKnowledge.run.job.projectId = copy.id; value.shots?.forEach(shot => rebindSnapshot(shot.composition)); } };
  copy.cameraTakes?.forEach(take => { take.projectId = copy.id; rebindSnapshot(take.composition?.project); });
  copy.shots?.forEach(shot => rebindSnapshot(shot.composition));
  if (copy.workflow) {
    copy.workflow.id = uid();
    const rebindOutput = (output: WorkflowOutput) => { if (output.type === 'scene') { output.sceneId = copy.id; rebindSnapshot(output.projectSnapshot); } };
    for (const node of copy.workflow.nodes) {
      if (node.type === 'scene' || node.type === 'splat-reference') { rebindSnapshot(node.config.projectSnapshot); if (node.config.projectSnapshot) node.config.sceneSignature = sceneSignature(node.config.projectSnapshot); }
      for (const revision of node.revisions) {
        rebindSnapshot(revision.projectSnapshot); revision.outputs.forEach(rebindOutput); Object.values(revision.inputOutputs ?? {}).flat().forEach(rebindOutput);
        if ('projectSnapshot' in revision.config) {
          rebindSnapshot(revision.config.projectSnapshot);
          if (revision.config.projectSnapshot) revision.config.sceneSignature = sceneSignature(revision.config.projectSnapshot);
        }
      }
    }
  }
  if (copy.sceneKnowledge?.run?.job) copy.sceneKnowledge.run.job.projectId = copy.id;
  if (current && copy.generation) copy.generation.sourceSignature = sceneSignature(copy);
  return copy;
}
