import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, Trash2 } from 'lucide-react';
import { api, assetUrl } from '../core/api';
import { studio } from '../core/store';
import type { DirectorAgentProject, DirectorAgentSettings, DirectorMemory, DirectorTake } from '../core/directorAgent';
import './director-agent.css';

interface Props {
  projectId: string;
  settings: DirectorAgentSettings;
  onSettings: (settings: DirectorAgentSettings) => void;
  disabled: boolean;
  onApplyTake: (take: DirectorTake) => void;
  refreshKey?: string;
}

const criterionLabels = { fidelity: 'Brief fidelity', composition: 'Composition', appearance: 'Appearance', artifacts: 'Visual quality', shot: 'Camera shot' };

function MemoryRow({ memory, disabled, onSave, onForget }: {
  memory: DirectorMemory;
  disabled: boolean;
  onSave: (text: string, locked: boolean) => void;
  onForget: () => void;
}) {
  const [text, setText] = useState(memory.text), [locked, setLocked] = useState(memory.locked);
  const changed = text.trim() !== memory.text || locked !== memory.locked;
  return <article className="director-memory-row" aria-label={`Memory: ${memory.text}`}>
    <div className="director-agent-caption">{memory.source === 'user' ? 'Your preference' : 'Assessment lesson'}{memory.locked && <span><LockKeyhole size={11} /> Locked</span>}</div>
    <textarea aria-label={`Edit memory ${memory.text}`} rows={2} maxLength={1000} value={text} disabled={disabled} onChange={event => setText(event.target.value)} />
    <div className="director-agent-row">
      <label className="director-agent-check"><input type="checkbox" checked={locked} disabled={disabled} onChange={event => setLocked(event.target.checked)} />Lock memory</label>
      <button type="button" className="director-agent-button" disabled={disabled || !changed || !text.trim()} onClick={() => onSave(text.trim(), locked)}>Save</button>
      <button type="button" className="director-agent-icon" aria-label={`Forget memory ${memory.text}`} disabled={disabled} onClick={onForget}><Trash2 size={14} /></button>
    </div>
  </article>;
}

function TakeRow({ take, index, disabled, onFeedback, onApply }: {
  take: DirectorTake;
  index: number;
  disabled: boolean;
  onFeedback: (rating: number | undefined, feedback: string) => void;
  onApply: () => void;
}) {
  const [rating, setRating] = useState(take.rating), [feedback, setFeedback] = useState(take.feedback ?? '');
  const changed = rating !== take.rating || feedback !== (take.feedback ?? '');
  return <details className="director-take">
    <summary>Take {index + 1}<span>{take.status}</span></summary>
    <div className="director-agent-stack">
      {take.environment?.thumbnailAssetId && <img className="director-take-image" src={assetUrl(take.environment.thumbnailAssetId)} alt={`Take ${index + 1} environment preview`} loading="lazy" />}
      <p className="director-take-brief">{take.brief}</p>
      <details className="director-take-provenance"><summary>Prompt and inputs</summary><div className="director-agent-stack">
        <p className="director-take-prompt">{take.prompt}</p>
        <p className="director-agent-copy">{take.strategy === 'faithful' ? 'Faithful reconstruction' : 'Creative direction'} · {take.quality === 'draft' ? 'Draft' : 'Standard'} · {take.model} · approximately ${take.estimatedCostUsd.toFixed(2)}</p>
        <p className="director-agent-copy">Created {new Date(take.createdAt).toLocaleString()}</p>
        {take.environment?.provenance.worldId && <p className="director-agent-copy">World: {take.environment.provenance.worldId}</p>}
        {take.referenceAssetIds.length > 0 && <div className="director-take-references">{take.referenceAssetIds.map((id, refIndex) => <img key={id} src={assetUrl(id)} alt={`Take ${index + 1} reference ${refIndex + 1}`} loading="lazy" />)}</div>}
      </div></details>
      {take.assessment ? <section className="director-take-assessment" aria-label={`Take ${index + 1} assessment`}>
        <p>{take.assessment.summary}</p><p className="director-agent-copy">{take.assessment.confidence} confidence · Saved assessment of the captured scene</p>
        <dl>{take.assessment.criteria.map((item, criterionIndex) => <div key={`${item.criterion}-${criterionIndex}`}><dt>{criterionLabels[item.criterion]} <span>{item.score}/5</span></dt><dd>{item.evidence}</dd></div>)}</dl>
        {take.assessment.suggestions.length > 0 && <><h4>Suggested improvements</h4><ul>{take.assessment.suggestions.map((suggestion, suggestionIndex) => <li key={suggestionIndex}>{suggestion}</li>)}</ul></>}
        {take.assessment.improvedPrompt && <details className="director-take-provenance"><summary>Suggested next prompt</summary><p className="director-take-prompt">{take.assessment.improvedPrompt}</p></details>}
      </section> : <p className="director-agent-copy">{take.status === 'completed' ? 'No visual assessment saved yet.' : 'Assessment is available after the scene is generated.'}</p>}
      <label>Rate take {index + 1}<select aria-label={`Rate take ${index + 1}`} disabled={disabled} value={rating ?? ''} onChange={event => setRating(event.target.value ? Number(event.target.value) : undefined)}><option value="" disabled={take.rating !== undefined}>Unrated</option>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} / 5</option>)}</select></label>
      <label>Feedback<textarea aria-label={`Feedback for take ${index + 1}`} maxLength={1000} rows={2} disabled={disabled} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder="What should the Director keep or change?" /></label>
      <div className="director-agent-row"><button type="button" className="director-agent-button" disabled={disabled || !changed} onClick={() => onFeedback(rating, feedback.trim())}>Save feedback</button><button type="button" className="director-agent-button" disabled={disabled || take.status !== 'completed' || !take.environment} onClick={onApply}>Apply take {index + 1}</button></div>
    </div>
  </details>;
}

