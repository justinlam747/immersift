import { useEffect, useMemo, useRef, useState } from 'react';
import { LoaderCircle, MapPin, Mic, MicOff, Minus, Play, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import { studio, useStudioFields } from '../core/store';
import { directorSession, useDirector } from '../core/directorSession';
import { api, type Capabilities } from '../core/api';
import { hasTarget, sceneCameras } from '../core/project';
import { MAX_ENVIRONMENT_REFERENCES, environmentCost } from '../core/environment';
import { sceneConditioningIds } from '../core/sceneKnowledge';
import DirectorReferences from './DirectorReferences';
import DirectorMessage from './DirectorMessage';
import DirectorAgentOptions from './DirectorAgentOptions';
import SceneLookControls from './SceneLookControls';
import './director.css';

export default function DirectorPanel({ open, active, onOpen, onClose }: { open: boolean; active: boolean; onOpen: () => void; onClose: () => void }) {
  const editor = useStudioFields('project', 'directorPicking', 'exporting', 'phoneControl', 'directorPlacement'), session = useMemo(() => directorSession(editor.project.id), [editor.project.id]);
  const state = useDirector(session), [text, setText] = useState(''), [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const messages = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const [draggingImages, setDraggingImages] = useState(false);
  const [promptCandidate, setPromptCandidate] = useState('');
  useEffect(() => setPromptCandidate((state.agentDetails?.refinedPrompt ?? '').slice(0, 3900)), [state.agentDetails?.refinedPrompt, editor.project.id]);
  const dragDepth = useRef(0);
  useEffect(() => {
    const update = () => {
      // Hiding the window stops voice, not the typed request already in flight.
      session.setActive(active);
      if (document.hidden) session.stopVoice();
    };
    update(); document.addEventListener('visibilitychange', update);
    return () => { session.setActive(false); document.removeEventListener('visibilitychange', update); };
  }, [session, active]);
  useEffect(() => { if (open) { let live = true; api.capabilities().then(value => { if (live) setCapabilities(value); }).catch(() => {}); return () => { live = false; }; } }, [open]);
  useEffect(() => { messages.current?.scrollTo({ top: messages.current.scrollHeight }); }, [state.messages, open]);
  const execution = state.execution;
  const knowledge = editor.project.sceneKnowledge;
  const environmentQuality = knowledge?.quality ?? state.environmentQuality;
  const conditioningCount = state.references.length || (knowledge ? sceneConditioningIds(knowledge).length : 0);
  const working = execution?.status === 'running';
  const objects = editor.project.objects.filter(object => !object.hidden);
  const targetId = state.targetObjectId && hasTarget(editor.project, state.targetObjectId) ? state.targetObjectId : '';
  const voiceOn = state.voice !== 'off', micOn = voiceOn && !state.microphoneMuted, speechLocked = state.voice === 'speaking';
  const thinking = state.messages.some(message => message.pending);
  async function send(value = text, readOnly = false) {
    if (state.uploading || state.busy || speechLocked) return;
    if (!value.trim() && !state.references.length) return;
    setText('');
    try { await session.send(value, readOnly); } catch { /* The session presents actionable errors. */ }
  }
  function pick() {
    studio.patch({ directorPicking: !editor.directorPicking, preview: null, playing: false, selectionActive: false, camera: 'orbit' });
  }
  if (!active) return null;
  if (!open) return voiceOn ? <div className="director-dock" role="region" aria-label="Director voice controls"><button onClick={onOpen}><span className={`director-voice-dot ${state.voice}`} /><Mic size={16} /><span>Director · {state.voice}</span></button><button aria-label={micOn ? 'Mute director microphone' : 'Unmute director microphone'} aria-pressed={micOn} onClick={session.toggleMicrophone}>{micOn ? <Mic size={17} /> : <MicOff size={17} />}</button><button aria-label="Stop director voice" onClick={session.stopVoice}><X size={17} /></button></div> : null;
  return <aside className={`assistant-panel director-panel${draggingImages ? ' is-dragging-images' : ''}`} aria-label="Director"
    onDragEnter={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); dragDepth.current += 1;
      if (!state.busy && !state.uploading && !speechLocked && state.references.length < MAX_ENVIRONMENT_REFERENCES) setDraggingImages(true);
    }}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = state.busy || state.uploading || speechLocked || state.references.length >= MAX_ENVIRONMENT_REFERENCES ? 'none' : 'copy';
    }}
    onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDraggingImages(false); }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); dragDepth.current = 0; setDraggingImages(false);
      if (!state.busy && !state.uploading && !speechLocked && state.references.length < MAX_ENVIRONMENT_REFERENCES) {
        const images = Array.from(event.dataTransfer.files).filter(file => ['image/png', 'image/jpeg', 'image/webp'].includes(file.type));
        if (images.length) void session.attachReferences(images);
      }
    }}>
    {draggingImages && <div className="director-drop-hint">Drop images to attach</div>}
    <div className="panel-heading"><div><span className="eyebrow"><Sparkles size={12} />Gemini</span><h2>Director</h2></div><div className="director-heading-actions"><button className="icon-button" aria-label="Clear director chat" title="Clear conversation and pending request" disabled={state.busy || (!state.references.length && !state.messages.length && !state.proposal && !execution && !state.error && !voiceOn)} onClick={() => { setText(''); session.clear(); input.current?.focus(); }}><Trash2 size={16} /></button><button className="icon-button" aria-label="Minimize director" onClick={onClose}><Minus size={18} /></button><button className="icon-button" aria-label="Close director" onClick={() => { session.stopVoice(); studio.patch({ preview: null, directorPicking: false }); onClose(); }}><X size={19} /></button></div></div>
    <div className="director-messages" ref={messages} role="log" aria-label="Director conversation" aria-live="polite">
      {!state.messages.length && <div className="director-welcome"><h3>What are we making?</h3><p>Describe a change and I’ll apply it directly.</p><div className="director-examples">{[{ label: 'Add a prop', prompt: 'Add a desk here' }, { label: 'Animate', prompt: 'Make the character wave' }, { label: 'Find a shot', prompt: 'Frame the character with the camera' }].map(({ label, prompt }) => <button key={prompt} onClick={() => { setText(prompt); input.current?.focus(); }}>{label}</button>)}</div></div>}
      {state.messages.map(message => <DirectorMessage key={message.id} message={message} />)}
      {state.voice === 'speaking' && <div className="director-thinking" role="status"><Play size={15} /> Director is speaking...</div>}
    </div>
    {capabilities && !capabilities.director && <p className="director-config" role="status">{'Director needs a Gemini connection. Set GEMINI_API_KEY on the local server, then restart it.'}</p>}
    <DirectorReferences session={session} disabled={state.busy || state.uploading || speechLocked} />
    {state.iterationActive && <div className="director-context" role="status">Comparing scene attempts<button type="button" onClick={session.cancelIteration}>Stop iteration</button></div>}
    {state.agentDetails && <details className="director-options"><summary>Director activity</summary><div className="director-options-content">
      {state.agentDetails.trace.map(tool => <p key={tool.id}>{tool.summary}{tool.status === 'failed' ? ' · failed' : ''}</p>)}
      {state.agentDetails.refinedPrompt && <label>Prompt candidate<textarea aria-label="Refined world prompt" value={promptCandidate} maxLength={3900} onChange={event => setPromptCandidate(event.target.value)} rows={3} /><span>{state.agentDetails.refinementReason}</span><button type="button" disabled={state.busy || working || speechLocked || !promptCandidate.trim()} onClick={() => { setText(`Generate a scene using this prompt: ${promptCandidate.slice(0, 3900)}`); input.current?.focus(); }}>Use this prompt</button></label>}
      {state.agentDetails.assessment && <p>{state.agentDetails.assessment.summary}</p>}
    </div></details>}
    <form className="director-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      <textarea ref={input} aria-label="Message director" placeholder={speechLocked ? 'Wait for Director to finish speaking...' : 'Describe your scene or next change...'} value={text} maxLength={4000} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} disabled={state.busy || speechLocked} rows={2} />
      <details className="director-options"><summary>Options</summary><div className="director-options-content">
        <DirectorAgentOptions projectId={editor.project.id} settings={state.agentSettings} onSettings={session.setAgentSettings} disabled={state.busy || state.uploading || speechLocked} onApplyTake={session.applyTake} refreshKey={String(state.agentRefresh)} />
        <SceneLookControls disabled={state.busy || state.uploading || speechLocked || working || state.iterationActive} onRequest={(value, readOnly) => void send(value, readOnly)} />
    <div className="director-target"><label>Target object<select aria-label="Director target object" value={targetId} disabled={state.busy || working || speechLocked} onChange={event => session.setTarget(event.target.value || null)}><option value="">Automatic — match the request</option>{objects.map(object => <option key={object.id} value={object.id}>{object.name}{object.kind === 'humanoid' ? ' · Character' : ' · Object'}</option>)}{sceneCameras(editor.project).map(camera => <option key={camera.id} value={camera.id}>{camera.name}</option>)}</select></label>{targetId && state.messages.length > 0 && !working && execution?.status !== 'applied' && <button type="button" className="button secondary" disabled={state.busy || speechLocked} onClick={() => void session.useTarget()}>Use for this request</button>}</div>
    <div className="director-context"><button type="button" className={editor.directorPicking ? 'is-picking' : ''} onClick={pick} disabled={editor.exporting || editor.phoneControl}><MapPin size={14} />{editor.directorPicking ? 'Click the floor...' : editor.directorPlacement ? 'Placement point set' : 'Pick placement point'}</button>{editor.directorPlacement && <button type="button" aria-label="Clear placement point" onClick={() => studio.patch({ directorPlacement: null, directorPicking: false })}><X size={13} /></button>}</div>
        <label className="director-quality">Environment quality<select aria-label="Director environment quality" value={environmentQuality} disabled={state.busy || state.uploading || speechLocked} onChange={event => session.setEnvironmentQuality(event.target.value as 'standard' | 'draft')}><option value="standard">Standard</option><option value="draft">Draft</option></select><span>${environmentCost(environmentQuality, conditioningCount).usd.toFixed(2)} / environment</span></label>
      </div></details>
      <div className="director-composer-actions"><button type="button" className={`director-mic ${micOn ? 'is-on' : ''}`} aria-label={voiceOn ? micOn ? 'Mute director microphone' : 'Unmute director microphone' : 'Start director voice'} title={voiceOn ? micOn ? 'Mute director microphone' : 'Unmute director microphone' : 'Start director voice'} aria-pressed={micOn} aria-busy={state.voice === 'connecting' || state.voice === 'reconnecting'} disabled={!voiceOn && capabilities?.directorVoice === false} onClick={() => voiceOn ? session.toggleMicrophone() : void session.startVoice()}>{state.voice === 'connecting' || state.voice === 'reconnecting' ? <LoaderCircle size={16} className="director-voice-spinner" /> : voiceOn && !micOn ? <MicOff size={16} /> : <Mic size={16} />}<span className="sr-only">{voiceOn ? state.microphoneMuted ? 'Mic muted' : state.voice : 'Voice'}</span></button><span className="director-voice-status" role="status">{voiceOn ? state.microphoneMuted ? 'Mic muted' : state.voice : ''}</span>{thinking || state.busy ? <button type="button" className="director-stop" aria-label="Stop director" title={thinking ? 'Stop director' : 'Stopping…'} disabled={!thinking} onClick={session.stop}><Square size={14} fill="currentColor" /><span className="sr-only">{thinking ? 'Stop' : 'Stopping…'}</span></button> : <button type="submit" className="director-send" aria-label="Send to director" title="Send to director" disabled={!text.trim() && !state.references.length || state.busy || state.uploading || speechLocked || capabilities?.director === false}><Send size={16} /></button>}</div>
    </form>
  </aside>;
}
