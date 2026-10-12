import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { api } from './api';
import { MAX_ENVIRONMENT_REFERENCES } from './environment';
import { studio } from './store';
import { hasTarget, uid } from './project';
import { directorSceneContext, explicitDirectorDecision, type DirectorReference, type DirectorContext, type DirectorExecution, type DirectorMessage, type DirectorProposal, type DirectorTurn } from './director';
import { captureDirectorFrame, captureDirectorView, renderDirectorSnapshot, prepareDirectorFrame, type DirectorFrame, type DirectorCaptureView } from '../scene/directorCapture';
import { DirectorVoice, type VoiceEvent, type VoiceStatus } from './directorVoice';

interface ChatMessage extends DirectorMessage { id: string; pending?: boolean }
interface RequestScene { project: ReturnType<typeof studio.get>['project']; context: DirectorContext; frame?: DirectorFrame; camera?: DirectorCaptureView }
interface ReferenceSelection { references: DirectorReference[]; environmentQuality: 'standard' | 'draft' }
interface DirectorState extends ReferenceSelection { uploading: boolean; referenceBytes: Record<string, number>; messages: ChatMessage[]; proposal: DirectorProposal | null; execution: DirectorExecution | null; busy: boolean; error: string; voice: VoiceStatus; microphoneMuted: boolean; targetObjectId: string | null }
const RECOVERY = 'composition-director-execution';
export class DirectorSession {
  readonly id: string;
  private state: DirectorState = { references: [], environmentQuality: 'standard', uploading: false, referenceBytes: {}, messages: [], proposal: null, execution: null, busy: false, error: '', voice: 'off', microphoneMuted: false, targetObjectId: null };
  private lastRequest?: string;
  private requestProject?: ReturnType<typeof studio.get>['project'];
  private referenceEpoch = 0;
  private voiceScenes = new Map<number, RequestScene>();
  private typedVoiceScenes = new Map<string, RequestScene>();
  private voiceReferences = new Map<number, ReferenceSelection>();
  private typedVoiceReferences = new Map<string, ReferenceSelection>();
  private listeners = new Set<() => void>();
  private voice?: DirectorVoice;
  private voiceEpoch = 0;
  private voiceInputRevision = 0;
  private requestRevision = 0;
  private abort?: AbortController;
  private poll?: ReturnType<typeof setTimeout>;
  private active = false;
  private autoApply = false;
  private applied = new Set<string>();
  private cancelledTools = new Set<string>();
  private voiceApprovals = new Map<number, { proposalId?: string; revision?: number; consumed: boolean }>();
  private pendingTool?: string;
  constructor(readonly projectId: string) {
    let recovery: { sessionId?: string; projectId?: string; executionId?: string } | undefined;
    try { recovery = JSON.parse(localStorage.getItem(RECOVERY) ?? 'null'); } catch { /* Storage is optional. */ }
    this.id = recovery?.projectId === projectId && typeof recovery.sessionId === 'string' ? recovery.sessionId : uid();
    if (recovery?.projectId === projectId && typeof recovery.executionId === 'string') {
      void api.directorExecution(recovery.executionId).then(result => {
        if (this.requestRevision || this.state.proposal || this.state.execution) return;
        if (result.proposal.projectId !== this.projectId || result.proposal.sessionId !== this.id || ['applied', 'cancelled'].includes(result.status)) return;
        this.autoApply = result.proposal.status === 'approved';
        this.update({ proposal: result.proposal, execution: result }); this.message('assistant', 'Resuming your Director request.'); this.watch();
      }).catch(() => {});
    }
  }
  get = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<DirectorState>) {
    if (Object.entries(patch).every(([key, value]) => this.state[key as keyof DirectorState] === value)) return;
    const messages: ChatMessage[] = [];
    if (patch.error && patch.error !== this.state.error) messages.push({ id: uid(), role: 'assistant', text: patch.error });
    const execution = patch.execution;
    if (execution?.status === 'running' && (execution.id !== this.state.execution?.id || execution.preparation?.stage !== this.state.execution?.preparation?.stage || execution.preparation?.actionIndex !== this.state.execution?.preparation?.actionIndex)) {
      const labels = { environment: 'Generating the filming environment', 'object-concept': 'Generating the object image', 'object-mesh': 'Building the 3D object', character: 'Generating the character', optimize: 'Optimizing the character mesh', rig: 'Rigging the character', motion: 'Generating the performance' };
      const label = execution.preparation ? labels[execution.preparation.stage] : 'Preparing your changes';
      messages.push({ id: uid(), role: 'assistant', text: `${label}. You can keep editing while I work.` });
    }
    this.state = { ...this.state, ...patch, ...(messages.length ? { messages: [...this.state.messages, ...messages].slice(-100) } : {}) };
    this.voice?.setInputLocked(this.state.busy || this.state.uploading || this.state.voice === 'speaking');
    this.listeners.forEach(listener => listener());
  }
  private message(role: DirectorMessage['role'], text: string, references?: DirectorReference[]) { this.update({ messages: [...this.state.messages, { id: uid(), role, text, ...(references?.length ? { references } : {}) }].slice(-100) }); }
  private reply(text: string) { this.message('assistant', text); }
  setTarget = (targetObjectId: string | null) => { this.update({ targetObjectId }); this.voiceUpdate(); };
  private referenceSelection(): ReferenceSelection { return { references: this.state.references.map(ref => ({ ...ref, label: ref.label.trim() || 'Reference' })), environmentQuality: this.state.environmentQuality }; }
  private history() { return this.state.messages.filter(message => !message.pending).slice(-30).map(({ role, text, references }) => ({ role, text: text.slice(0, 4000), ...(references?.length ? { references } : {}) })); }
  setEnvironmentQuality = (environmentQuality: 'standard' | 'draft') => { this.update({ environmentQuality }); this.voiceUpdate(); };
  removeReference = (assetId: string) => {
    if (this.state.busy || this.state.uploading || this.state.voice === 'speaking') return;
    const { [assetId]: _removed, ...referenceBytes } = this.state.referenceBytes;
    this.update({ references: this.state.references.filter(ref => ref.assetId !== assetId), referenceBytes }); this.voiceUpdate();
  };
  labelReference = (assetId: string, label: string) => {
    if (this.state.busy || this.state.uploading || this.state.voice === 'speaking') return;
    this.update({ references: this.state.references.map(ref => ref.assetId === assetId ? { ...ref, label: label.slice(0, 120) } : ref) }); this.voiceUpdate();
  };
  attachReferences = async (files: File[]) => {
    if (this.state.uploading || this.state.busy || this.state.voice === 'speaking') return;
    const epoch = this.referenceEpoch;
    this.update({ uploading: true, error: '' });
    try {
      this.current();
      if (this.state.references.length + files.length > MAX_ENVIRONMENT_REFERENCES) throw new Error('Attach up to eight reference images.');
      if (files.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) throw new Error('Choose PNG, JPEG or WebP images.');
      if (Object.values(this.state.referenceBytes).reduce((sum, size) => sum + size, 0) + files.reduce((sum, file) => sum + file.size, 0) > 30_000_000) throw new Error('Reference images must total under 30 MB.');
      const assets = await Promise.all(files.map(file => api.upload(file, 'reference')));
      if (epoch !== this.referenceEpoch || !this.active || studio.get().project.id !== this.projectId) return;
      const references = new Map(this.state.references.map(ref => [ref.assetId, ref]));
      assets.forEach((asset, index) => { if (!references.has(asset.id)) references.set(asset.id, { assetId: asset.id, label: files[index].name.slice(0, 120) || 'Reference' }); });
      this.update({ references: [...references.values()], referenceBytes: { ...this.state.referenceBytes, ...Object.fromEntries(assets.map(asset => [asset.id, asset.size])) } });
      this.voiceUpdate();
    } catch (error) { if (epoch === this.referenceEpoch) this.update({ error: (error as Error).message }); }
    finally { if (epoch === this.referenceEpoch) this.update({ uploading: false }); }
  };
  useTarget = async () => {
    const text = this.lastRequest ?? this.state.proposal?.summary;
    if (!text || this.state.busy || this.state.execution?.status === 'running') return;
    try { await this.plan(text); } catch { /* The session displays planning errors. */ }
  };
  clear = () => {
    if (this.state.busy) return;
    const proposal = this.state.proposal;
    if (proposal && !['applied', 'cancelled'].includes(proposal.status) && this.active && studio.get().project.id === this.projectId) {
      void api.directorDecision(proposal, 'cancel', studio.get().project).catch(() => { /* Clearing local chat must still work if the server is unavailable. */ });
    }
    this.stopVoice(); this.abort?.abort(); this.abort = undefined; clearTimeout(this.poll); this.poll = undefined;
    this.requestRevision++; this.voiceInputRevision++; this.autoApply = false; this.pendingTool = undefined;
    this.lastRequest = undefined; this.requestProject = undefined; this.referenceEpoch++; this.voiceReferences.clear(); this.typedVoiceReferences.clear(); this.voiceScenes.clear(); this.typedVoiceScenes.clear();
    this.cancelledTools.clear(); this.voiceApprovals.clear();
    try { localStorage.removeItem(RECOVERY); } catch { /* Recovery storage is optional. */ }
    studio.patch({ preview: null, directorPreviewPlacement: null, directorPicking: false });
    this.update({ references: [], referenceBytes: {}, uploading: false, messages: [], proposal: null, execution: null, busy: false, error: '', voice: 'off', microphoneMuted: false });
  };
  checkProgress = async () => {
    const expected = this.state.execution; if (!expected) return;
    try { const result = await api.directorExecution(expected.id); if (this.state.execution !== expected) return; this.autoApply = result.proposal.status === 'approved'; this.update({ execution: result, proposal: result.proposal, error: '' }); this.watch(); }
    catch (error) { if (this.state.execution === expected) this.update({ error: (error as Error).message }); }
  };
  setActive(active: boolean) {
    this.active = active;
    if (!active) { this.referenceEpoch++; this.update({ uploading: false }); this.stopVoice(); this.abort?.abort(); clearTimeout(this.poll); this.update({ busy: false }); }
    else this.watch();
  }
  private current() {
    const current = studio.get();
    if (!this.active || current.project.id !== this.projectId) throw new Error('Return to this project to continue with its director.');
    return current;
  }
  private context(): DirectorContext {
    const current = this.current();
    const target = this.state.targetObjectId;
    const objectId = target && hasTarget(current.project, target)
      ? target : current.selectionActive || current.selectedClip ? current.objectId : null;
    const clipId = current.project.clips?.find(clip => clip.id === current.selectedClip && clip.objectId === objectId)?.id ?? null;
    return { objectId, jointId: current.selectionActive && current.objectId === objectId ? current.selected : undefined, clipId, time: current.time, placement: current.directorPlacement };
  }
  private sceneSnapshot(): RequestScene {
    const project = this.current().project, context = this.context();
    let frame: DirectorFrame | undefined;
    try { frame = captureDirectorFrame({ project, time: context.time }); } catch { /* Warm up the captured scene before retrying its image capture. */ }
    return { project, context, frame, camera: captureDirectorView() };
  }
  private input(text: string, selection: ReferenceSelection, snapshot: RequestScene) {
    const frame = snapshot.frame ?? captureDirectorFrame({ project: snapshot.project, time: snapshot.context.time });
    return { ...selection, sessionId: this.id, project: snapshot.project, context: { ...snapshot.context, view: frame.view }, messages: this.history(), text, image: frame.image, ...(this.state.execution?.status === 'running' ? { executionId: this.state.execution.id } : {}) };
  }
  private voiceContext() {
    const current = this.current(), scene = directorSceneContext(current.project, this.context());
    return JSON.stringify({ ...this.referenceSelection(), scene: { ...scene, objects: scene.objects.map(({ geometry: _geometry, ...object }) => object) }, proposal: this.state.proposal ? { id: this.state.proposal.id, revision: this.state.proposal.revision, summary: this.state.proposal.summary, status: this.state.proposal.status } : null, execution: this.state.execution?.status ?? null });
  }
  private voiceUpdate(withImage = false) {
    if (!this.voice || !this.active) return;
    try { this.voice.send({ type: 'context', context: this.voiceContext(), ...(withImage ? { image: captureDirectorFrame().image } : {}) }); } catch { /* A capture can be temporarily unavailable during editing. */ }
  }
  async send(text: string) {
    const clean = text.trim() || (this.state.references.length ? 'Create an environment following the reference image' : ''); if (!clean || this.state.busy || this.state.uploading) return;
    if (this.state.voice === 'speaking') { this.update({ error: 'Wait for Director to finish speaking before sending another message.' }); return; }
    if (this.state.voice !== 'off') {
      this.voiceInputRevision++;
      const requestId = uid(); this.typedVoiceReferences.set(requestId, this.referenceSelection()); this.typedVoiceScenes.set(requestId, this.sceneSnapshot());
      if (this.typedVoiceReferences.size > 32) { const oldest = this.typedVoiceReferences.keys().next().value!; this.typedVoiceReferences.delete(oldest); this.typedVoiceScenes.delete(oldest); }
      if (!this.voice?.send({ type: 'text', text: clean, requestId })) { this.typedVoiceReferences.delete(requestId); this.typedVoiceScenes.delete(requestId); this.update({ error: 'Voice is connecting. Wait a moment, or stop voice to type.' }); }
      else { this.message('user', clean, this.referenceSelection().references); this.update({ references: [], referenceBytes: {} }); this.voiceUpdate(); }
      return;
    }
    const selection = this.referenceSelection();
    this.message('user', clean, selection.references);
    this.update({ references: [], referenceBytes: {} });
    const decision = explicitDirectorDecision(clean);
    if (decision && this.state.proposal) { await this.decide(decision); return; }
    if (/^(retry|try again|check progress|status)$/i.test(clean) && this.state.execution) {
      if (this.state.execution.status === 'failed') await this.decide('approve');
      else await this.checkProgress();
      return;
    }
    await this.plan(clean, () => true, selection);
  }
  private async plan(text: string, stillAuthorized: () => boolean = () => true, selection = this.referenceSelection(), snapshot = this.sceneSnapshot()): Promise<DirectorTurn> {
    const result = await this.requestPlan(text, selection, snapshot);
    if (result.proposal && stillAuthorized()) {
      if (!this.voice) this.reply(result.message);
      await this.decide('approve', stillAuthorized, true);
      return { ...result, message: this.state.error || (this.state.execution?.status === 'applied' ? 'Done.' : 'On it.'), proposal: this.state.proposal ?? result.proposal };
    }
    return result;
  }
  private async requestPlan(text: string, selection: ReferenceSelection, snapshot: RequestScene): Promise<DirectorTurn> {
    if (this.state.busy) throw new Error('Wait for the current director response before sending another request.');
    this.requestRevision++;
    this.lastRequest = text;
    const pendingId = uid();
    this.update({ busy: true, error: '', messages: [...this.state.messages, { id: pendingId, role: 'assistant' as const, text: 'Planning your scene…', pending: true }].slice(-100) });
    const controller = new AbortController(); this.abort = controller;
    try {
      if (!snapshot.frame) {
        if (snapshot.camera) snapshot.frame = await renderDirectorSnapshot({ project: snapshot.project, time: snapshot.context.time }, snapshot.camera);
        else { await prepareDirectorFrame(); snapshot.frame = captureDirectorFrame(); }
      }
      const request = this.input(text, selection, snapshot);
      if (controller.signal.aborted || studio.get().project.id !== this.projectId) return { message: 'Request stopped.' };
      const result = await api.directorTurn(request, controller.signal);
      if (controller.signal.aborted || !this.active || studio.get().project.id !== this.projectId) return { message: 'Request stopped.' };
      if (result.proposal) { this.requestProject = request.project; studio.patch({ preview: null }); this.update({ proposal: result.proposal, execution: null }); }
      else if (this.state.execution && ['applied', 'cancelled'].includes(this.state.execution.status)) this.update({ proposal: null, execution: null });
      if (!result.proposal && !this.voice) this.reply(result.message);
      this.voiceUpdate(); return result;
    } catch (error) {
      if (controller.signal.aborted) return { message: 'Request stopped.' };
      this.update({ error: (error as Error).message }); throw error;
    } finally {
      this.update({ messages: this.state.messages.filter(message => message.id !== pendingId) });
      if (this.abort === controller) { this.abort = undefined; this.update({ busy: false }); this.watch(); }
    }
  }
  private remember(result: DirectorExecution) {
    try {
      if (['applied', 'cancelled'].includes(result.status)) localStorage.removeItem(RECOVERY);
      else localStorage.setItem(RECOVERY, JSON.stringify({ projectId: this.projectId, sessionId: this.id, executionId: result.id }));
    } catch { /* Project persistence still works independently. */ }
  }
  async decide(decision: 'approve' | 'cancel', stillAuthorized: () => boolean = () => true, quiet = false) {
    const proposal = this.state.proposal; if (!proposal || this.state.busy) return;
    if (!stillAuthorized()) return;
    this.requestRevision++;
    this.update({ busy: true, error: '' });
    try {
      const project = decision === 'approve' ? this.requestProject ?? this.current().project : this.current().project;
      let result = await api.directorDecision(proposal, decision, project);
      if (!stillAuthorized() && decision === 'approve') {
        this.autoApply = false;
        result = await api.directorDecision(result.proposal, 'cancel', project);
      }
      this.autoApply = decision === 'approve' && stillAuthorized() && result.status !== 'cancelled'; this.remember(result);
      this.update({ proposal: result.proposal, execution: result });
      if (result.status === 'cancelled') { studio.clearDirectorStage(); studio.patch({ preview: null }); }
      if (!quiet && !this.voice) {
        if (result.status === 'cancelled') { const reply = 'Cancelled the remaining changes.'; this.reply(reply); }
        else this.reply(result.status === 'running' ? 'Preparing your changes. You can keep editing.' : 'Your changes are ready.');
      }
      this.voiceUpdate();
    } catch (error) { this.autoApply = false; this.update({ error: (error as Error).message }); }
    finally { this.update({ busy: false }); this.watch(); }
  }
  private watch() {
    clearTimeout(this.poll);
    if (!this.active || !this.state.execution || this.state.busy) return;
    const execution = this.state.execution;
    if (execution.status === 'running') {
      this.poll = setTimeout(() => { void api.directorExecution(execution.id).then(result => {
        if (this.state.execution !== execution || !this.active) return;
        this.update({ execution: result, proposal: result.proposal }); this.remember(result); this.watch();
      }).catch(error => { if (this.state.execution !== execution || !this.active) return; this.update({ error: error.message }); this.poll = setTimeout(() => this.watch(), 3000); }); }, 1200);
    } else if (execution.status === 'ready') {
      if (!this.autoApply || execution.proposal.status !== 'approved' || this.applied.has(execution.id)) return;
      if (studio.get().project.id !== this.projectId) return;
      if (document.hidden || studio.directorBusy()) { this.poll = setTimeout(() => this.watch(), 500); return; }
      try {
        studio.applyDirector(execution); this.applied.add(execution.id); this.autoApply = false;
        const applied: DirectorExecution = { ...execution, status: 'applied', proposal: { ...execution.proposal, status: 'applied' } };
        this.update({ execution: applied, proposal: applied.proposal }); this.remember(applied);
        this.reply(execution.proposal.actions.every(action => action.kind === 'set_placement') ? 'Marker placed.' : 'Changes applied. You can undo them from the editor.');
        this.voiceUpdate(true);
        void api.directorDecision(execution.proposal, 'applied', studio.get().project).catch(() => { /* Local recovery is cleared before acknowledging application. */ });
      } catch (error) { this.autoApply = false; this.update({ error: (error as Error).message }); }
    } else if (execution.status === 'failed') { this.autoApply = false; this.update({ error: execution.error ?? 'Preparation failed. Retry or revise the request.' }); this.voiceUpdate(); }
  }
  async startVoice() {
    if (this.state.voice !== 'off') return;
    try {
      await prepareDirectorFrame();
      if (!this.active || studio.get().project.id !== this.projectId) return;
      const frame = captureDirectorFrame(); this.update({ error: '' }); this.cancelledTools.clear(); this.voiceApprovals.clear(); const epoch = ++this.voiceEpoch;
      const voice = new DirectorVoice(event => { if (epoch === this.voiceEpoch) void this.voiceEvent(event).catch(error => this.update({ error: error.message })); }, status => { if (epoch === this.voiceEpoch) { if (status === 'off') this.voice = undefined; this.update({ voice: status }); } }, error => { this.update({ error }); });
      this.voice = voice;
      voice.setInputLocked(this.state.busy);
      this.update({ microphoneMuted: false });
      await voice.start({ sessionId: this.id, context: this.voiceContext(), image: frame.image, messages: this.history() });
    } catch (error) { this.update({ error: (error as Error).message, voice: 'off' }); }
  }
  toggleMicrophone = () => {
    if (!this.voice || this.state.voice === 'off') return;
    const microphoneMuted = !this.state.microphoneMuted;
    this.voice.setMicrophoneMuted(microphoneMuted); this.update({ microphoneMuted });
  };
  stopVoice = () => { this.voice?.stop(); this.voice = undefined; this.voiceEpoch++; this.voiceScenes.clear(); this.typedVoiceScenes.clear(); this.voiceReferences.clear(); this.typedVoiceReferences.clear(); this.update({ voice: 'off', microphoneMuted: false }); };
  private async voiceEvent(event: VoiceEvent) {
    if (event.type === 'speech-start') { this.voiceUpdate(true); return; }
    if (event.type === 'input-start' && typeof event.turn === 'number' && Number.isInteger(event.turn)) {
      const proposal = this.state.proposal;
      const typedSelection = typeof event.requestId === 'string' ? this.typedVoiceReferences.get(event.requestId) : undefined;
      const typedScene = typeof event.requestId === 'string' ? this.typedVoiceScenes.get(event.requestId) : undefined;
      this.voiceScenes.set(event.turn, typedScene ?? this.sceneSnapshot());
      this.voiceReferences.set(event.turn, typedSelection ?? this.referenceSelection());
      if (typeof event.requestId === 'string') { this.typedVoiceReferences.delete(event.requestId); this.typedVoiceScenes.delete(event.requestId); }
      if (this.voiceReferences.size > 32) { const oldest = this.voiceReferences.keys().next().value!; this.voiceReferences.delete(oldest); this.voiceScenes.delete(oldest); }
      this.voiceApprovals.set(event.turn, { proposalId: proposal?.id, revision: proposal?.revision, consumed: false });
      if (this.voiceApprovals.size > 32) this.voiceApprovals.delete(this.voiceApprovals.keys().next().value!);
      return;
    }
    if (event.type === 'reconnecting') return;
    if (event.type === 'transcript' && (event.role === 'user' || event.role === 'assistant') && typeof event.text === 'string') {
      const id = `voice-${this.voiceEpoch}-${event.role}-${event.turn}`;
      const message: ChatMessage = { id, role: event.role, text: event.text, ...(event.role === 'user' ? { references: (typeof event.turn === 'number' ? this.voiceReferences.get(event.turn) : undefined)?.references ?? this.referenceSelection().references } : {}) };
      this.update({ messages: this.state.messages.some(m => m.id === id) ? this.state.messages.map(m => m.id === id ? message : m) : [...this.state.messages, message].slice(-100) }); return;
    }
    if (event.type === 'tool-cancelled' && typeof event.id === 'string') {
      this.cancelledTools.add(event.id);
      if (this.pendingTool === event.id) { this.abort?.abort(); this.autoApply = false; }
      return;
    }
    if (event.type !== 'tool' || typeof event.id !== 'string' || typeof event.name !== 'string' || this.cancelledTools.has(event.id)) return;
    const voice = this.voice; this.pendingTool = event.id;
    const toolId = event.id, inputRevision = this.voiceInputRevision;
    const authorized = () => !this.cancelledTools.has(toolId) && voice === this.voice && inputRevision === this.voiceInputRevision;
    let result: unknown;
    try {
      if (event.name === 'director_request') {
        const args = z.object({ request: z.string().trim().min(1).max(4000) }).parse(event.args);
        const selection = typeof event.turn === 'number' ? this.voiceReferences.get(event.turn) : undefined;
        result = await this.plan(typeof event.utterance === 'string' && event.utterance.trim() ? event.utterance : args.request, authorized, selection ?? this.referenceSelection(), typeof event.turn === 'number' ? this.voiceScenes.get(event.turn) ?? this.sceneSnapshot() : this.sceneSnapshot());
      } else if (event.name === 'director_decision') {
        const args = z.object({ decision: z.enum(['approve', 'cancel']), proposalId: z.string(), revision: z.number().int() }).parse(event.args);
        const proposal = this.state.proposal;
        const approval = typeof event.turn === 'number' ? this.voiceApprovals.get(event.turn) : undefined;
        if (explicitDirectorDecision(String(event.utterance ?? '')) !== args.decision || !proposal || args.proposalId !== proposal.id || args.revision !== proposal.revision || !approval || approval.consumed || approval.proposalId !== args.proposalId || approval.revision !== args.revision) throw new Error('Ask for a clear yes or cancel for the current proposal. No change was authorized.');
        approval.consumed = true;
        await this.decide(args.decision, authorized);
        result = { source: proposal.source, status: this.state.execution?.status, proposal: this.state.proposal, error: this.state.error || undefined };
      } else if (event.name === 'director_status') result = this.voiceContext();
      else throw new Error('Unsupported director tool.');
    } catch (error) { result = { error: (error as Error).message }; }
    finally { if (this.pendingTool === event.id) this.pendingTool = undefined; }
    if (!this.cancelledTools.has(event.id) && voice === this.voice) {
      // Geometry and baked keyframes stay in the editor, not the audio context.
      const value = result as DirectorTurn;
      if (value?.proposal) result = { ...value, proposal: { id: value.proposal.id, revision: value.proposal.revision, summary: value.proposal.summary, status: value.proposal.status } };
      voice?.send({ type: 'tool-result', id: event.id, result: JSON.stringify(result) });
    }
  }
}
const sessions = new Map<string, DirectorSession>();
export function directorSession(projectId: string) { let session = sessions.get(projectId); if (!session) { session = new DirectorSession(projectId); sessions.set(projectId, session); } return session; }
export function useDirector(session: DirectorSession) { return useSyncExternalStore(session.subscribe, session.get); }
