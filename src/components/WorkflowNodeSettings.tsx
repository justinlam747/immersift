import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Box } from 'lucide-react';
import { api, assetUrl } from '../core/api';
import { PREPARED_MOTIONS } from '../core/preparedMotion';
import type { Project } from '../core/project';
import { MAX_COMPOSITION_DURATION } from '../core/composition';
import { DEFAULT_VIDEO_MODEL, VIDEO_MODELS, estimateVideoCost, formatVideoCost, videoDurationValid } from '../core/videoModels';
import { attachWorkflowReferenceImage, updateWorkflowNode, workflowVideoConnections, type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import { studio } from '../core/store';
import WorkflowReferencePreview from './WorkflowReferencePreview';

export default function WorkflowNodeSettings({ node, project, disabled, change, onCreateReferenceScene }: { node: WorkflowNode; project: Project; disabled: boolean; change: (operation: (graph: WorkflowGraph) => WorkflowGraph) => void; onCreateReferenceScene?: (assetId: string) => Promise<void> }) {
  const [error, setError] = useState(''), [uploading, setUploading] = useState(false), [creatingReference, setCreatingReference] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const update = (config: Record<string, unknown>) => change(graph => updateWorkflowNode(graph, node.id, config));
  const clips = node.type === 'video-output' && project.workflow ? workflowVideoConnections(project.workflow, node.id) : [];
  function moveClip(index: number, direction: -1 | 1) {
    const order = clips.map(edge => edge.id), target = index + direction;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    update({ clipOrder: order });
  }
  const number = (label: string, value: number, field: string, min: number, max: number, step = 1) => <label className="field-label">{label}<input aria-label={label} type="number" key={`${node.id}-${value}`} defaultValue={value} min={min} max={max} step={step} onBlur={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value) && value >= min && value <= max) update({ [field]: value }); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>;
  async function upload(file?: File) {
    if (!file || (node.type !== 'ai-generation' && node.type !== 'reference')) return;
    setError(''); setUploading(true);
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 30_000_000) throw new Error('Choose a PNG, JPEG or WebP under 30 MB.');
      const asset = await api.upload(file, 'reference');
      if (!mounted.current || studio.get().project.id !== project.id) return;
      // Use the latest graph because uploads may finish after other settings change.
      change(graph => attachWorkflowReferenceImage(graph, node.id, asset.id));
    } catch (error) { if (mounted.current) setError((error as Error).message); } finally { if (mounted.current) setUploading(false); }
  }
  async function createReference(assetId: string) {
    if (!onCreateReferenceScene || creatingReference) return;
    setCreatingReference(true);
    try { await onCreateReferenceScene(assetId); }
    finally { if (mounted.current) setCreatingReference(false); }
  }
  return <fieldset disabled={disabled || uploading || creatingReference} className="workflow-settings">
    {(node.type === 'reference' || node.type === 'ai-generation') && project.workflow && <WorkflowReferencePreview graph={project.workflow} node={node} />}
    {node.type === 'reference' && <>
      <label className="field-label">Describe this reference<textarea aria-label="Reference description" maxLength={1000} value={node.config.description} onChange={event => update({ description: event.target.value })} placeholder="Describe what later nodes should preserve: colors, materials, lighting or character details." /></label>
      <label className="field-label">Reference images<input aria-label="Workflow reference image" type="file" accept="image/png,image/jpeg,image/webp" disabled={node.config.assetIds.length >= 9} onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label>
      <div className="workflow-images">{node.config.assetIds.map(id => <div key={id}><img src={assetUrl(id)} alt="Reference image" /><button type="button" className="text-link" aria-label="Remove reference image" onClick={() => update({ assetIds: node.config.assetIds.filter(value => value !== id) })}>Remove</button></div>)}</div>
      {onCreateReferenceScene && node.config.assetIds.length > 0 && <div className="workflow-reference-scene-actions">{node.config.assetIds.length > 1 && <p>Choose an image to approximate.</p>}{node.config.assetIds.map((id, index) => <button type="button" key={id} className="button secondary" onClick={() => void createReference(id)}><Box size={14} />{creatingReference ? 'Creating reference scene…' : `Create reference scene${node.config.assetIds.length > 1 ? ` · Image ${index + 1}` : ''}`}</button>)}<p>Surrounds your humanoid with an editable gray 3D set. Unseen sides are approximated from the photo.</p></div>}
      <p>Connect References + descriptions to another Reference node or Generate Video. Both the images and your description carry forward. Running a later node prepares its connected references automatically.</p>
    </>}
    {node.type === 'scene' && <p>Uses the current scene and environment. Scene edits refresh dependent references; each completed render keeps its original scene.</p>}
    {node.type === 'camera-take' && <><label className="field-label">Camera take<select aria-label="Camera take" value={node.config.takeId} onChange={event => update({ takeId: event.target.value })}><option value="unassigned">Choose a take</option>{project.cameraTakes?.map(take => <option key={take.id} value={take.id}>{take.name} · {take.duration.toFixed(1)}s</option>)}</select></label>{number('Movement scale', node.config.movementScale ?? project.cameraTakes?.find(take => take.id === node.config.takeId)?.movementScale ?? 1, 'movementScale', .5, 10, .1)}</>}
    {node.type === 'character' && <><label className="field-label">Humanoid<select aria-label="Humanoid" value={node.config.objectId} onChange={event => update({ objectId: event.target.value })}>{project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).map(object => <option key={object.id} value={object.id}>{object.name}</option>)}</select></label><p>Place the character in the scene. Connect a Motion node to animate it independently.</p></>}
    {node.type === 'text-to-motion' && <><label className="field-label">Motion source<select aria-label="Motion source" value={node.config.model} onChange={event => update({ model: event.target.value })}><option value="prepared-clips">Existing animation clip · no provider needed</option><option value="fal-ai/hunyuan-motion">Hunyuan Motion · fal</option></select></label>{node.config.model === 'prepared-clips' ? <label className="field-label">Existing clip<select aria-label="Existing clip" value={node.config.fallbackClipId ?? 'idle'} onChange={event => update({ fallbackClipId: event.target.value })}>{PREPARED_MOTIONS.map(clip => <option key={clip} value={clip}>{clip}</option>)}</select></label> : <label className="field-label">Motion prompt<textarea aria-label="Motion prompt" value={node.config.prompt} onChange={event => update({ prompt: event.target.value })} placeholder="A person walks forward, stops and waves." /></label>}{number('Motion duration', node.config.duration, 'duration', .5, 10, .5)}</>}
    {node.type === 'reference-render' && <><div className="workflow-setting-row"><label className="field-label">Framing<select aria-label="Reference framing" value={node.config.aspectRatio} onChange={event => update({ aspectRatio: event.target.value })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label><label className="field-label">Frame rate<select aria-label="Reference frame rate" value={node.config.fps} onChange={event => update({ fps: +event.target.value })}><option value={24}>24 FPS</option><option value={30}>30 FPS</option></select></label></div>{number('Reference duration', node.config.duration, 'duration', 1 / 30, MAX_COMPOSITION_DURATION, 1 / 30)}<p>720p MP4. Camera and animation sampling follow saved timestamps.</p>{(!videoDurationValid(DEFAULT_VIDEO_MODEL, node.config.duration)) && <p>AI video generation needs a reference lasting a whole 4–10 seconds. This shot can be rendered and downloaded at its current length.</p>}</>}
    {node.type === 'ai-generation' && <><label className="field-label">Video prompt<textarea aria-label="Workflow video prompt" value={node.config.prompt} onChange={event => update({ prompt: event.target.value })} placeholder="Describe the appearance and style of the video." /></label><div className="workflow-setting-row"><label className="field-label">Model<select aria-label="Workflow video model" value={node.config.model} onChange={event => update({ model: event.target.value })}>{VIDEO_MODELS.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label><label className="field-label">Resolution<select aria-label="Workflow video resolution" value={node.config.resolution} onChange={event => update({ resolution: event.target.value })}><option value="480p">480p</option><option value="720p">720p</option></select></label></div>{number('Video duration', node.config.duration, 'duration', 4, 10)}<p>Reference video + optional appearance images. Estimated cost: {formatVideoCost(estimateVideoCost(node.config.model as typeof VIDEO_MODELS[number]['id'], node.config.resolution, node.config.duration))}.</p><label className="field-label">Add appearance image<input aria-label="Workflow appearance image" type="file" accept="image/png,image/jpeg,image/webp" disabled={node.config.appearanceAssetIds.length >= 9} onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label><div className="workflow-images">{node.config.appearanceAssetIds.map(id => <div key={id}><img src={assetUrl(id)} alt="Appearance reference" /><button className="text-link" onClick={() => update({ appearanceAssetIds: node.config.appearanceAssetIds.filter(value => value !== id) })}>Remove</button></div>)}</div></>}
    {node.type === 'output' && <p>Connect the reference and one or more generated branches to compare their composition and camera motion.</p>}
    {node.type === 'video-output' && <>
      <div className="workflow-setting-row"><label className="field-label">Framing<select aria-label="Output framing" value={node.config.aspectRatio} onChange={event => update({ aspectRatio: event.target.value })}><option value="16:9">16:9 · Landscape</option><option value="9:16">9:16 · Portrait</option></select></label><label className="field-label">Frame rate<select aria-label="Output frame rate" value={node.config.fps} onChange={event => update({ fps: +event.target.value })}><option value={24}>24 FPS</option><option value={30}>30 FPS</option></select></label></div>
      <div className="workflow-output-clips"><h4>Playback order</h4>{clips.length ? <ol aria-label="Output clip order">{clips.map((edge, index) => {
        const label = project.workflow!.nodes.find(source => source.id === edge.fromNodeId)!.label;
        return <li key={edge.id}><span>{label}</span><div><button type="button" className="icon-button" aria-label={`Move ${label} earlier`} disabled={index === 0} onClick={() => moveClip(index, -1)}><ArrowUp size={14} /></button><button type="button" className="icon-button" aria-label={`Move ${label} later`} disabled={index === clips.length - 1} onClick={() => moveClip(index, 1)}><ArrowDown size={14} /></button></div></li>;
      })}</ol> : <p>Connect rendered shots or generated videos to choose their playback order.</p>}</div>
      <p>Join up to 16 clips into one downloadable MP4, up to 60 seconds. Framing and frame rate are matched across clips.</p>
      <p>Connected nodes run first. Unfinished Generate Video inputs submit provider requests.</p>
    </>}
    {uploading && <p role="status">Uploading appearance image…</p>}{error && <p role="alert" className="inline-error">{error}</p>}
  </fieldset>;
}
