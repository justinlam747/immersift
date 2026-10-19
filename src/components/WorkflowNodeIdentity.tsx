import { Box, Camera, Clapperboard, Download, Film, Image, Layers, PersonStanding, ScanLine, Sparkles, Trees } from 'lucide-react';
import { WORKFLOW_NODE_LABELS, type WorkflowNode, type WorkflowNodeType } from '../core/workflow';

const icons = { take: Clapperboard, generated: Film, object: Box, scene: Trees, 'splat-reference': Trees, character: PersonStanding, 'text-to-motion': PersonStanding, 'video-to-motion': PersonStanding, 'camera-take': Camera, 'reference-render': ScanLine, reference: Image, 'ai-generation': Sparkles, output: Layers, 'video-output': Download } satisfies Record<WorkflowNodeType, typeof Box>;
const statuses = { completed: 'Ready', pending: 'Not run', running: 'Running', stale: 'Needs update', failed: 'Failed' };

export default function WorkflowNodeIdentity({ node }: { node: WorkflowNode }) {
  const Icon = icons[node.type];
  return <><Icon size={16} aria-hidden="true" /><strong title={`${WORKFLOW_NODE_LABELS[node.type]} · ${node.label}`}>{node.label}</strong><span className={`workflow-status ${node.status}`}>{statuses[node.status]}</span></>;
}
