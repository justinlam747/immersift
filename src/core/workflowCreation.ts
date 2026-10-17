import { api, ApiError, assetUrl } from './api';
import { uid, type Project } from './project';
import { sceneSignature } from './proposals';
import { studio } from './store';
import { exportGuide } from '../scene/guideExport';
import { compositionTakeSource, runWorkflowNode, workflowSceneSnapshot } from './workflowSession';
import { addWorkflowNode, beginWorkflowNode, completeWorkflowNode, connectWorkflow, createWorkflowNode, currentWorkflowRevision, failWorkflowNode, updateWorkflowNode, type WorkflowExecution, type WorkflowGraph, type WorkflowNode } from './workflow';
import { videoModel, type VideoModelId } from './videoModels';

export type CreationAction = 'image' | 'generate' | 'object' | 'direct-object' | 'resume';
const running = new Set<string>();
const wait = () => new Promise(resolve => setTimeout(resolve, 1500));

/** One explicit paid action, with a saved request ID reused after navigation or reload. */
export async function createWorkflowMedia(nodeId: string, action: CreationAction) {
  const projectId = studio.get().project.id;
  if (running.has(projectId)) throw new Error('Wait for the current workflow action to finish.');
  if (studio.get().phoneControl || studio.get().exporting || studio.get().preview) throw new Error('Finish capture or preview before generating.');
  const current = () => {
    const project = studio.get().project;
    if (project.id !== projectId) throw new Error('Reopen the original project to resume this request.');
    return project;
  };
  const node = () => {
    const value = current().workflow?.nodes.find(node => node.id === nodeId);
    if (!value || value.type !== 'take' && value.type !== 'object') throw new Error('Choose a Take or Object node.');
    return value;
  };
  const edit = (operation: (graph: WorkflowGraph) => WorkflowGraph) => studio.editWorkflowProject(project => ({ ...project, workflow: operation(project.workflow!) }), { history: false });
  if (current().workflow?.nodes.some(value => value.id !== nodeId && (value.execution || value.status === 'running'))) throw new Error('Resume or finish the other workflow request first.');
  running.add(projectId);
  try {
    let value = node();
    if (!value.config.prompt.trim()) throw new Error('Enter a prompt before generating.');
    let execution = value.execution;
    if (!execution) {
      if (action === 'resume') throw new Error('There is no saved request to resume.');
      let guideAssetId: string | undefined, snapshot: Project | undefined;
      if (value.type === 'take') {
        const takeId = value.config.takeId, take = current().cameraTakes?.find(take => take.id === takeId);
        if (!take) throw new Error('The recorded composition is unavailable.');
        const model = videoModel(value.config.videoModel);
        if (action === 'generate' && take.duration > model.maxDuration) throw new Error(`This video provider supports takes up to ${model.maxDuration} seconds. The reference can still be downloaded.`);
        await runWorkflowNode(nodeId);
        value = node() as WorkflowNode<'take'>;
        const reference = currentWorkflowRevision(value)?.outputs.find(output => output.type === 'reference-video');
        if (reference?.type !== 'reference-video') throw new Error('Render the reference first.');
        guideAssetId = reference.assetId;
        if (action === 'generate') {
          const duration = Math.max(model.minDuration, Math.ceil(take.duration));
          if (duration !== take.duration) {
            const source = compositionTakeSource(current(), take);
            studio.patch({ exporting: true });
            try {
              const rendered = await exportGuide({ project: source.project, startTime: source.start, endTime: source.start + take.duration, duration, aspectRatio: value.config.aspectRatio });
              guideAssetId = (await api.upload(rendered.blob, 'guide', duration, { fps: 30, aspectRatio: value.config.aspectRatio })).id;
            } finally { studio.patch({ exporting: false }); }
          }
          // The guide contains the complete frozen performance. This request scene
          // carries its appearance inputs without a second, conflicting timeline.
          const source = compositionTakeSource(current(), take).project;
          snapshot = { ...workflowSceneSnapshot(source), duration, tracks: [], clips: [], velocities: undefined };
        }
      }
      execution = { jobId: uid(), kind: value.type === 'take' ? action === 'image' ? 'image' : 'generation' : action === 'image' || action === 'direct-object' || !value.config.sourceAssetId ? 'concept' : 'mesh', configRevision: value.configRevision, inputRevisionIds: [], startedAt: new Date().toISOString(), ...(guideAssetId ? { guideAssetId } : {}), ...(snapshot ? { projectSnapshot: workflowSceneSnapshot(snapshot) } : {}), ...(action === 'direct-object' ? { direct: true } : {}) };
      edit(graph => beginWorkflowNode(graph, nodeId, execution));
      await api.saveProject(current());
    }
    value = node();
    const request = execution;
    if (value.type === 'take' && request.kind === 'image') {
      let job;
      try { job = await api.imageJob(request.jobId); }
      catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; job = await api.generateImage(projectId, { id: request.jobId, prompt: value.config.prompt, guideAssetId: request.guideAssetId, count: 1, provider: value.config.imageProvider }); }
      while (job.status === 'running') { await wait(); current(); job = await api.imageJob(job.id); }
      if (job.status === 'failed' || !job.assetId) { clearExecution(); throw new Error(job.error ?? 'Image generation returned no image.'); }
      finishConfig({ firstFrameAssetId: job.assetId });
    } else if (value.type === 'take' && request.kind === 'generation') {
      if (!request.projectSnapshot || !request.guideAssetId) throw new Error('The saved video request is incomplete.');
      const source: Project = { ...request.projectSnapshot, generation: { guideAssetId: request.guideAssetId, sourceSignature: sceneSignature(request.projectSnapshot), videoModel: value.config.videoModel as VideoModelId, videoResolution: value.config.resolution, aspectRatio: value.config.aspectRatio, referenceAssetIds: value.config.firstFrameAssetId ? [value.config.firstFrameAssetId] : [], excludedReferenceAssetIds: request.projectSnapshot.objects.flatMap(object => object.referenceAssetIds), ...(value.config.firstFrameAssetId ? { baselineAssetId: value.config.firstFrameAssetId, imageAssetIds: [value.config.firstFrameAssetId], imageSources: { [value.config.firstFrameAssetId]: request.guideAssetId } } : {}) } };
      let job;
      try { job = await api.job(request.jobId); }
      catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error; job = await api.generate(source, value.config.prompt, request.jobId); }
      while (!['completed', 'failed'].includes(job.status)) { await wait(); current(); job = await api.job(job.id); }
      if (job.status === 'failed' || !job.outputAssetId) { clearExecution(); throw new Error(job.error ?? 'Video generation returned no video.'); }
      const take = current().cameraTakes!.find(take => take.id === (value as WorkflowNode<'take'>).config.takeId)!;
      let assetId = job.outputAssetId;
      if (job.duration !== take.duration) assetId = (await api.assembleWorkflowVideo({ assetIds: [assetId], trimDurations: [take.duration], fps: 30, aspectRatio: value.config.aspectRatio })).id;
      clearExecution();
      const siblingCount = current().workflow!.nodes.filter(node => node.type === 'generated' && node.config.sourceTakeId === take.id).length;
      const generated = createWorkflowNode('generated', { assetId, duration: take.duration, sourceTakeId: take.id }, { id: `generated_${request.jobId}`.slice(0, 80), label: `Generated · ${value.label}`.slice(0, 120), position: { x: (value.position?.x ?? 0) + 480 + siblingCount * 480, y: (value.position?.y ?? 0) + 40 } });
      edit(graph => {
        if (graph.nodes.some(node => node.id === generated.id)) return graph;
        let next = addWorkflowNode(graph, generated);
        next = connectWorkflow(next, { fromNodeId: nodeId, fromPortId: 'video', toNodeId: generated.id, toPortId: 'source' });
        return completeWorkflowNode(beginWorkflowNode(next, generated.id), generated.id, [{ portId: 'video', type: 'generated-video', assetId, duration: take.duration, format: 'mp4' }, { portId: 'sequence', type: 'video-sequence', clips: [{ assetId, duration: take.duration }] }]);
      });
    } else if (value.type === 'object') {
      let job;
      try { job = await api.objectJob(request.jobId); }
      catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        job = await api.createObjectJob(request.kind === 'concept' ? { id: request.jobId, projectId, name: value.label, stage: 'concept', prompt: value.config.prompt, imageProvider: value.config.imageProvider } : { id: request.jobId, projectId, name: value.label, stage: 'mesh', sourceAssetId: value.config.sourceAssetId! });
      }
      while (job.status === 'running') { await wait(); current(); job = await api.objectJob(job.id); }
      if (job.status === 'failed') { clearExecution(); throw new Error(job.error ?? 'Object generation failed.'); }
      if (request.kind === 'concept') {
        if (!job.sourceAssetId) throw new Error('The concept returned no image.');
        finishConfig({ sourceAssetId: job.sourceAssetId, modelAssetId: undefined });
        if (request.direct) {
          const latest = node();
          const mesh: WorkflowExecution = { jobId: uid(), kind: 'mesh', configRevision: latest.configRevision, inputRevisionIds: [], startedAt: new Date().toISOString() };
          edit(graph => beginWorkflowNode(graph, nodeId, mesh));
          await api.saveProject(current());
          running.delete(projectId);
          return await createWorkflowMedia(nodeId, 'resume');
        }
      } else {
        if (!job.modelAssetId) throw new Error('Stable Fast 3D returned no model.');
        finishConfig({ modelAssetId: job.modelAssetId });
        edit(graph => completeWorkflowNode(beginWorkflowNode(graph, nodeId), nodeId, [{ portId: 'object', type: 'object', modelAssetId: job.modelAssetId! }]));
      }
    }
    await api.saveProject(current());
  } catch (error) {
    if (studio.get().project.id === projectId) {
      edit(graph => failWorkflowNode(graph, nodeId, error instanceof Error ? error : new Error(String(error))));
      await api.saveProject(current()).catch(() => undefined);
    }
    throw error;
  } finally { running.delete(projectId); }

  function clearExecution() {
    edit(graph => ({ ...graph, nodes: graph.nodes.map(value => value.id === nodeId ? { ...value, execution: undefined, jobId: undefined, status: currentWorkflowRevision(value)?.configRevision === value.configRevision ? 'completed' as const : value.revisions.length ? 'stale' as const : 'pending' as const } : value) }));
  }
  function finishConfig(config: Record<string, unknown>) {
    clearExecution(); edit(graph => updateWorkflowNode(graph, nodeId, config));
  }
}

export async function downloadWorkflowOutput(nodeId: string) {
  await runWorkflowNode(nodeId);
  const node = studio.get().project.workflow!.nodes.find(node => node.id === nodeId)!;
  const output = currentWorkflowRevision(node)?.outputs.find(output => output.type === 'generated-video');
  if (output?.type !== 'generated-video') throw new Error('The output has no compiled video.');
  const response = await fetch(assetUrl(output.assetId));
  if (!response.ok) throw new Error('The output could not be downloaded.');
  const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
  link.href = url; link.download = `${node.type === 'video-output' ? (node.config.fileName || 'Final output').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-') : 'Final output'}.${output.format}`;
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
