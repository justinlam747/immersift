import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { api } from '../core/api';
import { refinedPromptSchema } from '../core/outputPrompts';
import { PREPARED_MOTIONS } from '../core/preparedMotion';
import type { Project } from '../core/project';
import { studio, useStudioFields } from '../core/store';
import type { WorkflowNode } from '../core/workflow';
import { workflowMotionCharacterId } from '../core/workflowSession';
import WorkflowPromptInput from './WorkflowPromptInput';
import { WorkflowNodeSettingsDisclosure } from './WorkflowNodePrimitives';
import MotionApplicationControls from './MotionApplicationControls';

interface Props {
  node: Extract<WorkflowNode, { type: 'text-to-motion' }>;
  project: Project;
  disabled: boolean;
  canOptimize: boolean;
  onChange: (config: Record<string, unknown>) => void;
  primaryAction?: (busy: boolean, promptChanged?: boolean) => ReactNode;
}

export default function WorkflowTextMotionSettings({ node, project, disabled, canOptimize, onChange, primaryAction }: Props) {
  const { editingShotId } = useStudioFields('editingShotId');
  const request = useRef<AbortController | null>(null);
  const [optimizing, setOptimizing] = useState(false), [error, setError] = useState('');
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  const promptId = useId();
  const characters = project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const objectId = workflowMotionCharacterId(project, node.id);
  const character = characters.find(object => object.id === objectId);
  const controlsDisabled = disabled || optimizing;
  const promptText = promptDraft ?? node.config.prompt;
  const promptChanged = promptDraft !== null && promptDraft !== node.config.prompt;
  useEffect(() => {
    setOptimizing(false); setError(''); setPromptDraft(null);
    return () => { request.current?.abort(); request.current = null; };
  }, [project.id, node.id, editingShotId]);

  async function optimize() {
    if (disabled || !canOptimize || request.current) return;
    const current = studio.get(), source = current.project.workflow?.nodes.find(value => value.id === node.id);
    if (current.project.id !== project.id || source?.type !== 'text-to-motion' || !source.config.prompt.trim()) return;
    const target = workflowMotionCharacterId(current.project, source.id);
    if (!current.project.objects.some(object => object.id === target && object.kind === 'humanoid' && !object.hidden)) return;
    const controller = new AbortController(); request.current = controller;
    setOptimizing(true); setError('');
    try {
      const result = refinedPromptSchema.parse(await api.refineMotionPrompt(current.project, source.config.prompt, { objectId: target!, duration: source.config.duration }, controller.signal));
      const latest = studio.get(), latestNode = latest.project.workflow?.nodes.find(value => value.id === source.id);
      if (controller.signal.aborted || latest.project.id !== project.id || latest.editingShotId !== current.editingShotId) return;
      if (latestNode?.type !== 'text-to-motion' || latestNode.configRevision !== source.configRevision
        || !latest.project.objects.some(object => object.id === target && object.kind === 'humanoid' && !object.hidden)) throw new Error('Motion settings changed while optimizing. Your current prompt was kept; optimize again.');
      if (latest.exporting || latest.phoneControl || latest.preview || latest.project.workflow?.nodes.some(value => value.execution || value.status === 'running')) throw new Error('Finish the current capture or workflow run, then optimize again.');
      onChange({ prompt: result.prompt });
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The motion prompt could not be optimized.'); }
    finally { if (request.current === controller) { request.current = null; setOptimizing(false); } }
  }

  return <>
    <label className="field-label">Character<select aria-label="Motion character" value={objectId ?? ''} disabled={controlsDisabled || !characters.length} onChange={event => onChange({ objectId: event.target.value })}>
      {!character && <option value={objectId ?? ''}>{objectId ? 'Selected character unavailable' : 'Add a character first'}</option>}
      {characters.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
    </select></label>
    <MotionApplicationControls disabled={controlsDisabled} />
    <div className="workflow-node-prompt">
      <div className="workflow-node-prompt-heading"><label className="field-label" htmlFor={promptId}>Motion prompt</label><button type="button" className="icon-button prompt-icon-action" aria-label="Optimize motion prompt" title={canOptimize ? 'Optimize motion prompt' : 'Connect Gemini to optimize motion prompts'} aria-busy={optimizing} disabled={controlsDisabled || !canOptimize || !character || !promptText.trim()} onClick={() => void optimize()}>{optimizing ? <LoaderCircle size={16} className="prompt-action-spinner" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}</button></div>
      <WorkflowPromptInput key={`${project.id}:${node.id}`} id={promptId} aria-label="Motion prompt" rows={4} maxLength={4000} value={node.config.prompt} disabled={controlsDisabled} onInput={event => setPromptDraft(event.currentTarget.value)} onCommit={prompt => { onChange({ prompt }); setPromptDraft(null); }} placeholder="Describe the movement, direction and pace—for example, walk forward, stop, then wave with the right hand." />
      {optimizing && <p className="workflow-node-note" role="status">Optimizing motion prompt…</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
    <label className="field-label">Motion source<select disabled={controlsDisabled} aria-label="Motion source" value={node.config.model} onChange={event => onChange({ model: event.target.value })}><option value="prepared-clips">Existing animation clip · no provider needed</option><option value="fal-ai/hunyuan-motion">Hunyuan Motion · fal</option></select></label>
    {node.config.model === 'prepared-clips' && <><label className="field-label">Existing clip<select disabled={controlsDisabled} aria-label="Existing clip" value={node.config.fallbackClipId ?? 'idle'} onChange={event => onChange({ fallbackClipId: event.target.value })}>{PREPARED_MOTIONS.map(clip => <option key={clip} value={clip}>{clip}</option>)}</select></label><p className="workflow-node-note">Existing clips use the selected animation. Choose Hunyuan Motion to generate movement from your prompt.</p></>}
    {!character && <p className="workflow-node-note">Choose an available character to prepare this motion.</p>}
    {primaryAction?.(optimizing || !character || node.config.model === 'fal-ai/hunyuan-motion' && !promptText.trim(), promptChanged)}
    {character && <p className="workflow-node-note">Motion applies automatically when ready, asking before replacing existing motion. Apply motion reuses the prepared result.</p>}
    <WorkflowNodeSettingsDisclosure><label className="field-label">Motion duration<input disabled={controlsDisabled} aria-label="Motion duration" type="number" key={`${node.id}:${node.config.duration}`} defaultValue={node.config.duration} min={.5} max={10} step={.5} onBlur={event => { const duration = event.currentTarget.valueAsNumber; if (Number.isFinite(duration) && duration >= .5 && duration <= 10) onChange({ duration }); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label></WorkflowNodeSettingsDisclosure>
  </>;
}
