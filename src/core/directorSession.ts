import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { api } from './api';
import { MAX_ENVIRONMENT_REFERENCES, environmentCost, environmentSourceIds } from './environment';
import { defaultDirectorAgentSettings, directorAgentSettingsSchema, type DirectorAgentSettings, type DirectorTake, type DirectorView } from './directorAgent';
import { sceneSignature } from './proposals';
import { studio } from './store';
import { hasTarget, uid } from './project';
import { directorSceneContext, explicitDirectorDecision, type DirectorReference, type DirectorContext, type DirectorExecution, type DirectorMessage, type DirectorProposal, type DirectorTurn, type DirectorInput } from './director';
import { captureDirectorFrame, captureDirectorView, captureDirectorSurfaceProbes, renderDirectorSnapshot, prepareDirectorFrame, type DirectorFrame, type DirectorCaptureView } from '../scene/directorCapture';
import { DirectorVoice, type VoiceEvent, type VoiceStatus } from './directorVoice';

export interface ChatMessage extends DirectorMessage { id: string; pending?: boolean; working?: boolean; stage?: string; startedAt?: number; elapsedMs?: number; queryId?: string }
interface RequestScene { project: ReturnType<typeof studio.get>['project']; context: DirectorContext; frame?: DirectorFrame; camera?: DirectorCaptureView; agentTask?: DirectorInput['agentTask']; surfaceProbes?: DirectorInput['surfaceProbes']; readOnly?: boolean }
interface ReferenceSelection { references: DirectorReference[]; environmentQuality: 'standard' | 'draft' }
interface DirectorState extends ReferenceSelection { uploading: boolean; referenceBytes: Record<string, number>; messages: ChatMessage[]; proposal: DirectorProposal | null; execution: DirectorExecution | null; busy: boolean; error: string; voice: VoiceStatus; microphoneMuted: boolean; targetObjectId: string | null;
  agentSettings: DirectorAgentSettings; agentDetails?: DirectorTurn['agent']; agentRefresh: number; iterationActive: boolean;
}
const RECOVERY = 'composition-director-execution';
export class DirectorSession {
  readonly id: string;
  private state: DirectorState = { references: [], environmentQuality: 'standard', uploading: false, referenceBytes: {}, messages: [], proposal: null, execution: null, busy: false, error: '', voice: 'off', microphoneMuted: false, targetObjectId: null, agentSettings: defaultDirectorAgentSettings(), agentRefresh: 0, iterationActive: false };
  private iteration?: { settings: DirectorAgentSettings; brief: string; selection: ReferenceSelection; attempts: number; spent: number; executionId: string };
  private assessmentAbort?: AbortController;
  private hydrated = false;
  private lastRequest?: string;
  private requestStartedAt?: number;
  private requestMessageId?: string;
  private executionStarts = new Map<string, number>();
  private requestProject?: ReturnType<typeof studio.get>['project'];
  private referenceEpoch = 0;
  private voiceScenes = new Map<number, RequestScene>();
  private typedVoiceScenes = new Map<string, RequestScene>();
  private voiceReferences = new Map<number, ReferenceSelection>();
  private typedVoiceReferences = new Map<string, ReferenceSelection>();
  private voiceStarts = new Map<number, number>();
  private typedVoiceStarts = new Map<string, number>();
  private listeners = new Set<() => void>();
  private voice?: DirectorVoice;
  private voiceEpoch = 0;
  private voiceInputRevision = 0;
  private requestRevision = 0;
  private stopEpoch = 0;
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
  private update(patch: Partial<DirectorState>, queryId: string | null = this.requestMessageId ?? null) {
    if (Object.entries(patch).every(([key, value]) => this.state[key as keyof DirectorState] === value)) return;
    const messages: ChatMessage[] = [];
    if (patch.error && patch.error !== this.state.error) messages.push(this.response(patch.error, 'Error', (queryId ? this.requestStartedAt : undefined) ?? [...this.state.messages].reverse().find(message => message.pending || message.working)?.startedAt ?? (this.state.execution ? this.executionStarts.get(this.state.execution.id) : undefined), queryId));
    const execution = patch.execution;
    const previous = this.state.execution;
    const executionChanged = 'execution' in patch && (execution?.id !== previous?.id || execution?.status !== previous?.status || execution?.preparation?.stage !== previous?.preparation?.stage || execution?.preparation?.actionIndex !== previous?.preparation?.actionIndex);
    let history = patch.messages ?? this.state.messages;
    if ('execution' in patch) {
      if (executionChanged) history = history.map(message => message.working ? { ...message, working: false, elapsedMs: Date.now() - (message.startedAt ?? Date.now()) } : message);
      if (execution && !this.executionStarts.has(execution.id)) {
        this.executionStarts.clear(); this.executionStarts.set(execution.id, this.requestStartedAt ?? Date.now());
      }
    }
    if (execution?.status === 'running' && executionChanged) {
      const labels = { environment: 'Generating the filming environment', 'object-concept': 'Generating the object image', 'object-mesh': 'Building the 3D object', character: 'Generating the character', optimize: 'Optimizing the character mesh', rig: 'Rigging the character', motion: 'Generating the performance' };
      const label = execution.preparation ? labels[execution.preparation.stage] : 'Preparing your changes';
      messages.push({ ...this.response(`${label}. You can keep editing while I work.`, label, this.executionStarts.get(execution.id), null), working: true });
    }
    this.state = { ...this.state, ...patch, messages: messages.length || history.length > 100 ? [...history, ...messages].slice(-100) : history };
    this.voice?.setInputLocked(this.state.busy || this.state.uploading || this.state.voice === 'speaking');
    this.listeners.forEach(listener => listener());
  }
  private response(text: string, stage = 'Responded', startedAt = this.requestStartedAt, queryId: string | null = this.requestMessageId ?? null): ChatMessage { return { id: uid(), role: 'assistant', text, stage, ...(queryId ? { queryId } : {}), ...(startedAt !== undefined ? { startedAt, elapsedMs: Math.max(0, Date.now() - startedAt) } : {}) }; }
  private message(role: DirectorMessage['role'], text: string, references?: DirectorReference[]) { this.update({ messages: [...this.state.messages, { ...(role === 'assistant' ? this.response(text) : { id: uid(), role, text }), ...(references?.length ? { references } : {}) }].slice(-100) }); }
  private reply(text: string, stage = 'Responded', startedAt = this.requestStartedAt) { this.update({ messages: [...this.state.messages, this.response(text, stage, startedAt)].slice(-100) }); }
  setTarget = (targetObjectId: string | null) => { this.update({ targetObjectId }); this.voiceUpdate(); };
  setAgentSettings = (agentSettings: DirectorAgentSettings) => {
    if (studio.get().project.id === this.projectId) studio.persistNow();
    this.stopIteration(); this.update({ agentSettings: directorAgentSettingsSchema.parse(agentSettings) });
    try { localStorage.setItem(`composition-director-settings-${this.projectId}`, JSON.stringify(agentSettings)); } catch { /* Settings can remain session-local. */ }
    this.voiceUpdate();
  };
  stopIteration = () => { this.iteration = undefined; this.assessmentAbort?.abort(); this.update({ iterationActive: false }); };
  cancelIteration = () => { this.stopIteration(); if (this.state.execution?.status === 'running') void this.decide('cancel'); };
  stop = () => {
    if (!this.state.messages.some(message => message.pending)) return;
    this.stopEpoch++; this.requestRevision++; this.autoApply = false;
    this.stopIteration(); this.abort?.abort();
    if (this.voice) this.stopVoice();
    const pending = this.state.messages.filter(message => message.pending);
    if (pending.length) {
      this.update({ messages: this.state.messages.filter(message => !message.pending) });
      this.reply('Request stopped.', 'Stopped', pending.at(-1)?.startedAt);
    }
  };
  applyTake = (take: DirectorTake) => {
    if (!this.active || studio.get().project.id !== this.projectId || take.projectId !== this.projectId || take.status !== 'completed' || !take.environment || this.state.busy || this.state.execution?.status === 'running') return;
    this.stopIteration(); studio.setEnvironment(take.environment); this.update({ agentRefresh: this.state.agentRefresh + 1 });
  };
  private referenceSelection(): ReferenceSelection { return { references: this.state.references.map(ref => ({ ...ref, label: ref.label.trim() || 'Reference' })), environmentQuality: studio.get().project.sceneKnowledge?.quality ?? this.state.environmentQuality }; }
  private history() { return this.state.messages.filter(message => !message.pending).slice(-30).map(({ role, text, references }) => ({ role, text: text.slice(0, 4000), ...(references?.length ? { references } : {}) })); }
  setEnvironmentQuality = (environmentQuality: 'standard' | 'draft') => {
    const project = studio.get().project;
    if (project.id === this.projectId && project.sceneKnowledge) studio.setSceneKnowledge({ ...project.sceneKnowledge, quality: environmentQuality });
    this.update({ environmentQuality }); this.voiceUpdate();
  };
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
    this.stopIteration(); this.requestRevision++;
    void api.directorClearConversation(this.projectId).catch(() => {});
    const proposal = this.state.proposal;
    if (proposal && !['applied', 'cancelled'].includes(proposal.status) && this.active && studio.get().project.id === this.projectId) {
      void api.directorDecision(proposal, 'cancel', studio.get().project).catch(() => { /* Clearing local chat must still work if the server is unavailable. */ });
    }
    this.stopVoice(); this.abort?.abort(); this.abort = undefined; clearTimeout(this.poll); this.poll = undefined;
    this.voiceInputRevision++; this.autoApply = false; this.pendingTool = undefined;
    this.lastRequest = undefined; this.requestStartedAt = undefined; this.requestMessageId = undefined; this.executionStarts.clear(); this.requestProject = undefined; this.referenceEpoch++; this.voiceReferences.clear(); this.typedVoiceReferences.clear(); this.voiceScenes.clear(); this.typedVoiceScenes.clear();
    this.cancelledTools.clear(); this.voiceApprovals.clear();
    try { localStorage.removeItem(RECOVERY); } catch { /* Recovery storage is optional. */ }
    studio.patch({ preview: null, directorPreviewPlacement: null, directorPicking: false });
    this.update({ references: [], referenceBytes: {}, uploading: false, messages: [], proposal: null, execution: null, busy: false, error: '', voice: 'off', microphoneMuted: false, agentDetails: undefined, agentRefresh: this.state.agentRefresh + 1 });
  };
  checkProgress = async () => {
    const expected = this.state.execution, stopEpoch = this.stopEpoch; if (!expected) return;
    try { const result = await api.directorExecution(expected.id); if (this.state.execution !== expected || stopEpoch !== this.stopEpoch) return; this.autoApply = result.proposal.status === 'approved'; this.update({ execution: result, proposal: result.proposal, error: '' }); this.watch(); }
    catch (error) { if (this.state.execution === expected && stopEpoch === this.stopEpoch) this.update({ error: (error as Error).message }); }
  };
  setActive(active: boolean) {
    this.active = active;
    if (!active) { this.stopIteration(); this.referenceEpoch++; this.update({ uploading: false }); this.stopVoice(); this.abort?.abort(); clearTimeout(this.poll); this.update({ busy: false }); }
    else {
      if (!this.hydrated) {
        this.hydrated = true;
        try { this.update({ agentSettings: directorAgentSettingsSchema.parse(JSON.parse(localStorage.getItem(`composition-director-settings-${this.projectId}`) ?? '{}')) }); } catch { /* Use defaults for old settings. */ }
        const revision = this.requestRevision;
        if (this.state.agentSettings.memoryEnabled) void api.directorAgentProject(this.projectId).then(saved => {
          if (revision === this.requestRevision && !this.state.messages.length && this.active && this.state.agentSettings.memoryEnabled) this.update({ messages: saved.messages.map(message => ({ ...message, id: uid() })), agentRefresh: this.state.agentRefresh + 1 });
        }).catch(() => {});
      }
      this.watch();
    }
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
    const surfaceProbes = captureDirectorSurfaceProbes({ project, time: context.time }, context.objectId ?? undefined);
    return { project, context, frame, camera: captureDirectorView(), surfaceProbes };
  }
  private input(text: string, selection: ReferenceSelection, snapshot: RequestScene) {
    const frame = snapshot.frame ?? captureDirectorFrame({ project: snapshot.project, time: snapshot.context.time });
    const configured = this.iteration ? { ...this.iteration.settings, maxCostUsd: Math.max(.2, this.iteration.settings.maxCostUsd - this.iteration.spent) } : this.state.agentSettings;
    const settings = snapshot.readOnly ? { ...configured, mode: 'explore' as const } : configured;
    return { ...selection, agent: settings, ...(snapshot.agentTask ? { agentTask: snapshot.agentTask } : {}), ...(snapshot.surfaceProbes ? { surfaceProbes: snapshot.surfaceProbes } : {}), sessionId: this.id, project: snapshot.project, context: { ...snapshot.context, view: frame.view }, messages: this.history(), text, image: frame.image, ...(this.state.execution?.status === 'running' ? { executionId: this.state.execution.id } : {}) };
  }
  private voiceContext() {
    const current = this.current(), scene = directorSceneContext(current.project, this.context());
    return JSON.stringify({ ...this.referenceSelection(), agent: this.state.agentSettings, scene: { ...scene, objects: scene.objects.map(({ geometry: _geometry, ...object }) => object) }, proposal: this.state.proposal ? { id: this.state.proposal.id, revision: this.state.proposal.revision, summary: this.state.proposal.summary, status: this.state.proposal.status } : null, execution: this.state.execution?.status ?? null });
  }
  private voiceUpdate(withImage = false) {
    if (!this.voice || !this.active) return;
    try { this.voice.send({ type: 'context', context: this.voiceContext(), ...(withImage ? { image: captureDirectorFrame().image } : {}) }); } catch { /* A capture can be temporarily unavailable during editing. */ }
  }
  async send(text: string, readOnly = false) {
    const clean = text.trim() || (this.state.references.length ? 'Create an environment following the reference image' : ''); if (!clean || this.state.busy || this.state.uploading) return;
    if (this.iteration || this.assessmentAbort) this.stopIteration();
    if (this.state.voice === 'speaking') { this.update({ error: 'Wait for Director to finish speaking before sending another message.' }); return; }
    if (this.state.voice !== 'off') {
      this.voiceInputRevision++;
      const requestId = uid(); this.typedVoiceReferences.set(requestId, this.referenceSelection()); this.typedVoiceScenes.set(requestId, { ...this.sceneSnapshot(), readOnly });
      this.typedVoiceStarts.set(requestId, Date.now());
      if (this.typedVoiceReferences.size > 32) { const oldest = this.typedVoiceReferences.keys().next().value!; this.typedVoiceReferences.delete(oldest); this.typedVoiceScenes.delete(oldest); this.typedVoiceStarts.delete(oldest); }
      if (!this.voice?.send({ type: 'text', text: clean, requestId })) { this.typedVoiceReferences.delete(requestId); this.typedVoiceScenes.delete(requestId); this.typedVoiceStarts.delete(requestId); this.update({ error: 'Voice is connecting. Wait a moment, or stop voice to type.' }); }
      else { this.message('user', clean, this.referenceSelection().references); this.update({ references: [], referenceBytes: {}, messages: [...this.state.messages, { id: `voice-wait-${requestId}`, role: 'assistant', text: 'Thinking…', stage: 'Thinking', startedAt: this.typedVoiceStarts.get(requestId), pending: true }] }); this.voiceUpdate(); }
      return;
    }
    const selection = this.referenceSelection();
    this.message('user', clean, selection.references);
    this.update({ references: [], referenceBytes: {}, error: '' });
    this.requestStartedAt = Date.now();
    const userId = this.state.messages.at(-1)!.id;
    this.requestMessageId = userId;
    try {
      const decision = explicitDirectorDecision(clean);
      if (!readOnly && decision && this.state.proposal) { await this.decide(decision); return; }
      if (!readOnly && /^(retry|try again|check progress|status)$/i.test(clean) && this.state.execution) {
        if (this.state.execution.status === 'failed') await this.decide('approve');
        else {
          const pendingId = uid(), stopEpoch = this.stopEpoch;
          this.update({ busy: true, messages: [...this.state.messages, { id: pendingId, role: 'assistant', text: 'Checking your progress…', stage: 'Checking progress', pending: true, startedAt: this.requestStartedAt }] });
          try { await this.checkProgress(); }
          finally { this.update({ busy: false, messages: this.state.messages.filter(message => message.id !== pendingId) }); this.watch(); }
          if (stopEpoch !== this.stopEpoch) return;
          const execution = this.state.execution;
          if (execution && !this.state.messages.some(message => message.queryId === userId && !message.pending)) this.reply(this.state.error || (execution.status === 'running' ? 'Still preparing your changes. The current stage is shown above.' : `Your request is ${execution.status}.`), this.state.error ? 'Error' : execution.status === 'running' ? 'Checking progress' : 'Responded');
        }
        return;
      }
      await this.plan(clean, () => true, selection, { ...this.sceneSnapshot(), readOnly });
    } catch (error) { this.update({ error: (error as Error).message || 'Director could not complete this request. Please try again.' }); }
    finally {
      if (this.state.messages.some(message => message.id === userId) && !this.state.messages.some(message => message.queryId === userId && !message.pending)) this.reply('Request stopped before I could finish. Please try again.', 'Stopped');
      this.requestStartedAt = undefined; this.requestMessageId = undefined;
    }
  }
  private async plan(text: string, stillAuthorized: () => boolean = () => true, selection = this.referenceSelection(), snapshot = this.sceneSnapshot(), startedAt = this.requestStartedAt ?? Date.now()): Promise<DirectorTurn> {
    const stopEpoch = this.stopEpoch, originalAuthorization = stillAuthorized;
    stillAuthorized = () => stopEpoch === this.stopEpoch && originalAuthorization();
    const result = await this.requestPlan(text, selection, snapshot, startedAt, stillAuthorized);
    if (result.proposal && stillAuthorized()) {
      const run = this.iteration?.executionId === result.proposal.id ? this.iteration : undefined;
      const authorized = () => stillAuthorized() && (!run || this.iteration === run);
      if (!this.voice) this.reply(result.message);
      await this.decide('approve', authorized, true, startedAt);
      return { ...result, message: this.state.error || (this.state.execution?.status === 'applied' ? 'Done.' : 'On it.'), proposal: this.state.proposal ?? result.proposal };
    }
    return result;
  }
  private async requestPlan(text: string, selection: ReferenceSelection, snapshot: RequestScene, startedAt: number, stillAuthorized: () => boolean): Promise<DirectorTurn> {
    if (this.state.busy) throw new Error('Wait for the current director response before sending another request.');
    if (studio.get().project.id === this.projectId) studio.persistNow();
    this.requestRevision++;
    this.lastRequest = text;
    const pendingId = uid();
    this.update({ busy: true, error: '', messages: [...this.state.messages, { id: pendingId, role: 'assistant' as const, text: 'Reading your scene…', stage: 'Reading scene', startedAt, pending: true }].slice(-100) });
    const controller = new AbortController(); this.abort = controller;
    try {
      if (!snapshot.frame) {
        if (snapshot.camera) snapshot.frame = await renderDirectorSnapshot({ project: snapshot.project, time: snapshot.context.time }, snapshot.camera);
        else { await prepareDirectorFrame(); snapshot.frame = captureDirectorFrame(); }
      }
      snapshot.surfaceProbes ??= captureDirectorSurfaceProbes({ project: snapshot.project, time: snapshot.context.time }, snapshot.context.objectId ?? undefined, { view: snapshot.frame.view, lens: snapshot.camera?.lens });
      const request = this.input(text, selection, snapshot);
      if (controller.signal.aborted || studio.get().project.id !== this.projectId) return { message: 'Request stopped.' };
      this.update({ messages: this.state.messages.map(message => message.id === pendingId ? { ...message, text: 'Thinking… Planning your scene…', stage: 'Planning' } : message) });
      const turn = await api.directorTurn(request, controller.signal);
      const result = { ...turn, message: turn.message.trim() || turn.proposal?.summary || 'I couldn’t produce a response. Please try again.' };
      if (controller.signal.aborted || !this.active || studio.get().project.id !== this.projectId || !stillAuthorized()) {
        if (result.proposal) void api.directorDecision(result.proposal, 'cancel', request.project).catch(() => {});
        return { message: 'Request stopped.' };
      }
      if (request.agent.mode === 'explore' && result.proposal) {
        void api.directorDecision(result.proposal, 'cancel', request.project).catch(() => {});
        delete result.proposal;
        result.message += ' This request is read-only; no scene changes were applied.';
      }
      this.update({ agentDetails: result.agent, agentRefresh: this.state.agentRefresh + 1 });
      const world = result.proposal?.actions.find(action => action.kind === 'generate_environment');
      if (world?.kind === 'generate_environment' && result.proposal && this.state.agentSettings.mode === 'iterate') {
        const iteration = this.iteration ?? { settings: { ...this.state.agentSettings }, brief: text, selection, attempts: 0, spent: 0, executionId: '' };
        const cost = environmentCost(world.quality, environmentSourceIds(world).length).usd;
        if (iteration.attempts >= iteration.settings.maxAttempts || iteration.spent + cost > iteration.settings.maxCostUsd) {
          void api.directorDecision(result.proposal, 'cancel', request.project).catch(() => {});
          this.stopIteration();
          const message = 'Iteration finished at your attempt or cost limit. Your saved takes are available to compare.';
          this.reply(message); return { message, agent: result.agent };
        }
        iteration.attempts++; iteration.spent += cost; iteration.executionId = result.proposal.id;
        this.iteration = iteration; this.update({ iterationActive: true });
      }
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
  async decide(decision: 'approve' | 'cancel', stillAuthorized: () => boolean = () => true, quiet = false, startedAt = this.requestStartedAt ?? Date.now()) {
    const stopEpoch = this.stopEpoch, originalAuthorization = stillAuthorized;
    stillAuthorized = () => stopEpoch === this.stopEpoch && originalAuthorization();
    const proposal = this.state.proposal; if (!proposal || this.state.busy) return;
    if (decision === 'cancel') this.stopIteration();
    if (!stillAuthorized()) return;
    this.requestRevision++;
    const pendingId = uid();
    this.update({ busy: true, error: '', messages: [...this.state.messages, { id: pendingId, role: 'assistant', text: decision === 'cancel' ? 'Cancelling the remaining changes…' : 'Starting your changes…', stage: decision === 'cancel' ? 'Cancelling' : 'Starting', startedAt, pending: true }] });
    try {
      const project = decision === 'approve' ? this.requestProject ?? this.current().project : this.current().project;
      let result = await api.directorDecision(proposal, decision, project);
      if (!stillAuthorized() && decision === 'approve') {
        this.autoApply = false;
        result = await api.directorDecision(result.proposal, 'cancel', project);
      }
      this.autoApply = decision === 'approve' && stillAuthorized() && result.status !== 'cancelled'; this.remember(result);
      if (decision === 'approve' && (result.id !== this.state.execution?.id || this.state.execution?.status === 'failed')) { this.executionStarts.clear(); this.executionStarts.set(result.id, startedAt); }
      this.update({ proposal: result.proposal, execution: result });
      if (result.status === 'cancelled') { studio.clearDirectorStage(); studio.patch({ preview: null }); }
      if (!quiet && !this.voice) {
        if (result.status === 'cancelled') { const reply = 'Cancelled the remaining changes.'; this.reply(reply, 'Cancelled'); }
        else this.reply(result.status === 'running' ? 'Preparing your changes. You can keep editing.' : result.status === 'failed' ? result.error || 'Preparation failed. Retry or revise the request.' : 'Your changes are ready.', result.status === 'failed' ? 'Error' : 'Responded');
      }
      this.voiceUpdate();
    } catch (error) { this.autoApply = false; this.update({ error: (error as Error).message }); }
    finally { this.update({ busy: false, messages: this.state.messages.filter(message => message.id !== pendingId) }); this.watch(); }
  }
  private watch() {
    clearTimeout(this.poll);
    if (!this.active || !this.state.execution || this.state.busy) return;
    const execution = this.state.execution;
    if (execution.status === 'running') {
      this.poll = setTimeout(() => { void api.directorExecution(execution.id).then(result => {
        if (this.state.execution !== execution || !this.active) return;
        this.update({ execution: result, proposal: result.proposal }); this.remember(result); this.watch();
      }).catch(error => { if (this.state.execution !== execution || !this.active) return; this.update({ error: error.message }, null); this.poll = setTimeout(() => this.watch(), 3000); }); }, 1200);
    } else if (execution.status === 'ready') {
      if (!this.autoApply || execution.proposal.status !== 'approved' || this.applied.has(execution.id)) return;
      if (studio.get().project.id !== this.projectId) return;
      if (document.hidden || studio.directorBusy()) { this.poll = setTimeout(() => this.watch(), 500); return; }
      try {
        studio.applyDirector(execution); this.applied.add(execution.id); this.autoApply = false;
        const applied: DirectorExecution = { ...execution, status: 'applied', proposal: { ...execution.proposal, status: 'applied' } };
        this.update({ execution: applied, proposal: applied.proposal }); this.remember(applied);
        this.reply(execution.proposal.actions.every(action => action.kind === 'set_placement') ? 'Marker placed.' : 'Changes applied. You can undo them from the editor.', 'Complete', this.executionStarts.get(execution.id));
        this.voiceUpdate(true);
        void api.directorDecision(execution.proposal, 'applied', studio.get().project).catch(() => { /* Local recovery is cleared before acknowledging application. */ });
        if (execution.proposal.actions.some(action => action.kind === 'generate_environment')) void this.assessGeneratedTake(execution);
      } catch (error) { this.autoApply = false; this.update({ error: (error as Error).message }); }
    } else if (execution.status === 'failed') { this.stopIteration(); this.autoApply = false; this.update({ error: execution.error ?? 'Preparation failed. Retry or revise the request.' }, null); this.voiceUpdate(); }
  }
  private async assessGeneratedTake(execution: DirectorExecution) {
    const controller = new AbortController(); this.assessmentAbort = controller;
    const revision = this.requestRevision, project = this.current().project, signature = sceneSignature(project);
    const stillCurrent = () => !controller.signal.aborted && this.active && revision === this.requestRevision && studio.get().project.id === this.projectId && sceneSignature(studio.get().project) === signature;
    try {
      this.update({ agentRefresh: this.state.agentRefresh + 1 });
      await prepareDirectorFrame({ project, time: this.context().time });
      if (!stillCurrent()) return;
      const snapshot = this.sceneSnapshot(), frame = snapshot.frame ?? captureDirectorFrame({ project, time: snapshot.context.time });
      snapshot.frame = frame;
      const views: DirectorView[] = [{ id: 'current', label: 'Main view', image: frame.image }];
      for (const [id, offset] of [['left', -.5], ['right', .5]] as const) {
        if (!stillCurrent()) return;
        const rendered = await renderDirectorSnapshot({ project, time: snapshot.context.time }, { view: { ...frame.view, position: [frame.view.position[0] + offset, frame.view.position[1], frame.view.position[2]] } });
        views.push({ id, label: `${id} nearby view`, image: rendered.image });
      }
      if (!stillCurrent()) return;
      const result = await api.directorAssessTake(this.projectId, execution.id, { ...this.input('Assess the generated scene', this.referenceSelection(), snapshot), agentViews: views }, signature, controller.signal);
      if (!stillCurrent()) return;
      this.update({ agentDetails: result.agent, agentRefresh: this.state.agentRefresh + 1 });
      if (result.agent?.assessment) this.message('assistant', result.agent.assessment.summary);
      const run = this.iteration, assessment = result.agent?.assessment;
      if (!run || run.executionId !== execution.id) return;
      const nextCost = environmentCost(run.selection.environmentQuality, run.selection.references.length).usd;
      if (!assessment?.improvedPrompt || run.attempts >= run.settings.maxAttempts || run.spent + nextCost > run.settings.maxCostUsd || !assessment.suggestions.length) {
        this.stopIteration(); this.message('assistant', 'Iteration finished. Your saved takes are available to compare.'); return;
      }
      const nextSnapshot = this.sceneSnapshot(); nextSnapshot.agentTask = { kind: 'iteration', brief: run.brief, prompt: assessment.improvedPrompt };
      await this.plan('Generate the next scene attempt for the original brief, using the revised prompt in agentTask.', () => !controller.signal.aborted && this.active && this.iteration === run && studio.get().project.id === this.projectId && sceneSignature(studio.get().project) === signature, run.selection, nextSnapshot);
    } catch (error) {
      if (stillCurrent()) { this.stopIteration(); this.message('assistant', `Scene assessment could not finish. ${(error as Error).message}`); }
    } finally {
      if (this.iteration?.executionId === execution.id && !stillCurrent()) this.stopIteration();
      if (this.assessmentAbort === controller) this.assessmentAbort = undefined;
    }
  }
  async startVoice() {
    if (this.state.voice !== 'off') return;
    try {
      await prepareDirectorFrame();
      if (!this.active || studio.get().project.id !== this.projectId) return;
      const frame = captureDirectorFrame(); this.update({ error: '' }); this.cancelledTools.clear(); this.voiceApprovals.clear(); const epoch = ++this.voiceEpoch;
      const voice = new DirectorVoice(event => { if (epoch === this.voiceEpoch) void this.voiceEvent(event).catch(error => this.update({ error: error.message })); }, status => { if (epoch === this.voiceEpoch) { if (status === 'off') { this.voice = undefined; this.stopVoice(); } else this.update({ voice: status }); } }, error => { this.update({ error }); });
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
  private finishVoicePending(text: string, stage: string, messages = this.state.messages): ChatMessage[] {
    return messages.map(message => message.pending && message.id.startsWith('voice-') ? { ...message, text, pending: false, stage, elapsedMs: Math.max(0, Date.now() - (message.startedAt ?? Date.now())) } : message);
  }
  stopVoice = () => {
    this.voice?.stop(); this.voice = undefined; this.voiceEpoch++; this.voiceScenes.clear(); this.typedVoiceScenes.clear(); this.voiceReferences.clear(); this.typedVoiceReferences.clear(); this.voiceStarts.clear(); this.typedVoiceStarts.clear();
    this.update({ voice: 'off', microphoneMuted: false, messages: this.finishVoicePending('Voice stopped before I could finish this response. Please try again.', 'Stopped') });
  };
  private async voiceEvent(event: VoiceEvent) {
    if (event.type === 'speech-start') { this.stopIteration(); this.voiceUpdate(true); return; }
    if (event.type === 'input-start' && typeof event.turn === 'number' && Number.isInteger(event.turn)) {
      this.stopIteration();
      const proposal = this.state.proposal;
      const typedSelection = typeof event.requestId === 'string' ? this.typedVoiceReferences.get(event.requestId) : undefined;
      const typedScene = typeof event.requestId === 'string' ? this.typedVoiceScenes.get(event.requestId) : undefined;
      const startedAt = (typeof event.requestId === 'string' ? this.typedVoiceStarts.get(event.requestId) : undefined) ?? Date.now();
      this.voiceStarts.set(event.turn, startedAt);
      if (this.voiceStarts.size > 32) this.voiceStarts.delete(this.voiceStarts.keys().next().value!);
      const id = `voice-${this.voiceEpoch}-assistant-${event.turn}`;
      this.update({ messages: [...this.finishVoicePending('This response was interrupted by a newer request.', 'Interrupted', this.state.messages.filter(message => message.id !== `voice-wait-${event.requestId}` && message.id !== id)), { id, role: 'assistant', text: 'Thinking…', stage: 'Thinking', startedAt, pending: true }] });
      this.voiceScenes.set(event.turn, typedScene ?? this.sceneSnapshot());
      this.voiceReferences.set(event.turn, typedSelection ?? this.referenceSelection());
      if (typeof event.requestId === 'string') { this.typedVoiceReferences.delete(event.requestId); this.typedVoiceScenes.delete(event.requestId); this.typedVoiceStarts.delete(event.requestId); }
      if (this.voiceReferences.size > 32) { const oldest = this.voiceReferences.keys().next().value!; this.voiceReferences.delete(oldest); this.voiceScenes.delete(oldest); }
      this.voiceApprovals.set(event.turn, { proposalId: proposal?.id, revision: proposal?.revision, consumed: false });
      if (this.voiceApprovals.size > 32) this.voiceApprovals.delete(this.voiceApprovals.keys().next().value!);
      return;
    }
    if (event.type === 'reconnecting' || event.type === 'interrupted') {
      this.update({ messages: this.finishVoicePending(event.type === 'reconnecting' ? 'Voice is reconnecting. Please repeat this request when it is ready.' : 'This voice response was interrupted. Please try again.', event.type === 'reconnecting' ? 'Reconnecting' : 'Interrupted') }); return;
    }
    if (event.type === 'turn-complete' && typeof event.turn === 'number') {
      const id = `voice-${this.voiceEpoch}-assistant-${event.turn}`, startedAt = this.voiceStarts.get(event.turn);
      const existing = this.state.messages.find(message => message.id === id);
      const text = typeof event.text === 'string' && event.text.trim() ? event.text : existing && !existing.pending ? existing.text : 'I couldn’t produce a response. Please try again.';
      const message = { ...this.response(text, 'Responded', startedAt), id };
      this.update({ messages: existing ? this.state.messages.map(m => m.id === id ? message : m) : [...this.state.messages, message] });
      return;
    }
    if (event.type === 'transcript' && (event.role === 'user' || event.role === 'assistant') && typeof event.text === 'string') {
      const id = `voice-${this.voiceEpoch}-${event.role}-${event.turn}`;
      const message: ChatMessage = { ...(event.role === 'assistant' ? this.response(event.text, 'Responding', typeof event.turn === 'number' ? this.voiceStarts.get(event.turn) : undefined) : { role: event.role, text: event.text }), id, ...(event.role === 'user' ? { references: (typeof event.turn === 'number' ? this.voiceReferences.get(event.turn) : undefined)?.references ?? this.referenceSelection().references } : {}) };
      const pending = event.role === 'user' && this.state.messages.find(m => m.id === `voice-${this.voiceEpoch}-assistant-${event.turn}` && m.pending);
      if (pending && !this.state.messages.some(m => m.id === id)) {
        this.update({ messages: [...this.state.messages.filter(m => m !== pending), message, pending] }); return;
      }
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
        result = await this.plan(typeof event.utterance === 'string' && event.utterance.trim() ? event.utterance : args.request, authorized, selection ?? this.referenceSelection(), typeof event.turn === 'number' ? this.voiceScenes.get(event.turn) ?? this.sceneSnapshot() : this.sceneSnapshot(), typeof event.turn === 'number' ? this.voiceStarts.get(event.turn) : undefined);
      } else if (event.name === 'director_decision') {
        const args = z.object({ decision: z.enum(['approve', 'cancel']), proposalId: z.string(), revision: z.number().int() }).parse(event.args);
        const proposal = this.state.proposal;
        const approval = typeof event.turn === 'number' ? this.voiceApprovals.get(event.turn) : undefined;
        if (explicitDirectorDecision(String(event.utterance ?? '')) !== args.decision || !proposal || args.proposalId !== proposal.id || args.revision !== proposal.revision || !approval || approval.consumed || approval.proposalId !== args.proposalId || approval.revision !== args.revision) throw new Error('Ask for a clear yes or cancel for the current proposal. No change was authorized.');
        approval.consumed = true;
        await this.decide(args.decision, authorized, false, typeof event.turn === 'number' ? this.voiceStarts.get(event.turn) : undefined);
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
