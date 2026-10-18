import { Download } from 'lucide-react';
import { assetUrl } from '../core/api';
import type { CameraTake } from '../core/cameraTakes';
import { currentWorkflowRevision, type WorkflowNode } from '../core/workflow';
import WorkflowReferenceMedia from './WorkflowReferenceMedia';
import WorkflowVideo from './WorkflowVideo';

export default function WorkflowNodeMedia({ node, takes }: { node: WorkflowNode; takes?: CameraTake[] }) {
  if (node.type === 'reference') return <WorkflowReferenceMedia node={node} />;
  const video = currentWorkflowRevision(node)?.outputs.find(output => output.type === 'reference-video' || output.type === 'generated-video');
  const take = node.type === 'camera-take' ? takes?.find(take => take.id === node.config.takeId) : undefined;
  const assetId = video && (video.type === 'reference-video' || video.type === 'generated-video') ? video.assetId : take?.referenceAssetIds?.at(-1);
  if (!assetId) return null;
  const format = video && (video.type === 'reference-video' || video.type === 'generated-video') ? video.format : 'mp4';
  const downloadLabel = `Download ${node.label} ${format.toUpperCase()}`;
  return <div className="workflow-node-media nodrag nopan nowheel"><WorkflowVideo className="workflow-node-video" preload="metadata" src={assetUrl(assetId)} aria-label={`${node.label} preview`} onClick={event => event.stopPropagation()} /><a className="icon-button workflow-node-download workflow-media-download" href={assetUrl(assetId, true)} download onClick={event => event.stopPropagation()} aria-label={downloadLabel} title={downloadLabel}><Download size={16} /></a></div>;
}
