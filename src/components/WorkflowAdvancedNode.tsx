import { Activity, Boxes, Check, Film, GitCompareArrows, Play, UserRound } from 'lucide-react';
import { assetUrl, type Capabilities } from '../core/api';
import type { Project } from '../core/project';
import { currentWorkflowRevision, type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import WorkflowNodeSettings from './WorkflowNodeSettings';
import { WorkflowEmptyPreview } from './WorkflowNodePrimitives';
import WorkflowVideo from './WorkflowVideo';
import CameraTakeThumbnail from './CameraTakeThumbnail';
import { workflowMotionCharacterId } from '../core/workflowSession';
import WorkflowMotionPreview from './WorkflowMotionPreview';

interface Props {
  node: WorkflowNode;
  project: Project;
  disabled: boolean;
  busy?: boolean;
  capabilities?: Capabilities;
  change: (operation: (graph: WorkflowGraph) => WorkflowGraph) => void;
  onRun: (id: string, force?: boolean) => void;
  onCreateReferenceScene?: (assetId: string, nodeId: string) => Promise<void>;
  previewSignature?: string;
  onEditSplatReference?: () => void;
  onOpenScene?: () => void;
}

export default function WorkflowAdvancedNode({ node, project, disabled, busy = false, capabilities, change, onRun, onCreateReferenceScene, previewSignature, onEditSplatReference, onOpenScene }: Props) {
  const revision = currentWorkflowRevision(node);
  const comparison = revision?.outputs.find(output => output.type === 'comparison');
  const hasVideo = revision?.outputs.some(output => output.type === 'reference-video' || output.type === 'generated-video') || node.type === 'camera-take' && project.cameraTakes?.some(take => take.id === node.config.takeId && take.referenceAssetIds?.length);
  const blockedVideo = node.type === 'ai-generation' && !capabilities?.fal;
  const blockedMotion = node.type === 'text-to-motion' && node.config.model === 'fal-ai/hunyuan-motion' && !capabilities?.hunyuanMotion;
  const recovering = !!node.execution || node.status === 'running';
  const motionReady = node.type === 'text-to-motion' && node.status === 'completed' && revision?.outputs.some(output => output.type === 'motion');
  const motion = motionReady ? revision?.outputs.find(output => output.type === 'motion') : undefined;
  const motionCharacter = motion ? project.objects.find(object => object.id === workflowMotionCharacterId(project, node.id) && object.kind === 'humanoid' && !object.hidden) : undefined;
  const label = recovering ? 'Resume saved run' : node.type === 'reference-render' ? 'Render reference' : node.type === 'ai-generation' ? node.revisions.length ? 'Regenerate video' : 'Generate video' : node.type === 'text-to-motion' ? 'Prepare motion' : node.type === 'output' ? 'Compare branches' : 'Preview node';
  const emptyIcon = node.type === 'scene' ? <Boxes size={24} /> : node.type === 'character' ? <UserRound size={24} /> : node.type === 'text-to-motion' ? <Activity size={24} /> : node.type === 'output' ? <GitCompareArrows size={24} /> : <Film size={24} />;
  const emptyLabel = node.type === 'scene' ? 'Current scene and environment' : node.type === 'character' ? project.objects.find(object => object.id === node.config.objectId)?.name ?? 'Select a humanoid' : node.type === 'text-to-motion' ? motionReady ? `Motion ready for ${project.objects.find(object => object.id === workflowMotionCharacterId(project, node.id))?.name ?? 'your character'}` : 'Prepare a motion for your humanoid' : node.type === 'output' ? 'Compare reference and generated videos' : node.type === 'reference-render' ? 'Render your scene as a reference' : node.type === 'camera-take' ? 'Choose a recorded camera take' : 'Your generated video appears here';
  const take = node.type === 'camera-take' ? project.cameraTakes?.find(take => take.id === node.config.takeId) : undefined;
  const appearanceAsset = node.type === 'ai-generation' ? node.config.appearanceAssetIds[0] : undefined;
  const primaryAction = (locallyBusy: boolean, promptChanged = false) => {
    const applyMotion = motionReady && !promptChanged;
    return <div className="workflow-node-actions"><button type="button" className="button primary" disabled={locallyBusy || busy || blockedVideo || (!applyMotion && blockedMotion) || (applyMotion && disabled)} onClick={() => onRun(node.id, node.status === 'completed')}>{applyMotion ? <Check size={16} /> : <Play size={16} />}{applyMotion ? 'Apply motion' : label}</button></div>;
  };

  if (node.type === 'splat-reference') return <div className="workflow-inline-controls nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
    <div className="workflow-node-preview">{project.environment?.thumbnailAssetId ? <img src={assetUrl(project.environment.thumbnailAssetId)} alt="Splat environment preview" /> : <WorkflowEmptyPreview icon={<Boxes size={24} />}>Build a splat from scene references</WorkflowEmptyPreview>}</div>
    <p className="workflow-node-note">Uses this project's scene references. Add images or video, analyze the scene, and generate a Marble environment.</p>
    <div className="workflow-node-actions"><button className="button primary" disabled={disabled || busy} onClick={onEditSplatReference}>Edit scene references</button>{project.environment && <button className="button secondary" disabled={disabled || busy} onClick={onOpenScene}>Open scene</button>}</div>
    <p className="workflow-node-note">Connect Scene to a Reference Render. Video references use sampled frames.</p>
  </div>;
  return <div className="workflow-inline-controls workflow-advanced-node nodrag nopan nowheel" onKeyDown={event => event.stopPropagation()}>
    {node.type !== 'reference' && <>
      {motion?.type === 'motion' && motionCharacter ? <div className="workflow-node-preview"><WorkflowMotionPreview key={`${node.id}:${motion.animation.id}`} animation={motion.animation} character={motionCharacter} /></div> : hasVideo ? <div className="workflow-node-preview"><WorkflowNodeMedia node={node} takes={project.cameraTakes} /></div> : take ? <div className="workflow-node-preview workflow-take-image"><CameraTakeThumbnail take={take} project={project} signature={previewSignature ?? project.id} /></div> : appearanceAsset ? <div className="workflow-node-preview"><img src={assetUrl(appearanceAsset)} alt={`${node.label} appearance reference`} loading="lazy" decoding="async" /></div> : comparison?.type === 'comparison' ? <div className="workflow-node-preview workflow-comparison-preview">{comparison.referenceAssetId && <WorkflowVideo preload="none" src={assetUrl(comparison.referenceAssetId)} aria-label={`${node.label} reference preview`} />}{(comparison.selectedAssetId ?? comparison.outputAssetIds[0]) && <WorkflowVideo preload="none" src={assetUrl(comparison.selectedAssetId ?? comparison.outputAssetIds[0])} aria-label={`${node.label} result preview`} />}</div> : <div className="workflow-node-preview"><WorkflowEmptyPreview icon={emptyIcon}>{emptyLabel}</WorkflowEmptyPreview></div>}
    </>}
    <WorkflowNodeSettings key={node.id} node={node} project={project} disabled={disabled} change={change} onCreateReferenceScene={onCreateReferenceScene} canOptimize={!!capabilities?.gemini} primaryAction={node.type !== 'reference' ? primaryAction : undefined} />
    {blockedVideo && capabilities && <p className="workflow-node-note inline-error">Configure fal on the server to generate video.</p>}
    {blockedMotion && !motionReady && capabilities && <p className="workflow-node-note inline-error">Choose an existing clip or configure Hunyuan Motion on the server.</p>}
  </div>;
}
