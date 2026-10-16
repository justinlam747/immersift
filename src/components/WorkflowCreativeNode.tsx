import { useState } from 'react';
import { Box, Download, Film, Sparkles } from 'lucide-react';
import { api, assetUrl, type Capabilities } from '../core/api';
import type { Project } from '../core/project';
import { updateWorkflowNode, workflowVideoConnections, workflowSequenceNodes, type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import type { CreationAction } from '../core/workflowCreation';
import { estimateVideoCost, formatVideoCost, videoModel, VIDEO_MODELS, type VideoModelId } from '../core/videoModels';
import ObjectModelPreview from './ObjectModelPreview';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import { IMAGE_PROVIDERS } from '../core/imageProviders';
import { studio } from '../core/store';
import { compositionTakeSource } from '../core/workflowSession';

export interface CreativeNodeActions {
  project: Project; disabled: boolean; busy: boolean; capabilities?: Capabilities;
  change: (operation: (graph: WorkflowGraph) => WorkflowGraph) => unknown;
  run: (id: string) => void; create: (id: string, action: CreationAction) => void;
  download: (id: string) => void; report: (message: string) => void;
}

export default function WorkflowCreativeNode({ node, actions }: { node: WorkflowNode; actions: CreativeNodeActions }) {
  const [optimizing, setOptimizing] = useState(false);
  const { project, disabled, capabilities, change } = actions;
  const imageReady = (node.type === 'take' || node.type === 'object') && (node.config.imageProvider === 'flux' ? capabilities?.fal : capabilities?.gemini);
  const provider = node.type === 'take' || node.type === 'object' ? <label className="field-label">Image provider<select aria-label={`${node.label} image provider`} value={node.config.imageProvider} disabled={disabled} onChange={event => update({ imageProvider: event.target.value })}>{IMAGE_PROVIDERS.map(provider => <option value={provider.id} key={provider.id}>{provider.name}</option>)}</select></label> : null;
  const update = (config: Record<string, unknown>) => change(graph => updateWorkflowNode(graph, node.id, config));
  async function optimize() {
    if (node.type !== 'take' && node.type !== 'object') return;
    const original = node.config.prompt, projectId = project.id, revision = node.configRevision;
    setOptimizing(true);
    try {
      const take = node.type === 'take' ? project.cameraTakes?.find(take => take.id === node.config.takeId) : undefined;
      const context = take ? compositionTakeSource(project, take).project : project;
      const result = await api.refinePrompt(context, node.type === 'take' ? 'take' : 'object', original);
      change(graph => {
        const latest = graph.nodes.find(value => value.id === node.id);
        if (studio.get().project.id !== projectId || !latest || latest.configRevision !== revision) throw new Error('The prompt changed while optimizing. Try again with the current prompt.');
        return updateWorkflowNode(graph, node.id, { prompt: result.prompt });
      });
    } catch (error) { actions.report((error as Error).message); }
    finally { setOptimizing(false); }
  }
  const prompt = node.type === 'take' || node.type === 'object' ? <div className="workflow-node-prompt"><label className="field-label">Prompt<textarea aria-label={`${node.label} prompt`} maxLength={4000} value={node.config.prompt} disabled={disabled || optimizing} placeholder={node.type === 'take' ? 'Describe the scene, look and motion…' : 'Describe the object, materials and details…'} onChange={event => update({ prompt: event.target.value })} /></label><button className="text-link" disabled={disabled || optimizing || !node.config.prompt.trim() || !capabilities?.gemini} onClick={() => void optimize()}><Sparkles size={12} />{optimizing ? 'Optimizing…' : 'Optimize'}</button></div> : null;
  const recovery = node.execution && <button className="button primary" disabled={actions.busy} onClick={() => actions.create(node.id, 'resume')}>Resume saved request</button>;

  if (node.type === 'take') {
    const take = project.cameraTakes?.find(take => take.id === node.config.takeId);
    const duration = take?.duration ?? 5, model = videoModel(node.config.videoModel), providerDuration = Math.max(model.minDuration, Math.ceil(duration));
    return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
      <div className="workflow-node-preview"><WorkflowNodeMedia node={node} takes={project.cameraTakes} />{!node.revisions.length && <div className="workflow-preview-placeholder"><Film size={26} /><span>{duration.toFixed(1)}s composition</span></div>}</div>
      <p className="workflow-capture-summary">Camera · characters · objects · scene</p>
      {!take?.composition && <p className="workflow-node-note">Legacy camera recording. Save a new Take to freeze the full composition.</p>}
      {prompt}
      {provider}
      {node.config.firstFrameAssetId && <img className="workflow-first-frame" src={assetUrl(node.config.firstFrameAssetId)} alt={`${node.label} first frame`} />}
      <button className="button secondary" disabled={disabled || !!node.execution || !node.config.prompt.trim() || !imageReady} onClick={() => actions.create(node.id, 'image')}><Sparkles size={14} />{node.config.firstFrameAssetId ? 'Regenerate first frame' : 'Generate first frame'}</button>
      <div className="workflow-setting-row"><label className="field-label">Video model<select aria-label={`${node.label} video model`} value={node.config.videoModel} disabled={disabled} onChange={event => update({ videoModel: event.target.value })}>{VIDEO_MODELS.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label><label className="field-label">Quality<select aria-label={`${node.label} quality`} value={node.config.resolution} disabled={disabled} onChange={event => update({ resolution: event.target.value })}><option value="480p">480p</option><option value="720p">720p</option></select></label></div>
      <label className="field-label">Aspect ratio<select aria-label={`${node.label} aspect ratio`} value={node.config.aspectRatio} disabled={disabled} onChange={event => update({ aspectRatio: event.target.value, firstFrameAssetId: undefined })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label>
      <p className="workflow-node-note">{duration <= model.maxDuration ? `${formatVideoCost(estimateVideoCost(node.config.videoModel as VideoModelId, node.config.resolution, providerDuration))} per generation` : `Video generation supports takes up to ${model.maxDuration} seconds.`}{duration < model.minDuration && ` · Generated at ${model.minDuration}s, trimmed to your take.`}</p>
      {recovery || <div className="workflow-node-actions"><button className="button secondary" disabled={disabled} onClick={() => actions.run(node.id)}><Download size={14} />Prepare reference</button><button className="button primary" disabled={disabled || !node.config.prompt.trim() || duration > model.maxDuration || !capabilities?.fal} onClick={() => actions.create(node.id, 'generate')}>Generate video</button></div>}
    </div>;
  }
  if (node.type === 'generated') return <div className="workflow-inline-controls nodrag nopan nowheel"><WorkflowNodeMedia node={node} /><p className="workflow-node-note">{node.config.duration.toFixed(1)}s · Connect Next clip to another Generated node or Final Output.</p></div>;
  if (node.type === 'object') return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
    <div className="workflow-object-preview">{node.config.modelAssetId ? <ObjectModelPreview tone="dark" model={{ kind: 'box', modelAssetId: node.config.modelAssetId }} /> : node.config.sourceAssetId ? <img src={assetUrl(node.config.sourceAssetId)} alt={`${node.label} concept`} /> : <div className="workflow-object-skeleton"><Box size={48} strokeWidth={.7} /><span>Object preview</span></div>}</div>
    {prompt}
    {provider}
    <p className="workflow-node-note">Stable Fast 3D · Image to object</p>
    {recovery || <><button className="button secondary" disabled={disabled || !node.config.prompt.trim() || !imageReady} onClick={() => actions.create(node.id, 'image')}><Sparkles size={14} />{node.config.sourceAssetId ? 'Regenerate image' : 'Generate image'}</button><div className="workflow-node-actions"><button className="button secondary" disabled={disabled || !node.config.sourceAssetId || !capabilities?.stableFast3d} onClick={() => actions.create(node.id, 'object')}>Generate object</button><button className="button primary" disabled={disabled || !node.config.prompt.trim() || !capabilities?.stableFast3d || !imageReady} onClick={() => actions.create(node.id, 'direct-object')}>Prompt to object</button></div></>}
    {node.config.modelAssetId && <a className="text-link" href={assetUrl(node.config.modelAssetId, true)} download>Download 3D object</a>}
  </div>;
  if (node.type === 'video-output') {
    const connections = project.workflow ? workflowVideoConnections(project.workflow, node.id) : [];
    const sequence = project.workflow ? workflowSequenceNodes(project.workflow, node.id) : [];
    return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
      <label className="field-label">File name<input aria-label={`${node.label} file name`} value={node.config.fileName ?? 'Final output'} maxLength={120} disabled={disabled} onChange={event => update({ fileName: event.target.value || 'Final output' })} /></label>
      <div className="workflow-setting-row"><label className="field-label">Quality<select aria-label={`${node.label} quality`} value={node.config.quality ?? 'high'} disabled={disabled} onChange={event => update({ quality: event.target.value })}><option value="high">High</option><option value="standard">Standard</option></select></label><label className="field-label">Format<select aria-label={`${node.label} format`} value={node.config.format ?? 'mp4'} disabled={disabled} onChange={event => update({ format: event.target.value })}><option value="mp4">MP4</option><option value="webm">WebM</option></select></label></div>
      <div className="workflow-setting-row"><label className="field-label">Aspect ratio<select aria-label={`${node.label} aspect ratio`} value={node.config.aspectRatio} disabled={disabled} onChange={event => update({ aspectRatio: event.target.value })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label><label className="field-label">Frame rate<select aria-label={`${node.label} frame rate`} value={node.config.fps} disabled={disabled} onChange={event => update({ fps: +event.target.value })}><option value={24}>24 FPS</option><option value={30}>30 FPS</option></select></label></div>
      <div className="workflow-sequence-list" aria-label="Playback order"><span>Playback order</span>{sequence.length ? sequence.map((clip, index) => <div key={`${clip.id}-${index}`}><b>{index + 1}</b><span>{clip.label}</span>{clip.type === 'generated' && <small>{clip.config.duration.toFixed(1)}s</small>}</div>) : <p>Connect a Generated sequence here.</p>}</div>
      {connections.length > 1 && <details className="workflow-sequence-list"><summary>Reorder connected sequences</summary>{connections.map((edge, index) => <div key={edge.id}><span>{project.workflow!.nodes.find(value => value.id === edge.fromNodeId)?.label}</span><button className="text-link" aria-label={`Move sequence ${index + 1} earlier`} disabled={disabled || index === 0} onClick={() => { const order = connections.map(edge => edge.id); [order[index - 1], order[index]] = [order[index], order[index - 1]]; update({ clipOrder: order }); }}>↑</button></div>)}</details>}
      <WorkflowNodeMedia node={node} />
      <button className="button primary" disabled={disabled || !connections.length} onClick={() => actions.download(node.id)}><Download size={14} />Compile & download</button>
    </div>;
  }
  return <WorkflowNodeMedia node={node} takes={project.cameraTakes} />;
}
