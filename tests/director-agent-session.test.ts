import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject } from '../src/core/project';
import { applyDirectorActions, directorInputSchema, type DirectorExecution, type DirectorProposal, type DirectorTurn } from '../src/core/director';
import { defaultDirectorAgentSettings, type DirectorAssessment, type DirectorTake } from '../src/core/directorAgent';
import { DirectorSession } from '../src/core/directorSession';
import { sceneSignature } from '../src/core/proposals';
import { environmentCost, type Environment } from '../src/core/environment';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';

const mocks = vi.hoisted(() => ({ current: {} as any, turn: vi.fn(), decision: vi.fn(), execution: vi.fn(), apply: vi.fn(), project: vi.fn(), clear: vi.fn(), assess: vi.fn(), remember: vi.fn(), forget: vi.fn(), feedback: vi.fn(), upload: vi.fn(), prepare: vi.fn(), capture: vi.fn(), render: vi.fn(), setEnvironment: vi.fn(), probes: vi.fn(), view: vi.fn() }));
vi.mock('../src/core/store', () => ({ studio: { get: () => mocks.current, patch: vi.fn(), persistNow: vi.fn(), clearDirectorStage: vi.fn(), directorBusy: () => false, applyDirector: mocks.apply, setEnvironment: mocks.setEnvironment } }));
vi.mock('../src/core/api', () => ({ api: { directorTurn: mocks.turn, directorDecision: mocks.decision, directorExecution: mocks.execution, directorAgentProject: mocks.project, directorClearConversation: mocks.clear, directorAssessTake: mocks.assess, directorRemember: mocks.remember, directorForget: mocks.forget, directorTakeFeedback: mocks.feedback, upload: mocks.upload } }));
vi.mock('../src/scene/directorCapture', () => ({ captureDirectorSurfaceProbes: mocks.probes, captureDirectorView: mocks.view, prepareDirectorFrame: mocks.prepare, captureDirectorFrame: mocks.capture, renderDirectorSnapshot: mocks.render }));

let saved = new Map<string, string>(), sequence = 0;
const sessions = new Set<DirectorSession>();
const frame = { image: 'data:image/jpeg;base64,YQ==', view: { position: [1, 2, 3] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], fov: 45 } };
const environment = (id = 'world-one'): Environment => ({ name: 'Oak room', assetId: `asset-${id}`, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0, provenance: { name: 'Oak room', prompt: 'Oak room', quality: 'draft', model: 'marble-1.0-draft', worldId: id, source: 'worldlabs' } });
const assessment = (overrides: Partial<DirectorAssessment> = {}): DirectorAssessment => ({ summary: 'The room preserves the furniture; lighting can improve.', confidence: 'medium', criteria: [{ criterion: 'fidelity', score: 4, evidence: 'The desk appears in the main view.', viewIds: ['current'] }], suggestions: ['Use warmer light.'], improvedPrompt: 'Oak room, preserve furniture, warmer daylight', ...overrides });
function proposal(): DirectorProposal {
  return { id: `take-${++sequence}`, sessionId: 'session', projectId: mocks.current.project.id, revision: sequence, baseSignature: sceneSignature(mocks.current.project), summary: 'Generate the requested room.', status: 'pending', actions: [{ kind: 'generate_environment', name: 'Oak room', prompt: 'Oak room', quality: 'draft' }] };
}
function ready(plan: DirectorProposal): DirectorExecution { return { id: plan.id, proposal: { ...plan, status: 'approved' }, status: 'ready', animations: {}, generatedObjects: { 0: { referenceAssetIds: [], environment: environment(plan.id) } } }; }
function session() { const result = new DirectorSession(mocks.current.project.id); sessions.add(result); result.setActive(true); return result; }
async function flush() { await vi.advanceTimersByTimeAsync(0); }
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function iterate(session: DirectorSession, options = {}) { session.setAgentSettings({ ...defaultDirectorAgentSettings(), mode: 'iterate', ...options }); session.setEnvironmentQuality('draft'); }

beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); saved = new Map(); sequence = 0;
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) });
  vi.stubGlobal('document', { hidden: false });
  mocks.current = { project: makeProject(), time: 1, selectionActive: false, directorPlacement: null };
  mocks.project.mockResolvedValue({ projectId: mocks.current.project.id, memories: [], summary: '', messages: [], takes: [], constraints: { canEdit: true, canGenerate: true }, nextActions: [] });
  mocks.clear.mockResolvedValue({ messages: [] }); mocks.prepare.mockResolvedValue(undefined); mocks.capture.mockReturnValue(frame);
  mocks.render.mockImplementation(async (_scene, camera) => ({ image: 'data:image/jpeg;base64,Yg==', view: camera.view }));
  mocks.turn.mockResolvedValue({ message: 'Here is a prompt to explore.', agent: { trace: [], refinedPrompt: 'Oak room, daylight' } });
  mocks.assess.mockResolvedValue({ message: 'Assessed.', agent: { trace: [], assessment: assessment() } });
  mocks.decision.mockImplementation(async (plan: DirectorProposal, decision: string) => ({ ...ready(plan), ...(decision === 'cancel' ? { status: 'cancelled', proposal: { ...plan, status: 'cancelled' } } : decision === 'applied' ? { status: 'applied', proposal: { ...plan, status: 'applied' } } : {}) }));
  mocks.apply.mockImplementation((execution: DirectorExecution) => { mocks.current = { ...mocks.current, project: applyDirectorActions(mocks.current.project, execution.proposal.actions, execution.animations, false, execution.generatedObjects) }; });
  mocks.setEnvironment.mockImplementation((value: Environment) => { mocks.current = { ...mocks.current, project: { ...mocks.current.project, environment: value } }; });
});
afterEach(() => { for (const session of sessions) session.setActive(false); sessions.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Director project memory and exploration', () => {
  it('forces an assessment request to Explore without changing saved mode and cancels an unexpected server proposal', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValueOnce({ message: 'Unexpected edit.', proposal: plan });
    const s = session(); await s.send('Assess this look without changing anything.', true);
    expect(mocks.turn.mock.calls[0][0].agent.mode).toBe('explore');
    expect(s.get().agentSettings.mode).toBe('generate');
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.decision.mock.calls.map(call => call[1])).toEqual(['cancel']);
    expect(s.get().proposal).toBeNull();
    expect(s.get().messages.some(message => message.text.includes('read-only'))).toBe(true);
  });

  it('uses the frozen image camera for probes that become available after delayed rendering', async () => {
    const frozen = { view: frame.view }, rendered = deferred<typeof frame>();
    mocks.capture.mockImplementationOnce(() => { throw new Error('Loading scene'); });
    mocks.view.mockReturnValue(frozen); mocks.render.mockReturnValueOnce(rendered.promise);
    mocks.probes.mockImplementation((scene, _selected, camera) => camera ? { projectId: scene.project.id, signature: sceneSignature(scene.project), time: scene.time,
      probes: [{ id: 'view_middle_center', label: 'Center', origin: camera.view.position, direction: [0, 0, -1], hit: null }] } : undefined);
    const s = session(), pending = s.send('Probe the scene');
    await flush(); mocks.view.mockReturnValue({ view: { ...frame.view, position: [9, 9, 9] } });
    rendered.resolve(frame); await pending;
    const input = mocks.turn.mock.calls[0][0];
    expect(input.context.view).toEqual(frozen.view);
    expect(input.surfaceProbes.probes[0].origin).toEqual(frozen.view.position);
    expect(mocks.probes.mock.calls.at(-1)?.[2]?.view).toEqual(frozen.view);
  });
  it('restores durable conversation without overwriting a newly started chat', async () => {
    mocks.project.mockResolvedValueOnce({ messages: [{ role: 'user', text: 'Remember oak.' }, { role: 'assistant', text: 'I will remember oak.' }] });
    const restored = session(); await flush();
    expect(restored.get().messages.map(message => message.text)).toEqual(['Remember oak.', 'I will remember oak.']);
    const late = deferred<any>(); mocks.project.mockReturnValueOnce(late.promise);
    const current = session(); await current.send('Explore a room');
    late.resolve({ messages: [{ role: 'assistant', text: 'Older saved chat' }] }); await flush();
    expect(current.get().messages.some(message => message.text === 'Older saved chat')).toBe(false);
    expect(current.get().messages.some(message => message.text === 'Explore a room')).toBe(true);
  });

  it('restores saved settings and skips chat restoration when memory is disabled', async () => {
    const settings = { ...defaultDirectorAgentSettings(), mode: 'explore' as const, strategy: 'creative' as const, memoryEnabled: false };
    saved.set(`composition-director-settings-${mocks.current.project.id}`, JSON.stringify(settings));
    const s = session(); await flush();
    expect(s.get().agentSettings).toEqual(settings); expect(mocks.project).not.toHaveBeenCalled();
    await s.send('Optimize the prompt');
    expect(mocks.turn.mock.calls[0][0].agent).toEqual(settings);
    expect(mocks.decision).not.toHaveBeenCalled(); expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('does not restore a delayed saved chat after memory is disabled', async () => {
    const delayed = deferred<any>(); mocks.project.mockReturnValueOnce(delayed.promise);
    const s = session(); s.setAgentSettings({ ...defaultDirectorAgentSettings(), memoryEnabled: false });
    delayed.resolve({ messages: [{ role: 'assistant', text: 'Earlier remembered conversation' }] }); await flush();
    expect(s.get().messages).toEqual([]);
  });

  it('saves exploration settings and prompt drafts while making no scene mutation', async () => {
    const s = session(), project = mocks.current.project;
    s.setAgentSettings({ ...defaultDirectorAgentSettings(), mode: 'explore', strategy: 'creative', maxAttempts: 3, maxCostUsd: 2 });
    await s.send('Explore how to make the room warmer');
    expect(mocks.turn.mock.calls[0][0].agent).toMatchObject({ mode: 'explore', strategy: 'creative', maxAttempts: 3, maxCostUsd: 2 });
    expect(JSON.parse(saved.get(`composition-director-settings-${s.projectId}`)!)).toMatchObject({ mode: 'explore' });
    expect(s.get().agentDetails?.refinedPrompt).toBe('Oak room, daylight');
    expect(mocks.current.project).toBe(project); expect(mocks.decision).not.toHaveBeenCalled(); expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.assess).not.toHaveBeenCalled();
  });

  it('clears server conversation and rejects an old hydration response', async () => {
    const savedChat = deferred<any>(); mocks.project.mockReturnValueOnce(savedChat.promise);
    const s = session(); s.clear();
    savedChat.resolve({ messages: [{ role: 'assistant', text: 'Old chat' }] }); await flush();
    expect(mocks.clear).toHaveBeenCalledWith(s.projectId); expect(s.get().messages).toEqual([]);
  });
});

