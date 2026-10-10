import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, MapPin, Mic, MicOff, Minus, Play, RefreshCw, Send, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { studio, useStudio } from '../core/store';
import { directorSession, useDirector } from '../core/directorSession';
import { autosaveKeyframeTargets, directorAssetsReady } from '../core/director';
import { sceneSignature } from '../core/proposals';
import { api, type Capabilities } from '../core/api';
import { hasTarget, sceneCameras } from '../core/project';
import { environmentCost } from '../core/environment';
import DirectorProgress from './DirectorProgress';
import DirectorReferences, { GenerationInputs, ReferenceThumbnails } from './DirectorReferences';
import './director.css';

export default function DirectorPanel({ open, active, onOpen, onClose }: { open: boolean; active: boolean; onOpen: () => void; onClose: () => void }) {
  const editor = useStudio(), session = useMemo(() => directorSession(editor.project.id), [editor.project.id]);
  const state = useDirector(session), [text, setText] = useState(''), [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const messages = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const update = () => session.setActive(active && !document.hidden);
    update(); document.addEventListener('visibilitychange', update);
    return () => { session.setActive(false); document.removeEventListener('visibilitychange', update); };
  }, [session, active]);
  useEffect(() => { if (open) { let live = true; api.capabilities().then(value => { if (live) setCapabilities(value); }).catch(() => {}); return () => { live = false; }; } }, [open]);
  useEffect(() => { messages.current?.scrollTo({ top: messages.current.scrollHeight }); }, [state.messages, state.proposal, open]);
  const proposal = state.proposal, execution = state.execution;
  const signature = useMemo(() => sceneSignature(editor.project), [editor.project]);
  const pending = proposal && !['applied', 'cancelled'].includes(proposal.status);
  const autosave = pending ? autosaveKeyframeTargets(editor.project, proposal.actions) : [];
  const stale = pending && (state.needsReview || proposal.baseSignature !== signature);
  const working = execution?.status === 'running';
  const objects = editor.project.objects.filter(object => !object.hidden);
  const targetId = state.targetObjectId && hasTarget(editor.project, state.targetObjectId) ? state.targetObjectId : '';
  const voiceOn = state.voice !== 'off', micOn = voiceOn && !state.microphoneMuted, speechLocked = state.voice === 'speaking';
  const canPreview = pending && !stale && !working && directorAssetsReady(proposal.actions, execution);
  async function send(value = text) {
    if (state.uploading || state.busy || speechLocked) return;
    if (!value.trim() && !state.references.length) return;
    setText('');
    try { await session.send(value); } catch { /* The session presents actionable errors. */ }
  }
  function pick() {
    studio.patch({ directorPicking: !editor.directorPicking, preview: null, playing: false, selectionActive: false, camera: 'orbit' });
  }
  if (!active) return null;
  if (!open) return voiceOn ? <div className="director-dock" role="region" aria-label="Director voice controls"><button onClick={onOpen}><span className={`director-voice-dot ${state.voice}`} /><Mic size={16} /><span>Director · {state.voice}</span></button><button aria-label={micOn ? 'Mute director microphone' : 'Unmute director microphone'} aria-pressed={micOn} onClick={session.toggleMicrophone}>{micOn ? <Mic size={17} /> : <MicOff size={17} />}</button><button aria-label="Stop director voice" onClick={session.stopVoice}><X size={17} /></button></div> : null;
  return <aside className="assistant-panel director-panel" aria-label="Director">
    <div className="panel-heading"><div><span className="eyebrow"><Sparkles size={12} />{editor.project.demo ? 'Demo cache' : 'Gemini'}</span><h2>Director</h2></div><div className="director-heading-actions"><button className="icon-button" aria-label="Clear director chat" title="Clear conversation and pending proposal" disabled={state.busy || (!state.references.length && !state.messages.length && !proposal && !execution && !state.error && !voiceOn)} onClick={() => { setText(''); session.clear(); input.current?.focus(); }}><Trash2 size={16} /></button><button className="icon-button" aria-label="Minimize director" onClick={onClose}><Minus size={18} /></button><button className="icon-button" aria-label="Close director" onClick={() => { session.stopVoice(); studio.patch({ preview: null, directorPicking: false }); onClose(); }}><X size={19} /></button></div></div>
    <div className="director-messages" ref={messages} role="log" aria-label="Director conversation" aria-live="polite">
      {!state.messages.length && <div className="director-welcome"><h3>What are we making?</h3><p>{state.yolo ? 'Describe a change. I will apply it directly.' : 'Build a scene, direct a performance, or frame a shot.'}</p><div className="director-examples">{[{ label: 'Add a prop', prompt: 'Add a desk here' }, { label: 'Animate', prompt: 'Make the character wave' }, { label: 'Find a shot', prompt: 'Frame the character with the camera' }].map(({ label, prompt }) => <button key={prompt} onClick={() => { setText(prompt); input.current?.focus(); }}>{label}</button>)}</div></div>}
      {state.messages.map(message => <div key={message.id} className={`director-message ${message.role}`}><span>{message.role === 'assistant' ? 'Director' : 'You'}</span><p>{message.text}</p>{!!message.references?.length && <ReferenceThumbnails references={message.references} />}</div>)}
      {state.voice === 'speaking' && <div className="director-thinking" role="status"><Play size={15} /> Director is speaking...</div>}
    </div>
    <DirectorProgress state={state} onCheck={() => void session.checkProgress()} />
    {pending && <section className="director-proposal" aria-label="Director proposal"><div className="director-proposal-title"><span><Sparkles size={15} />{working ? 'Approved changes' : stale ? 'Scene changed · review needed' : 'Ready for your approval'}</span><small>{proposal.actions.length} {proposal.actions.length === 1 ? 'action' : 'actions'}</small></div><p>{proposal.summary}</p>
      {proposal.actions.some(action => action.kind === 'generate_environment') && <p className="panel-copy">Environment estimate: ${proposal.actions.reduce((total, action) => total + (action.kind === 'generate_environment' ? environmentCost(action.quality).usd : 0), 0).toFixed(2)} USD. Prop generation is additional; its estimate is unavailable. Review the generated set before applying.</p>}
      {autosave.length > 0 && <small className="director-autosave-note">Existing keyframes on {autosave.join(', ')} will be saved as an animation block first, then director motion is added.</small>}
      <GenerationInputs actions={proposal.actions} />
      <div className="director-proposal-actions">
        {!working && <button className="button primary" disabled={state.busy || speechLocked || studio.directorBusy()} onClick={() => void session.decide(stale ? 'refresh' : 'approve')}>{stale ? <RefreshCw size={14} /> : <Check size={14} />}{stale ? 'Refresh & review' : execution?.status === 'failed' ? 'Retry preparation' : proposal.actions.some(action => action.kind === 'generate_environment') && !directorAssetsReady(proposal.actions, execution) ? 'Generate set' : 'Apply'}</button>}
        {canPreview && <button className="button secondary" disabled={state.busy || speechLocked} onClick={() => editor.preview ? studio.patch({ preview: null }) : session.preview()}><Play size={13} />{editor.preview ? 'End preview' : 'Preview'}</button>}
        {!working && <button className="button secondary" disabled={state.busy || speechLocked} onClick={() => { input.current?.focus(); setText('Change the plan: '); }}>Revise</button>}
        <button className="button secondary" disabled={state.busy || speechLocked} onClick={() => void session.decide('cancel')}>Cancel</button>
      </div>
    </section>}
    {execution?.status === 'applied' && <div className="director-applied"><span><Check size={14} />{execution.proposal.actions.every(action => action.kind === 'set_placement') ? 'Marker placed' : 'Changes applied'}</span>{execution.proposal.actions.some(action => action.kind !== 'set_placement') && <button disabled={!editor.undoCount} onClick={studio.undo}><Undo2 size={14} /> Undo</button>}</div>}
    {state.error && <div className="director-error" role="alert"><div><p>{state.error}</p></div><button aria-label="Dismiss director error" onClick={session.clearError}><X size={14} /></button></div>}
    {capabilities && !capabilities.director && <p className="director-config" role="status">{editor.project.demo ? 'Cached demo commands are ready. Unmatched requests and voice need a Gemini connection.' : 'Director needs a Gemini connection. Set GEMINI_API_KEY on the local server, then restart it.'}</p>}
    <form className="director-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      <DirectorReferences session={session} disabled={state.busy || state.uploading || speechLocked} />
      <textarea ref={input} aria-label="Message director" placeholder={speechLocked ? 'Wait for Director to finish speaking...' : 'Describe your scene or next change...'} value={text} maxLength={4000} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} disabled={state.busy || speechLocked} rows={2} />
      <details className="director-options"><summary>Options</summary><div className="director-options-content">
    <div className="director-target"><label>Target object<select aria-label="Director target object" value={targetId} disabled={state.busy || working || speechLocked} onChange={event => session.setTarget(event.target.value || null)}><option value="">Automatic — match the request</option>{objects.map(object => <option key={object.id} value={object.id}>{object.name}{object.kind === 'humanoid' ? ' · Character' : ' · Object'}</option>)}{sceneCameras(editor.project).map(camera => <option key={camera.id} value={camera.id}>{camera.name}</option>)}</select></label>{targetId && state.messages.length > 0 && !working && execution?.status !== 'applied' && <button type="button" className="button secondary" disabled={state.busy || speechLocked} onClick={() => void session.useTarget()}>Use for this request</button>}</div>
    <div className="director-context"><button type="button" className={editor.directorPicking ? 'is-picking' : ''} onClick={pick} disabled={editor.exporting || editor.phoneControl}><MapPin size={14} />{editor.directorPicking ? 'Click the floor...' : editor.directorPlacement ? 'Placement point set' : 'Pick placement point'}</button>{editor.directorPlacement && <button type="button" aria-label="Clear placement point" onClick={() => studio.patch({ directorPlacement: null, directorPicking: false })}><X size={13} /></button>}</div>
        <label className="director-quality">Environment quality<select aria-label="Director environment quality" value={state.environmentQuality} disabled={state.busy || state.uploading || speechLocked} onChange={event => session.setEnvironmentQuality(event.target.value as 'standard' | 'draft')}><option value="standard">Standard</option><option value="draft">Draft</option></select><span>${environmentCost(state.environmentQuality).usd.toFixed(2)} / environment</span></label>
      </div></details>
      <div className="director-composer-actions"><button type="button" className={`director-mic ${micOn ? 'is-on' : ''}`} aria-label={voiceOn ? micOn ? 'Mute director microphone' : 'Unmute director microphone' : 'Start director voice'} aria-pressed={micOn} disabled={!voiceOn && capabilities?.directorVoice === false} onClick={() => voiceOn ? session.toggleMicrophone() : void session.startVoice()}>{micOn ? <Mic size={17} /> : <MicOff size={17} />}<span>{voiceOn ? state.microphoneMuted ? 'Mic muted' : state.voice : 'Voice'}</span></button><label className="director-yolo" title="Apply requests without approval"><input type="checkbox" aria-label="YOLO mode" checked={state.yolo} onChange={event => session.setYolo(event.target.checked)} />YOLO</label><button type="submit" className="director-send" aria-label="Send to director" disabled={!text.trim() && !state.references.length || state.busy || state.uploading || speechLocked || capabilities?.director === false && !editor.project.demo}><Send size={16} /></button></div>
    </form>
  </aside>;
}