export default function DirectorAgentOptions({ projectId, settings, onSettings, disabled, onApplyTake, refreshKey }: Props) {
  const [project, setProject] = useState<DirectorAgentProject | null>(null), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [pending, setPending] = useState(false), [newMemory, setNewMemory] = useState('');
  const scope = useRef({ projectId }), mutations = useRef(new Set<AbortController>()), read = useRef<AbortController | null>(null);
  if (scope.current.projectId !== projectId) scope.current = { projectId };

  useEffect(() => {
    const controller = new AbortController(), activeScope = scope.current;
    read.current = controller;
    setLoading(true); setError('');
    void api.directorAgentProject(projectId, controller.signal).then(value => {
      if (!controller.signal.aborted && scope.current === activeScope) setProject(value);
    }).catch(reason => {
      if (!controller.signal.aborted && scope.current === activeScope) setError(reason instanceof Error ? reason.message : 'Could not load Director memory and takes.');
    }).finally(() => { if (!controller.signal.aborted && scope.current === activeScope) setLoading(false); });
    return () => controller.abort();
  }, [projectId, refreshKey]);

  useEffect(() => {
    setNewMemory(''); setPending(false); setProject(null);
    const activeMutations = mutations.current;
    return () => { activeMutations.forEach(controller => controller.abort()); activeMutations.clear(); };
  }, [projectId]);

  async function mutate(action: (signal: AbortSignal) => Promise<DirectorAgentProject>, onSuccess?: () => void) {
    if (pending || disabled || mutations.current.size || studio.get().project.id !== projectId) return;
    studio.persistNow();
    const activeScope = scope.current, controller = new AbortController();
    read.current?.abort(); setLoading(false);
    mutations.current.add(controller); setPending(true); setError('');
    try {
      const value = await action(controller.signal);
      if (!controller.signal.aborted && scope.current === activeScope) { setProject(value); onSuccess?.(); }
    } catch (reason) {
      if (!controller.signal.aborted && scope.current === activeScope) setError(reason instanceof Error ? reason.message : 'Could not save this change.');
    } finally {
      mutations.current.delete(controller);
      if (!controller.signal.aborted && scope.current === activeScope) setPending(false);
    }
  }

  const current = project?.projectId === projectId ? project : null, locked = disabled || pending;
  function update(patch: Partial<DirectorAgentSettings>) { onSettings({ ...settings, ...patch }); }
  return <section className="director-agent-options" aria-label="Director agent options">
    <label>Mode<select aria-label="Director mode" value={settings.mode} disabled={disabled} onChange={event => update({ mode: event.target.value as DirectorAgentSettings['mode'] })}><option value="explore">Explore</option><option value="generate">Generate once</option><option value="iterate">Iterate</option></select></label>
    <p className="director-agent-copy">{settings.mode === 'explore' ? 'Inspect the scene and refine prompts without generating a world.' : settings.mode === 'iterate' ? 'Generate and assess alternatives within your attempt and cost limits.' : 'Generate one requested world, assess it, and suggest improvements.'}</p>
    <label>Prompt strategy<select aria-label="Director prompt strategy" value={settings.strategy} disabled={disabled} onChange={event => update({ strategy: event.target.value as DirectorAgentSettings['strategy'] })}><option value="faithful">Faithful reconstruction</option><option value="creative">Creative direction</option></select></label>
    <label className="director-agent-check"><input type="checkbox" checked={settings.memoryEnabled} disabled={disabled} onChange={event => update({ memoryEnabled: event.target.checked })} />Use project memory</label>
    {settings.mode === 'iterate' && <div className="director-agent-limits"><label>Attempt limit<select aria-label="Director attempt limit" value={settings.maxAttempts} disabled={disabled} onChange={event => update({ maxAttempts: Number(event.target.value) })}>{[1, 2, 3].map(attempts => <option key={attempts} value={attempts}>{attempts}</option>)}</select></label><label>Cost limit (USD)<input aria-label="Director cost limit USD" type="number" min="0.2" max="25" step="0.2" value={settings.maxCostUsd} disabled={disabled} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= .2 && value <= 25) update({ maxCostUsd: value }); }} /></label></div>}
    {error && <p className="director-agent-error" role="alert">{error}</p>}
    <details className="director-agent-disclosure"><summary>Project memory{current && <span>{current.memories.length}</span>}</summary><div className="director-agent-stack">
      <p className="director-agent-copy">Preferences and lessons are saved for this project. Locked memories keep your corrections in place.</p>
      {loading && !current && <p className="director-agent-copy" role="status">Loading project memory…</p>}
      {current && !current.memories.length && <p className="director-agent-copy">No saved memories yet.</p>}
      {current?.memories.map(memory => <MemoryRow key={`${memory.id}:${memory.updatedAt}`} memory={memory} disabled={locked || !current.constraints.canEdit} onSave={(text, lockedMemory) => void mutate(signal => api.directorRemember(projectId, { id: memory.id, text, kind: memory.kind, locked: lockedMemory }, signal))} onForget={() => void mutate(signal => api.directorForget(projectId, memory.id, signal))} />)}
      <label>New memory<textarea aria-label="New Director memory" placeholder="For example: preserve the product and room layout." value={newMemory} maxLength={1000} rows={2} disabled={locked || !current?.constraints.canEdit} onChange={event => setNewMemory(event.target.value)} /></label>
      <button type="button" className="director-agent-button" disabled={locked || !current?.constraints.canEdit || !newMemory.trim()} onClick={() => void mutate(signal => api.directorRemember(projectId, { text: newMemory.trim(), kind: 'preference', locked: true }, signal), () => setNewMemory(''))}>Remember</button>
      {current?.summary && <details className="director-take-provenance"><summary>Conversation summary</summary><p className="director-agent-copy">{current.summary}</p></details>}
    </div></details>
    <details className="director-agent-disclosure"><summary>Saved takes{current && <span>{current.takes.length}</span>}</summary><div className="director-agent-stack">
      {loading && !current && <p className="director-agent-copy" role="status">Loading saved takes…</p>}
      {current && !current.takes.length && <p className="director-agent-copy">Generated worlds and your feedback will appear here.</p>}
      {current?.takes.map((take, index) => <TakeRow key={`${take.id}:${take.rating}:${take.feedback}`} take={take} index={index} disabled={locked || !current.constraints.canEdit} onFeedback={(rating, feedback) => void mutate(signal => api.directorTakeFeedback(projectId, take.id, { rating, feedback }, signal))} onApply={() => onApplyTake(take)} />)}
    </div></details>
  </section>;
}