describe('Director generated-scene assessment and bounded iteration', () => {
  it('assesses a generated take from the applied environment and three captured viewpoints', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValueOnce({ message: plan.summary, proposal: plan });
    const s = session(); await s.send('Generate an oak room'); await flush();
    expect(mocks.apply).toHaveBeenCalledOnce(); expect(mocks.assess).toHaveBeenCalledOnce();
    const [projectId, takeId, input, signature, signal] = mocks.assess.mock.calls[0];
    expect(projectId).toBe(s.projectId); expect(takeId).toBe(plan.id); expect(input.project.environment.assetId).toBe(`asset-${plan.id}`);
    expect(input.agentViews.map((view: any) => view.id)).toEqual(['current', 'left', 'right']);
    expect(input.agentViews.map((view: any) => view.image)).toEqual([frame.image, 'data:image/jpeg;base64,Yg==', 'data:image/jpeg;base64,Yg==']);
    expect(signature).toBe(sceneSignature(mocks.current.project)); expect(signal).toBeInstanceOf(AbortSignal);
    expect(mocks.render.mock.calls.map(call => call[1].view.position)).toEqual([[.5, 2, 3], [1.5, 2, 3]]);
    expect(s.get().messages.some(message => message.text === assessment().summary)).toBe(true);
    expect(mocks.turn).toHaveBeenCalledOnce();
  });

  it('assesses each applied take before generating a revised attempt and stops at the attempt limit', async () => {
    const assessmentWait = deferred<DirectorTurn>(); mocks.assess.mockReturnValueOnce(assessmentWait.promise);
    mocks.turn.mockImplementation(async () => { const plan = proposal(); return { message: plan.summary, proposal: plan }; });
    const s = session(); iterate(s, { maxAttempts: 2, maxCostUsd: 1 });
    await s.send('Generate an oak room with the same furniture'); await flush();
    expect(mocks.turn).toHaveBeenCalledOnce(); expect(mocks.assess).toHaveBeenCalledOnce(); expect(s.get().iterationActive).toBe(true);
    assessmentWait.resolve({ message: 'Assessed.', agent: { trace: [], assessment: assessment() } }); await flush();
    expect(mocks.turn).toHaveBeenCalledTimes(2); expect(mocks.apply).toHaveBeenCalledTimes(2); expect(mocks.assess).toHaveBeenCalledTimes(2);
    const next = mocks.turn.mock.calls[1][0];
    expect(next.text).toContain('Generate the next scene attempt');
    expect(next.agentTask).toEqual({ kind: 'iteration', brief: 'Generate an oak room with the same furniture', prompt: assessment().improvedPrompt });
    expect(next.agent.maxCostUsd).toBeCloseTo(1 - environmentCost('draft', 0).usd);
    expect(s.get().iterationActive).toBe(false); expect(s.get().messages.at(-1)?.text).toContain('Iteration finished');
  });

  it.each([
    [{ maxAttempts: 1, maxCostUsd: 1 }, 1],
    [{ maxAttempts: 3, maxCostUsd: .3 }, 1],
    [{ maxAttempts: 3, maxCostUsd: .4 }, 2],
  ])('obeys the configured attempt and cost bounds %j', async (limits, count) => {
    mocks.turn.mockImplementation(async () => { const plan = proposal(); return { message: plan.summary, proposal: plan }; });
    const s = session(); iterate(s, limits); await s.send('Generate an oak room'); await flush();
    expect(mocks.turn).toHaveBeenCalledTimes(count); expect(mocks.assess).toHaveBeenCalledTimes(count); expect(s.get().iterationActive).toBe(false);
  });

  it('preserves a 4000-character original brief and revised prompt without exceeding the next-turn input limits', async () => {
    const brief = 'Generate an oak room '.padEnd(4000, 'b'), improvedPrompt = 'Oak room with warmer daylight '.padEnd(4000, 'p');
    const first = proposal(); mocks.turn.mockResolvedValueOnce({ message: first.summary, proposal: first }).mockResolvedValueOnce({ message: 'No more attempts are needed.' });
    mocks.assess.mockResolvedValueOnce({ message: 'Assessed.', agent: { trace: [], assessment: assessment({ improvedPrompt }) } });
    const s = session(); iterate(s); await s.send(brief); await flush();
    expect(mocks.turn).toHaveBeenCalledTimes(2);
    const next = mocks.turn.mock.calls[1][0];
    expect(next.agentTask).toEqual({ kind: 'iteration', brief, prompt: improvedPrompt });
    expect(next.text.length).toBeLessThan(4000); expect(() => directorInputSchema.parse(next)).not.toThrow();
    expect(next.agentTask.brief).toHaveLength(4000); expect(next.agentTask.prompt).toHaveLength(4000);
  });

  it('refuses and cancels a returned iteration proposal when graph reference costs exceed the actual remaining budget', async () => {
    mocks.current.project = { ...mocks.current.project, sceneKnowledge: { ...makeSceneKnowledge(), quality: 'draft', sources: [
      { id: 'front', assetId: 'front-image', label: 'Front', kind: 'image', role: 'composition', enabled: true },
      { id: 'back', assetId: 'back-image', label: 'Back', kind: 'image', role: 'composition', enabled: true },
    ], graph: { nodes: ['source-front', 'source-back', 'request', 'world'], edges: [
      { source: 'source-front', target: 'request' }, { source: 'source-back', target: 'request' }, { source: 'request', target: 'world' },
    ] } } };
    const returned: DirectorProposal[] = [];
    mocks.turn.mockImplementation(async () => {
      const plan = proposal(); plan.actions[0] = { kind: 'generate_environment', name: 'Oak room', prompt: 'Oak room', quality: 'draft', sourceAssetIds: ['front-image', 'back-image'] };
      returned.push(plan); return { message: plan.summary, proposal: plan };
    });
    const s = session(); s.setAgentSettings({ ...defaultDirectorAgentSettings(), mode: 'iterate', maxAttempts: 3, maxCostUsd: .39 });
    await s.send('Generate an oak room'); await flush();
    expect(environmentCost('draft', 2).usd).toBe(.2);
    expect(mocks.turn).toHaveBeenCalledTimes(2); expect(mocks.turn.mock.calls[1][0].agent.maxCostUsd).toBe(.2);
    expect(mocks.decision.mock.calls.filter(call => call[1] === 'approve')).toHaveLength(1);
    expect(mocks.decision.mock.calls.some(call => call[0].id === returned[1].id && call[1] === 'cancel')).toBe(true);
    expect(mocks.apply).toHaveBeenCalledOnce(); expect(mocks.assess).toHaveBeenCalledOnce(); expect(s.get().iterationActive).toBe(false);
  });

  it.each([
    [{ suggestions: [] }], [{ improvedPrompt: undefined }],
  ])('finishes iteration when assessment provides no actionable refinement %j', async (overrides) => {
    const plan = proposal(); mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
    mocks.assess.mockResolvedValue({ message: 'Assessed.', agent: { trace: [], assessment: assessment(overrides) } });
    const s = session(); iterate(s); await s.send('Generate an oak room'); await flush();
    expect(mocks.turn).toHaveBeenCalledOnce(); expect(s.get().iterationActive).toBe(false);
  });

  it.each(['stop', 'cancel', 'navigation', 'user edit', 'new request', 'settings change'] as const)('does not generate a further paid attempt after %s during assessment', async (action) => {
    const plan = proposal(); mocks.turn.mockResolvedValueOnce({ message: plan.summary, proposal: plan });
    const waiting = deferred<DirectorTurn>(); mocks.assess.mockReturnValueOnce(waiting.promise);
    const s = session(); iterate(s); await s.send('Generate an oak room'); await flush();
    expect(mocks.assess).toHaveBeenCalledOnce();
    const signal = mocks.assess.mock.calls[0][4] as AbortSignal;
    if (action === 'stop') s.stopIteration();
    else if (action === 'cancel') s.cancelIteration();
    else if (action === 'navigation') { s.setActive(false); mocks.current = { ...mocks.current, project: makeProject() }; }
    else if (action === 'user edit') mocks.current = { ...mocks.current, project: { ...mocks.current.project, objects: mocks.current.project.objects.map((object: any) => ({ ...object, position: [1, 0, 0] })) } };
    else if (action === 'new request') { mocks.turn.mockResolvedValueOnce({ message: 'Let us discuss the room.' }); await s.send('What do you think of the room?'); }
    else s.setAgentSettings({ ...defaultDirectorAgentSettings(), mode: 'explore' });
    waiting.resolve({ message: 'Assessed.', agent: { trace: [], assessment: assessment() } }); await flush();
    expect(mocks.turn).toHaveBeenCalledTimes(action === 'new request' ? 2 : 1);
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(mocks.decision.mock.calls.filter(call => call[1] === 'approve')).toHaveLength(1);
    if (['stop', 'cancel', 'navigation', 'settings change'].includes(action)) expect(signal.aborted).toBe(true);
  });

  it('stops iteration and exposes an assessment failure without further generation', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan }); mocks.assess.mockRejectedValue(new Error('Vision provider unavailable'));
    const s = session(); iterate(s); await s.send('Generate an oak room'); await flush();
    expect(mocks.turn).toHaveBeenCalledOnce(); expect(s.get().iterationActive).toBe(false);
    expect(s.get().messages.at(-1)?.text).toContain('Scene assessment could not finish. Vision provider unavailable');
  });

  it('does not authorize the revised paid generation after a scene edit while that revision is being planned', async () => {
    const first = proposal(), revised = deferred<DirectorTurn>();
    mocks.turn.mockResolvedValueOnce({ message: first.summary, proposal: first }).mockReturnValueOnce(revised.promise);
    const s = session(); iterate(s); await s.send('Generate an oak room'); await flush();
    expect(mocks.assess).toHaveBeenCalledOnce(); expect(mocks.turn).toHaveBeenCalledTimes(2);
    mocks.current = { ...mocks.current, project: { ...mocks.current.project, duration: 6 } };
    const second = proposal(); revised.resolve({ message: second.summary, proposal: second }); await flush();
    expect(mocks.decision.mock.calls.filter(call => call[1] === 'approve')).toHaveLength(1);
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(s.get().iterationActive).toBe(false);
  });

  it('does not revive stopped iteration when a revised plan returns late', async () => {
    const first = proposal(), revised = deferred<DirectorTurn>();
    mocks.turn.mockResolvedValueOnce({ message: first.summary, proposal: first }).mockReturnValueOnce(revised.promise);
    const s = session(); iterate(s); await s.send('Generate an oak room'); await flush();
    expect(mocks.turn).toHaveBeenCalledTimes(2); s.stopIteration();
    const second = proposal(); revised.resolve({ message: second.summary, proposal: second }); await flush();
    expect(mocks.decision.mock.calls.filter(call => call[1] === 'approve')).toHaveLength(1);
    expect(s.get().iterationActive).toBe(false); expect(mocks.apply).toHaveBeenCalledOnce();
  });

  it('cancels the active generation and skips assessment and further paid attempts', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
    mocks.decision.mockImplementation(async (_plan, decision) => ({ ...ready(plan), status: decision === 'cancel' ? 'cancelled' : 'running', proposal: { ...plan, status: decision === 'cancel' ? 'cancelled' : 'approved' } }));
    const s = session(); iterate(s); await s.send('Generate an oak room'); s.cancelIteration(); await flush(); await vi.advanceTimersByTimeAsync(2500);
    expect(mocks.decision.mock.calls.map(call => call[1])).toEqual(['approve', 'cancel']);
    expect(s.get().execution?.status).toBe('cancelled'); expect(s.get().iterationActive).toBe(false);
    expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.assess).not.toHaveBeenCalled(); expect(mocks.turn).toHaveBeenCalledOnce();
  });

  it('stops further iteration when a new user request arrives during generation', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValueOnce({ message: plan.summary, proposal: plan }).mockResolvedValueOnce({ message: 'Warm light could make the room more inviting.' });
    mocks.decision.mockImplementation(async (_plan, decision) => ({ ...ready(plan), status: decision === 'applied' ? 'applied' : 'running' }));
    mocks.execution.mockResolvedValue(ready(plan));
    const s = session(); iterate(s); await s.send('Generate an oak room');
    expect(s.get().iterationActive).toBe(true); await s.send('What would warmer lighting look like?');
    expect(s.get().iterationActive).toBe(false); await vi.advanceTimersByTimeAsync(1200); await flush();
    expect(mocks.turn).toHaveBeenCalledTimes(2);
    expect(mocks.turn.mock.calls[1][0].text).toBe('What would warmer lighting look like?');
    expect(mocks.turn.mock.calls[1][0].executionId).toBe(plan.id);
    expect(mocks.decision.mock.calls.filter(call => call[1] === 'approve')).toHaveLength(1);
    expect(mocks.apply).toHaveBeenCalledOnce(); expect(s.get().iterationActive).toBe(false);
  });

  it('clears iteration when the current generation is cancelled directly', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValueOnce({ message: plan.summary, proposal: plan });
    mocks.decision.mockImplementation(async (_plan, decision) => ({ ...ready(plan), status: decision === 'cancel' ? 'cancelled' : 'running', proposal: { ...plan, status: decision === 'cancel' ? 'cancelled' : 'approved' } }));
    const s = session(); iterate(s); await s.send('Generate an oak room'); expect(s.get().iterationActive).toBe(true);
    await s.decide('cancel'); await flush();
    expect(s.get().iterationActive).toBe(false); expect(s.get().execution?.status).toBe('cancelled');
    expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.assess).not.toHaveBeenCalled(); expect(mocks.turn).toHaveBeenCalledOnce();
  });

  it('cancels a late initial approval result after iteration was stopped during submission', async () => {
    const plan = proposal(), approval = deferred<DirectorExecution>();
    mocks.turn.mockResolvedValueOnce({ message: plan.summary, proposal: plan });
    mocks.decision.mockImplementation(async (_plan, decision) => decision === 'approve' ? approval.promise : { ...ready(plan), status: 'cancelled', proposal: { ...plan, status: 'cancelled' } });
    const s = session(); iterate(s); const sending = s.send('Generate an oak room'); await flush();
    expect(mocks.decision.mock.calls.map(call => call[1])).toEqual(['approve']);
    expect(s.get().iterationActive).toBe(true); s.stopIteration();
    approval.resolve(ready(plan)); await sending; await flush();
    expect(mocks.decision.mock.calls.map(call => call[1])).toEqual(['approve', 'cancel']);
    expect(s.get().execution?.status).toBe('cancelled'); expect(s.get().iterationActive).toBe(false);
    expect(mocks.apply).not.toHaveBeenCalled(); expect(mocks.assess).not.toHaveBeenCalled(); expect(mocks.turn).toHaveBeenCalledOnce();
  });

  it('does not start assessment or further generation if the scene changes while rendering views', async () => {
    const plan = proposal(); mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
    const rendering = deferred<typeof frame>(); mocks.render.mockReturnValueOnce(rendering.promise);
    const s = session(); iterate(s); await s.send('Generate an oak room'); await flush();
    expect(mocks.render).toHaveBeenCalledOnce();
    mocks.current = { ...mocks.current, project: { ...mocks.current.project, duration: 6 } };
    rendering.resolve(frame); await flush();
    expect(mocks.assess).not.toHaveBeenCalled(); expect(mocks.turn).toHaveBeenCalledOnce();
  });

  it('switches to a saved take only when it belongs to this project and no generation is running', () => {
    const s = session();
    const take: DirectorTake = { id: 'saved-take', projectId: s.projectId, executionId: 'saved-take', brief: 'Oak room', prompt: 'Oak room', strategy: 'faithful', quality: 'draft', referenceAssetIds: [], model: 'marble-1.0-draft', estimatedCostUsd: .184, createdAt: '2026-10-12', status: 'completed', environment: environment() };
    s.applyTake({ ...take, projectId: 'other-project' }); expect(mocks.setEnvironment).not.toHaveBeenCalled();
    s.applyTake(take); expect(mocks.setEnvironment).toHaveBeenCalledWith(take.environment);
    expect(mocks.current.project.environment).toBe(take.environment); expect(mocks.turn).not.toHaveBeenCalled();
    mocks.setEnvironment.mockClear();
    s.setActive(false); s.applyTake(take); expect(mocks.setEnvironment).not.toHaveBeenCalled();
    s.setActive(true); mocks.current = { ...mocks.current, project: makeProject() };
    s.applyTake(take); expect(mocks.setEnvironment).not.toHaveBeenCalled();
  });
});
