import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, ImagePlus, Trash2 } from 'lucide-react';
import { api, assetUrl } from '../core/api';
import { PREPARED_MOTIONS } from '../core/preparedMotion';
import type { Project } from '../core/project';
import { MAX_COMPOSITION_DURATION } from '../core/composition';
import { DEFAULT_VIDEO_MODEL, VIDEO_MODELS, estimateVideoCost, formatVideoCost, videoDurationValid } from '../core/videoModels';
import { attachWorkflowReferenceImage, updateWorkflowNode, type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import { studio } from '../core/store';
import WorkflowReferencePreview from './WorkflowReferencePreview';
import { WorkflowEmptyPreview, WorkflowNodeSettingsDisclosure } from './WorkflowNodePrimitives';
import WorkflowPromptInput from './WorkflowPromptInput';

interface Props {
  node: WorkflowNode;
  project: Project;
  disabled: boolean;
  change: (operation: (graph: WorkflowGraph) => WorkflowGraph) => void;
  onCreateReferenceScene?: (assetId: string, nodeId: string) => Promise<void>;
  primaryAction?: (locallyBusy: boolean) => ReactNode;
}

export default function WorkflowNodeSettings({ node, project, disabled, change, onCreateReferenceScene, primaryAction }: Props) {
  const [error, setError] = useState(''), [uploading, setUploading] = useState(false), [creatingReference, setCreatingReference] = useState(false);
  const mounted = useRef(true);
  const controlsDisabled = disabled || uploading || creatingReference;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const update = (config: Record<string, unknown>) => {
    if (studio.get().project.id === project.id) change(graph => graph.nodes.some(value => value.id === node.id) ? updateWorkflowNode(graph, node.id, config) : graph);
  };
  const number = (label: string, value: number, field: string, min: number, max: number, step = 1) => <label className="field-label">{label}<input disabled={controlsDisabled} aria-label={label} type="number" key={`${node.id}-${value}`} defaultValue={value} min={min} max={max} step={step} onBlur={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value) && value >= min && value <= max) update({ [field]: value }); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>;
  const action = primaryAction?.(uploading || creatingReference);
  const settings = (children: ReactNode) => <>{action}<WorkflowNodeSettingsDisclosure>{children}</WorkflowNodeSettingsDisclosure></>;
  const connectedReferences = (node.type === 'reference' || node.type === 'ai-generation') && project.workflow ? <WorkflowReferencePreview graph={project.workflow} node={node} /> : null;
  async function upload(file?: File) {
    if (!file || (node.type !== 'ai-generation' && node.type !== 'reference')) return;
    setError(''); setUploading(true);
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 30_000_000) throw new Error('Choose a PNG, JPEG or WebP under 30 MB.');
      const asset = await api.upload(file, 'reference');
      if (!mounted.current || studio.get().project.id !== project.id) return;
      // Uploads may finish after another node setting has changed.
      change(graph => attachWorkflowReferenceImage(graph, node.id, asset.id));
    } catch (error) { if (mounted.current) setError((error as Error).message); } finally { if (mounted.current) setUploading(false); }
  }
  async function createReference(assetId: string) {
    if (!onCreateReferenceScene || creatingReference) return;
    setCreatingReference(true); setError('');
    try { await onCreateReferenceScene(assetId, node.id); }
    catch (error) { if (mounted.current) setError((error as Error).message); }
    finally { if (mounted.current) setCreatingReference(false); }
  }
  const uploadControl = (label: string, ariaLabel: string, limit: boolean) => <label className={`button secondary workflow-upload-button ${controlsDisabled || limit ? 'is-disabled' : ''}`}><ImagePlus size={16} />{label}<input className="sr-only" aria-label={ariaLabel} type="file" accept="image/png,image/jpeg,image/webp" disabled={controlsDisabled || limit} onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label>;
  const images = (assetIds: string[], alt: string, field: 'assetIds' | 'appearanceAssetIds') => assetIds.length > 0 && <div className="workflow-images workflow-reference-gallery">{assetIds.map(id => <div key={id}><img src={assetUrl(id)} alt={alt} loading="lazy" decoding="async" draggable={false} /><button type="button" disabled={controlsDisabled} className="icon-button workflow-reference-remove" aria-label={`Remove ${alt.toLowerCase()}`} onClick={() => update({ [field]: assetIds.filter(value => value !== id) })}><Trash2 size={14} /></button></div>)}</div>;

  return <div className="workflow-settings">
    {node.type === 'reference' && <>
      {images(node.config.assetIds, 'Reference image', 'assetIds')}
      {!node.config.assetIds.length && <div className="workflow-node-preview"><WorkflowEmptyPreview icon={<ImagePlus size={24} />}>Add an image to build your reference</WorkflowEmptyPreview></div>}
      <label className="field-label workflow-node-prompt">Describe this reference<WorkflowPromptInput key={`${project.id}:${node.id}`} disabled={controlsDisabled} aria-label="Reference description" maxLength={1000} value={node.config.description} onCommit={description => update({ description })} placeholder="Describe the forms, features and 3D scene layout to preserve." /></label>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <div className="workflow-reference-scene-actions workflow-node-actions">{uploadControl(node.config.assetIds.length ? 'Add reference image' : 'Upload reference image', 'Workflow reference image', node.config.assetIds.length >= 9)}{onCreateReferenceScene && node.config.assetIds.map((id, index) => <button type="button" disabled={controlsDisabled} key={id} className="button primary" onClick={() => void createReference(id)}><Box size={16} />{creatingReference ? 'Creating reference scene…' : `Create reference scene${node.config.assetIds.length > 1 ? ` · Image ${index + 1}` : ''}`}</button>)}</div>
      {settings(<>{connectedReferences}<p className="workflow-node-note">Connect references to pass their images and description to the next node. Reference scenes surround your humanoid with an editable gray 3D set; unseen sides are approximated.</p></>)}
    </>}
    {node.type === 'scene' && <><p className="workflow-node-note">Uses your current scene and environment. Completed renders keep their original scene.</p>{action}</>}
    {node.type === 'camera-take' && <>
      <label className="field-label">Camera take<select disabled={controlsDisabled} aria-label="Camera take" value={node.config.takeId} onChange={event => update({ takeId: event.target.value })}><option value="unassigned">Choose a take</option>{project.cameraTakes?.map(take => <option key={take.id} value={take.id}>{take.name} · {take.duration.toFixed(1)}s</option>)}</select></label>
      {settings(number('Movement scale', node.config.movementScale ?? project.cameraTakes?.find(take => take.id === node.config.takeId)?.movementScale ?? 1, 'movementScale', .5, 10, .1))}
    </>}
    {node.type === 'character' && <>
      <label className="field-label">Humanoid<select disabled={controlsDisabled} aria-label="Humanoid" value={node.config.objectId} onChange={event => update({ objectId: event.target.value })}>{project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).map(object => <option key={object.id} value={object.id}>{object.name}</option>)}</select></label>
      {settings(<p className="workflow-node-note">Connect a Motion node to animate this character independently.</p>)}
    </>}
    {node.type === 'text-to-motion' && <>
      <label className="field-label">Motion source<select disabled={controlsDisabled} aria-label="Motion source" value={node.config.model} onChange={event => update({ model: event.target.value })}><option value="prepared-clips">Existing animation clip · no provider needed</option><option value="fal-ai/hunyuan-motion">Hunyuan Motion · fal</option></select></label>
      {node.config.model === 'prepared-clips' ? <label className="field-label">Existing clip<select disabled={controlsDisabled} aria-label="Existing clip" value={node.config.fallbackClipId ?? 'idle'} onChange={event => update({ fallbackClipId: event.target.value })}>{PREPARED_MOTIONS.map(clip => <option key={clip} value={clip}>{clip}</option>)}</select></label> : <label className="field-label workflow-node-prompt">Motion prompt<WorkflowPromptInput key={`${project.id}:${node.id}`} disabled={controlsDisabled} aria-label="Motion prompt" maxLength={4000} value={node.config.prompt} onCommit={prompt => update({ prompt })} placeholder="A person walks forward, stops and waves." /></label>}
      {settings(number('Motion duration', node.config.duration, 'duration', .5, 10, .5))}
    </>}
    {node.type === 'reference-render' && settings(<>
      <div className="workflow-setting-row"><label className="field-label">Framing<select disabled={controlsDisabled} aria-label="Reference framing" value={node.config.aspectRatio} onChange={event => update({ aspectRatio: event.target.value })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label><label className="field-label">Frame rate<select disabled={controlsDisabled} aria-label="Reference frame rate" value={node.config.fps} onChange={event => update({ fps: +event.target.value })}><option value={24}>24 FPS</option><option value={30}>30 FPS</option></select></label></div>
      {number('Reference duration', node.config.duration, 'duration', 1 / 30, MAX_COMPOSITION_DURATION, 1 / 30)}
      <label className="field-label">Resolution<select disabled={controlsDisabled} aria-label="Reference resolution" value={node.config.resolution} onChange={event => update({ resolution: event.target.value })}><option value="720p">720p · Faster</option><option value="1080p">1080p · More detail</option></select></label>
      <p className="workflow-node-note">{node.config.resolution} MP4. Camera and animation follow saved timestamps.</p>
      {!videoDurationValid(DEFAULT_VIDEO_MODEL, node.config.duration) && <p className="workflow-node-note">AI video generation needs a reference lasting a whole 4–10 seconds. This shot can still be rendered and downloaded.</p>}
    </>)}
    {node.type === 'ai-generation' && <>
      <label className="field-label workflow-node-prompt">Video prompt<WorkflowPromptInput key={`${project.id}:${node.id}`} disabled={controlsDisabled} aria-label="Workflow video prompt" maxLength={4000} value={node.config.prompt} onCommit={prompt => update({ prompt })} placeholder="Describe the appearance and style of the video." /></label>
      <p className="workflow-node-note">Estimated cost: {formatVideoCost(estimateVideoCost(node.config.model as typeof VIDEO_MODELS[number]['id'], node.config.resolution, node.config.duration))}.</p>
      {settings(<>
        <div className="workflow-setting-row"><label className="field-label">Model<select disabled={controlsDisabled} aria-label="Workflow video model" value={node.config.model} onChange={event => update({ model: event.target.value })}>{VIDEO_MODELS.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label><label className="field-label">Resolution<select disabled={controlsDisabled} aria-label="Workflow video resolution" value={node.config.resolution} onChange={event => update({ resolution: event.target.value })}><option value="480p">480p</option><option value="720p">720p</option></select></label></div>
        {number('Video duration', node.config.duration, 'duration', 4, 10)}
        {images(node.config.appearanceAssetIds, 'Appearance reference', 'appearanceAssetIds')}
        {uploadControl('Add appearance image', 'Workflow appearance image', node.config.appearanceAssetIds.length >= 9)}
        {connectedReferences}
      </>)}
    </>}
    {node.type === 'output' && <><p className="workflow-node-note">Connect a reference and generated branches to compare composition and camera motion.</p>{action}</>}
    {uploading && <p role="status" className="workflow-node-note">Uploading reference image…</p>}
    {node.type !== 'reference' && error && <p role="alert" className="inline-error">{error}</p>}
  </div>;
}
