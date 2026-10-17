import { useEffect, useRef, useState } from 'react';
import { Film, Upload } from 'lucide-react';
import { api, assetUrl } from '../core/api';
import { studio } from '../core/store';
import { currentWorkflowRevision, updateWorkflowNode, type WorkflowNode } from '../core/workflow';
import { addWorkflowVideoMotion, previewWorkflowMotion } from '../core/workflowSession';
import { cancelVideoMotion } from '../scene/videoMotion';
import type { CreativeNodeActions } from './WorkflowCreativeNode';
import { WorkflowEmptyPreview } from './WorkflowNodePrimitives';

export default function WorkflowVideoMotionNode({ node, actions }: { node: WorkflowNode<'video-to-motion'>; actions: CreativeNodeActions }) {
  const [uploading, setUploading] = useState(false), mounted = useRef(true);
  const { project } = actions, running = node.status === 'running';
  const blocked = actions.disabled || uploading;
  const ready = node.status === 'completed' && currentWorkflowRevision(node)?.outputs.some(output => output.type === 'motion');
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function upload(file?: File) {
    if (!file) return;
    setUploading(true); actions.report('');
    try {
      if (file.size > 50_000_000 || !/\.(mp4|mov|webm)$/i.test(file.name)) throw new Error('Choose an MP4, MOV or WebM under 50 MB and 10 seconds.');
      const asset = await api.uploadMotionVideo(file);
      if (!mounted.current || studio.get().project.id !== project.id) return;
      actions.change(graph => {
        if (graph.nodes.some(value => value.execution || value.status === 'running')) throw new Error('Finish the current workflow run, then upload the video again.');
        return graph.nodes.some(value => value.id === node.id) ? updateWorkflowNode(graph, node.id, { videoAssetId: asset.id }) : graph;
      });
    } catch (error) { if (mounted.current && studio.get().project.id === project.id) actions.report((error as Error).message); }
    finally { if (mounted.current) setUploading(false); }
  }
  function showMotion(add = false) {
    try {
      if (add) addWorkflowVideoMotion(node.id);
      else studio.patch({ preview: previewWorkflowMotion(studio.get().project, node.id), time: 0, playing: true, loop: true });
      actions.openScene?.();
    } catch (error) { actions.report((error as Error).message); }
  }
  return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
    <div className="workflow-node-preview">{node.config.videoAssetId ? <video className="workflow-node-video" aria-label="Motion reference preview" src={assetUrl(node.config.videoAssetId)} controls preload="metadata" playsInline /> : <WorkflowEmptyPreview icon={<Film size={28} />}>Add a short movement reference</WorkflowEmptyPreview>}</div>
    <label className={`button secondary workflow-upload-button ${blocked ? 'is-disabled' : ''}`}><Upload size={16} />{uploading ? 'Uploading video…' : node.config.videoAssetId ? 'Replace reference video' : 'Upload reference video'}<input className="sr-only" type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" aria-label="Motion reference video" disabled={blocked} onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label>
    <label className="field-label">Humanoid<select aria-label="Video motion humanoid" disabled={blocked} value={node.config.objectId} onChange={event => actions.change(graph => updateWorkflowNode(graph, node.id, { objectId: event.target.value }))}>{!project.objects.some(object => object.id === node.config.objectId && object.kind === 'humanoid' && !object.hidden) && <option value={node.config.objectId}>Choose a humanoid</option>}{project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).map(object => <option value={object.id} key={object.id}>{object.name}</option>)}</select></label>
    <p className="workflow-node-note">One person, upper or full body, stationary camera · 0.5–10 seconds. Keep shoulders and moving head or arms visible. Motion is smoothed and stays in place; hidden body parts hold their last pose. Fingers and object contact are not captured.</p>
    <div className="workflow-node-actions"><button className="button primary" disabled={uploading || actions.busy || !node.config.videoAssetId || (!running && actions.disabled)} onClick={() => actions.run(node.id, ready)}> {running ? 'Resume extraction' : ready ? 'Extract again' : 'Extract motion'}</button>{running && <button className="button secondary" onClick={() => cancelVideoMotion(project.id, node.id)}>Cancel extraction</button>}</div>
    {running && <p role="status" className="workflow-node-note">Extracting body motion on this computer…</p>}
    {ready && <div className="workflow-node-actions"><button className="button secondary" disabled={blocked} onClick={() => showMotion()}>Preview on humanoid</button><button className="button primary" disabled={blocked} onClick={() => showMotion(true)}>Add to timeline</button></div>}
  </div>;
}
