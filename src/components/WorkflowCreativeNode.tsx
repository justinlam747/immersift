import { useId, useState, type ReactNode } from 'react';
import { ArrowUp, Box, Download, Film, LoaderCircle, Sparkles } from 'lucide-react';
import { api, assetUrl, type Capabilities } from '../core/api';
import type { Project } from '../core/project';
import { currentWorkflowRevision, updateWorkflowNode, workflowVideoConnections, workflowSequenceNodes, type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import type { CreationAction } from '../core/workflowCreation';
import { estimateVideoCost, formatVideoCost, videoModel, VIDEO_MODELS, type VideoModelId } from '../core/videoModels';
import ObjectModelPreview from './ObjectModelPreview';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import { IMAGE_PROVIDERS } from '../core/imageProviders';
import { studio } from '../core/store';
import { compositionTakeSource } from '../core/workflowSession';
import { WorkflowEmptyPreview, WorkflowNodeSettingsDisclosure } from './WorkflowNodePrimitives';
import WorkflowPromptInput from './WorkflowPromptInput';
import WorkflowVideoMotionNode from './WorkflowVideoMotionNode';
import './prompt-design.css';

export interface CreativeNodeActions {
  project: Project; disabled: boolean; busy: boolean; capabilities?: Capabilities;
  change: (operation: (graph: WorkflowGraph) => WorkflowGraph) => unknown;
  run: (id: string, force?: boolean) => void; create: (id: string, action: CreationAction) => void;
  openScene?: () => void;
  download: (id: string) => void; report: (message: string) => void;
  renderAdvanced?: (node: WorkflowNode) => ReactNode;
  onConfigure?: (id: string) => void;
}

export default function WorkflowCreativeNode({ node, actions }: { node: WorkflowNode; actions: CreativeNodeActions }) {
  const [optimizing, setOptimizing] = useState(false);
  const promptId = useId();
  const { project, disabled, capabilities, change } = actions;
  const imageReady = (node.type === 'take' || node.type === 'object') && (node.config.imageProvider === 'flux' ? capabilities?.fal : capabilities?.gemini);
  const update = (config: Record<string, unknown>) => {
    if (studio.get().project.id === project.id) change(graph => graph.nodes.some(value => value.id === node.id) ? updateWorkflowNode(graph, node.id, config) : graph);
  };
  const provider = node.type === 'take' || node.type === 'object' ? <label className="field-label">Image provider<select aria-label={`${node.label} image provider`} value={node.config.imageProvider} disabled={disabled} onChange={event => update({ imageProvider: event.target.value })}>{IMAGE_PROVIDERS.map(provider => <option value={provider.id} key={provider.id}>{provider.name}</option>)}</select></label> : null;
  const hasVideo = currentWorkflowRevision(node)?.outputs.some(output => output.type === 'reference-video' || output.type === 'generated-video');
  async function optimize() {
    if (node.type !== 'take' && node.type !== 'object') return;
    const current = studio.get().project.workflow?.nodes.find(value => value.id === node.id);
    if (!current || (current.type !== 'take' && current.type !== 'object')) return;
    const original = current.config.prompt, projectId = project.id, revision = current.configRevision;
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
  const prompt = node.type === 'take' || node.type === 'object' ? <div className="workflow-node-prompt">
    <div className="workflow-node-prompt-heading"><label className="field-label" htmlFor={promptId}>Prompt</label><button className="icon-button prompt-icon-action" aria-label={optimizing ? 'Optimizing…' : 'Optimize'} title={`Optimize ${node.label.toLowerCase()} prompt`} aria-busy={optimizing} disabled={disabled || optimizing || !node.config.prompt.trim() || !capabilities?.gemini} onClick={() => void optimize()}>{optimizing ? <LoaderCircle size={16} className="prompt-action-spinner" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}</button><span className="sr-only" role="status">{optimizing ? 'Optimizing prompt…' : ''}</span></div>
    <WorkflowPromptInput key={`${project.id}:${node.id}`} id={promptId} aria-label={`${node.label} prompt`} maxLength={4000} value={node.config.prompt} disabled={disabled || optimizing} placeholder={node.type === 'take' ? 'Describe the scene, look and motion…' : 'Describe the object, materials and details…'} onCommit={prompt => update({ prompt })} />
  </div> : null;
  const recovery = node.execution && <button className="button primary" disabled={actions.busy} onClick={() => actions.create(node.id, 'resume')}>Resume saved request</button>;

  if (node.type === 'take') {
    const take = project.cameraTakes?.find(take => take.id === node.config.takeId);
    const duration = take?.duration ?? 5, model = videoModel(node.config.videoModel), providerDuration = Math.max(model.minDuration, Math.ceil(duration));
    return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
      <div className="workflow-node-preview">{node.config.firstFrameAssetId ? <img className="workflow-first-frame" src={assetUrl(node.config.firstFrameAssetId)} alt={`${node.label} first frame`} /> : hasVideo ? <WorkflowNodeMedia node={node} takes={project.cameraTakes} /> : <WorkflowEmptyPreview icon={<Film size={30} strokeWidth={1} />}>{duration.toFixed(1)}s composition</WorkflowEmptyPreview>}</div>
      {prompt}
      <p className="workflow-node-note">{duration <= model.maxDuration ? `${formatVideoCost(estimateVideoCost(node.config.videoModel as VideoModelId, node.config.resolution, providerDuration))} per generation` : `Video generation supports takes up to ${model.maxDuration} seconds.`}{duration < model.minDuration && ` · Generated at ${model.minDuration}s, trimmed to your take.`}</p>
      {recovery || <div className="workflow-node-actions"><button className="button secondary" disabled={disabled || !!node.execution || !node.config.prompt.trim() || !imageReady} onClick={() => actions.create(node.id, 'image')}><Sparkles size={14} />{node.config.firstFrameAssetId ? 'Regenerate first frame' : 'Generate first frame'}</button><button className="button primary" disabled={disabled || !node.config.prompt.trim() || duration > model.maxDuration || !capabilities?.fal} onClick={() => actions.create(node.id, 'generate')}>Generate video</button></div>}
      {!take?.composition && <p className="workflow-node-note">Legacy camera recording. Save a new Take to freeze the full composition.</p>}
      <WorkflowNodeSettingsDisclosure>
        {provider}
        <div className="workflow-setting-row"><label className="field-label">Video model<select aria-label={`${node.label} video model`} value={node.config.videoModel} disabled={disabled} onChange={event => update({ videoModel: event.target.value })}>{VIDEO_MODELS.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label><label className="field-label">Quality<select aria-label={`${node.label} quality`} value={node.config.resolution} disabled={disabled} onChange={event => update({ resolution: event.target.value })}><option value="480p">480p</option><option value="720p">720p</option></select></label></div>
        <label className="field-label">Aspect ratio<select aria-label={`${node.label} aspect ratio`} value={node.config.aspectRatio} disabled={disabled} onChange={event => update({ aspectRatio: event.target.value, firstFrameAssetId: undefined })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label>
        <p className="workflow-node-note">Camera · characters · objects · scene</p>
        <button className="button secondary" disabled={disabled} onClick={() => actions.run(node.id)}><Film size={14} />Prepare reference</button>
        {node.config.firstFrameAssetId && hasVideo && <WorkflowNodeMedia node={node} takes={project.cameraTakes} />}
      </WorkflowNodeSettingsDisclosure>
    </div>;
  }
  if (node.type === 'video-to-motion') return <WorkflowVideoMotionNode node={node} actions={actions} />;
  if (node.type === 'generated') return <div className="workflow-inline-controls nodrag nopan nowheel"><div className="workflow-node-preview">{hasVideo ? <WorkflowNodeMedia node={node} /> : <WorkflowEmptyPreview icon={<Film size={30} strokeWidth={1} />}>Video preview</WorkflowEmptyPreview>}</div><p className="workflow-node-note">{node.config.duration.toFixed(1)}s · Connect Next clip to another Generated node or Final Output.</p></div>;
  if (node.type === 'object') return <div className="workflow-inline-controls workflow-object-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
    <div className="workflow-node-preview workflow-object-preview">{node.config.modelAssetId ? <ObjectModelPreview tone="dark" model={{ kind: 'box', modelAssetId: node.config.modelAssetId }} /> : node.config.sourceAssetId ? <img src={assetUrl(node.config.sourceAssetId)} alt={`${node.label} concept`} /> : <div className="workflow-object-skeleton workflow-node-preview-empty"><Box size={48} strokeWidth={.7} /><span>Object preview</span></div>}{node.config.modelAssetId && <a className="icon-button workflow-object-download workflow-media-download" href={assetUrl(node.config.modelAssetId, true)} download aria-label="Download 3D object" title="Download 3D object"><Download size={16} /></a>}</div>
    {prompt}
    {recovery || <div className="workflow-node-actions workflow-object-actions"><button className="button secondary" disabled={disabled || !node.config.prompt.trim() || !imageReady} onClick={() => actions.create(node.id, 'image')}><Sparkles size={14} />{node.config.sourceAssetId ? 'Regenerate image' : 'Generate image'}</button><button className="button primary" disabled={disabled || !node.config.prompt.trim() || !capabilities?.stableFast3d || (!node.config.sourceAssetId && !imageReady)} onClick={() => actions.create(node.id, node.config.sourceAssetId ? 'object' : 'direct-object')}><Box size={14} />Generate object</button></div>}
    <WorkflowNodeSettingsDisclosure>{provider}</WorkflowNodeSettingsDisclosure>
  </div>;
  if (node.type === 'video-output') {
    const connections = project.workflow ? workflowVideoConnections(project.workflow, node.id) : [];
    const sequence = project.workflow ? workflowSequenceNodes(project.workflow, node.id) : [];
    return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
      <div className="workflow-node-preview">{hasVideo ? <WorkflowNodeMedia node={node} /> : <WorkflowEmptyPreview icon={<Film size={30} strokeWidth={1} />}>Final output preview</WorkflowEmptyPreview>}</div>
      <div className="workflow-sequence-list" aria-label="Playback order"><span>Playback order</span>{sequence.length ? sequence.map((clip, index) => <div key={`${clip.id}-${index}`}><b>{index + 1}</b><span>{clip.label}</span>{clip.type === 'generated' && <small>{clip.config.duration.toFixed(1)}s</small>}</div>) : <p>Connect a Generated sequence here.</p>}</div>
      <button className="button primary" disabled={disabled || !connections.length} onClick={() => actions.download(node.id)}><Download size={14} />Compile & download</button>
      <WorkflowNodeSettingsDisclosure>
        <label className="field-label">File name<input aria-label={`${node.label} file name`} value={node.config.fileName ?? 'Final output'} maxLength={120} disabled={disabled} onChange={event => update({ fileName: event.target.value || 'Final output' })} /></label>
        <div className="workflow-setting-row"><label className="field-label">Quality<select aria-label={`${node.label} quality`} value={node.config.quality ?? 'high'} disabled={disabled} onChange={event => update({ quality: event.target.value })}><option value="high">High</option><option value="standard">Standard</option></select></label><label className="field-label">Format<select aria-label={`${node.label} format`} value={node.config.format ?? 'mp4'} disabled={disabled} onChange={event => update({ format: event.target.value })}><option value="mp4">MP4</option><option value="webm">WebM</option></select></label></div>
        <div className="workflow-setting-row"><label className="field-label">Aspect ratio<select aria-label={`${node.label} aspect ratio`} value={node.config.aspectRatio} disabled={disabled} onChange={event => update({ aspectRatio: event.target.value })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label><label className="field-label">Frame rate<select aria-label={`${node.label} frame rate`} value={node.config.fps} disabled={disabled} onChange={event => update({ fps: +event.target.value })}><option value={24}>24 FPS</option><option value={30}>30 FPS</option></select></label></div>
        {connections.length > 1 && <details className="workflow-sequence-list"><summary>Reorder connected sequences</summary>{connections.map((edge, index) => <div key={edge.id}><span>{project.workflow!.nodes.find(value => value.id === edge.fromNodeId)?.label}</span><button className="icon-button workflow-utility-action" aria-label={`Move sequence ${index + 1} earlier`} title={`Move sequence ${index + 1} earlier`} disabled={disabled || index === 0} onClick={() => { const order = connections.map(edge => edge.id); [order[index - 1], order[index]] = [order[index], order[index - 1]]; update({ clipOrder: order }); }}><ArrowUp size={16} aria-hidden="true" /></button></div>)}</details>}
      </WorkflowNodeSettingsDisclosure>
    </div>;
  }
  return actions.renderAdvanced?.(node) ?? <WorkflowNodeMedia node={node} takes={project.cameraTakes} />;
}
