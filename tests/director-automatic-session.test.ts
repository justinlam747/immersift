import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeProject } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { DirectorSession } from '../src/core/directorSession';
import type { DirectorAction, DirectorExecution, DirectorProposal } from '../src/core/director';

const mocks = vi.hoisted(() => ({ current: {} as any, turn: vi.fn(), decision: vi.fn(), execution: vi.fn(), apply: vi.fn(), project: vi.fn(), clearConversation: vi.fn(), assess: vi.fn(), busy: false }));
vi.mock('../src/core/store', () => ({ studio: { get: () => mocks.current, patch: vi.fn(), persistNow: vi.fn(), clearDirectorStage: vi.fn(), directorBusy: () => mocks.busy, applyDirector: mocks.apply } }));
vi.mock('../src/core/api', () => ({ api: { directorTurn: mocks.turn, directorDecision: mocks.decision, directorExecution: mocks.execution, directorAgentProject: mocks.project, directorClearConversation: mocks.clearConversation, directorAssessTake: mocks.assess } }));
vi.mock('../src/scene/directorCapture', () => ({ captureDirectorSurfaceProbes: () => undefined, captureDirectorView: () => undefined, prepareDirectorFrame: async () => {}, renderDirectorSnapshot: async (_scene: unknown, camera: any) => ({ image: 'data:image/jpeg;base64,YQ==', view: camera.view }), captureDirectorFrame: () => ({ image: 'data:image/jpeg;base64,YQ==', view: { position: [0, 0, 0], rotation: [0, 0, 0], fov: 45 } }) }));

beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('document', { hidden: false });
  mocks.current = { project: makeProject(), time: 0, selectionActive: false, directorPlacement: null }; mocks.busy = false;
  mocks.project.mockResolvedValue({ messages: [] }); mocks.clearConversation.mockResolvedValue({ messages: [] }); mocks.assess.mockResolvedValue({ message: 'Assessed.' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function proposal(actions: DirectorAction[]): DirectorProposal {
  return { id: 'request', sessionId: 'session', projectId: mocks.current.project.id, revision: 1, baseSignature: sceneSignature(mocks.current.project), summary: 'Make the changes.', status: 'pending', actions };
}
function session() { const session = new DirectorSession(mocks.current.project.id); session.setActive(true); return session; }
function ready(plan: DirectorProposal): DirectorExecution { return { id: plan.id, proposal: { ...plan, status: 'approved' }, status: 'ready', animations: {} }; }

it('resumes a pending request saved by main before branch integration', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  const running: DirectorExecution = { ...ready(plan), status: 'running' };
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'immersift-director-execution'
      ? JSON.stringify({ projectId: plan.projectId, sessionId: plan.sessionId, executionId: running.id }) : null,
    setItem: vi.fn(), removeItem: vi.fn(),
  });
  mocks.execution.mockResolvedValue(running);
  const s = new DirectorSession(plan.projectId);
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.execution).toHaveBeenCalledWith(running.id);
  expect(s.id).toBe(plan.sessionId);
  expect(s.get().execution).toEqual(running);
  s.setActive(false);
});

it('stops planning, ignores a late proposal, and accepts another query', async () => {
  let release!: (value: unknown) => void;
  mocks.turn.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const s = session(), request = s.send('Frame the scene');
  await vi.advanceTimersByTimeAsync(1000);
  const signal = mocks.turn.mock.calls[0][1] as AbortSignal;
  s.stop(); expect(signal.aborted).toBe(true);
  expect(s.get().messages.at(-1)).toMatchObject({ text: 'Request stopped.', stage: 'Stopped', elapsedMs: 1000 });
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  release({ message: 'Too late', proposal: plan }); await request;
  expect(mocks.decision).not.toHaveBeenCalledWith(plan, 'approve', expect.anything());
  expect(mocks.apply).not.toHaveBeenCalled(); expect(s.get().busy).toBe(false);
  expect(s.get().messages.some(message => message.pending)).toBe(false);
  mocks.turn.mockResolvedValueOnce({ message: 'Ready for another request.' });
  await s.send('Try something else');
  expect(s.get().messages.at(-1)?.text).toBe('Ready for another request.'); s.setActive(false);
});

it('cancels a delayed approval after Stop without applying its result', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  let release!: (value: DirectorExecution) => void;
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
  mocks.decision.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ ...ready(plan), status: 'cancelled', proposal: { ...plan, status: 'cancelled' } });
  const s = session(), request = s.send('Frame the scene');
  await vi.advanceTimersByTimeAsync(1000); s.stop(); release(ready(plan)); await request;
  expect(mocks.decision).toHaveBeenLastCalledWith(ready(plan).proposal, 'cancel', mocks.current.project);
  expect(mocks.apply).not.toHaveBeenCalled(); expect(s.get().execution?.status).toBe('cancelled');
  expect(s.get().messages.some(message => message.pending)).toBe(false); s.setActive(false);
});

it('does not restore automatic application from a status reply after Stop', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  const running: DirectorExecution = { ...ready(plan), status: 'running' };
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan }); mocks.decision.mockResolvedValue(running);
  const s = session(); await s.send('Frame the scene');
  let release!: (value: DirectorExecution) => void;
  mocks.execution.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const status = s.send('status'); s.stop(); release(ready(plan)); await status;
  expect(s.get().messages.at(-1)).toMatchObject({ text: 'Request stopped.', stage: 'Stopped' });
  mocks.execution.mockResolvedValue(ready(plan)); await vi.advanceTimersByTimeAsync(1200);
  expect(mocks.apply).not.toHaveBeenCalled(); s.setActive(false);
});

it('automatically starts with the request snapshot despite editing during planning', async () => {
  const snapshot = mocks.current.project, plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  mocks.turn.mockImplementation(async () => { mocks.current = { ...mocks.current, project: { ...snapshot, name: 'Edited while planning' } }; return { message: plan.summary, proposal: plan }; });
  mocks.decision.mockResolvedValue(ready(plan));
  const s = session(); await s.send('Frame the scene');
  expect(mocks.decision).toHaveBeenCalledWith(plan, 'approve', snapshot);
  expect(mocks.apply).toHaveBeenCalledOnce(); expect(s.get().execution?.status).toBe('applied');
  expect(s.get().messages.some(message => message.text.includes('Changes applied'))).toBe(true);
  s.setActive(false);
});

it('automatically applies generated environments after preparation and further scene edits', async () => {
  const plan = proposal([{ kind: 'generate_environment', name: 'Café', prompt: 'A café', quality: 'draft' }]);
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
  mocks.decision.mockResolvedValue({ ...ready(plan), status: 'running' }); mocks.execution.mockResolvedValue(ready(plan));
  const s = session(); await s.send('Generate a café');
  mocks.current = { ...mocks.current, project: { ...mocks.current.project, name: 'Edited during generation' } };
  await vi.advanceTimersByTimeAsync(1200);
  expect(mocks.apply).toHaveBeenCalledOnce(); expect(s.get().execution?.status).toBe('applied');
  s.setActive(false);
});

it('cancels through chat and does not apply a late completed result', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
  mocks.decision.mockImplementation(async (_plan, decision) => ({ ...ready(plan), status: decision === 'cancel' ? 'cancelled' : 'running', proposal: { ...plan, status: decision === 'cancel' ? 'cancelled' : 'approved' } }));
  const s = session(); await s.send('Frame the scene'); await s.send('cancel');
  await vi.advanceTimersByTimeAsync(2400);
  expect(mocks.apply).not.toHaveBeenCalled(); expect(s.get().execution?.status).toBe('cancelled');
  expect(s.get().messages.some(message => message.text.includes('Cancelled'))).toBe(true); s.setActive(false);
});

it('recovers polling failures in chat without requiring approval again', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
  mocks.decision.mockResolvedValue({ ...ready(plan), status: 'running' });
  mocks.execution.mockRejectedValueOnce(new Error('Status unavailable')).mockResolvedValue(ready(plan));
  const s = session(); await s.send('Frame the scene'); await vi.advanceTimersByTimeAsync(1200);
  expect(s.get().messages.some(message => message.text === 'Status unavailable')).toBe(true);
  expect(s.get().messages.find(message => message.text === 'Status unavailable')?.elapsedMs).toBe(1200);
  await vi.advanceTimersByTimeAsync(4200); expect(mocks.apply).toHaveBeenCalledOnce(); s.setActive(false);
});

it('shows live planning, then freezes the response duration without sending progress metadata to the provider', async () => {
  let release!: (value: { message: string }) => void;
  mocks.turn.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  const s = session(), request = s.send('What should we film?');
  await vi.advanceTimersByTimeAsync(2500);
  expect(s.get().messages.at(-1)).toMatchObject({ pending: true, stage: 'Planning' });
  expect(mocks.turn.mock.calls[0][0].messages).toEqual([{ role: 'user', text: 'What should we film?' }]);
  release({ message: 'A close-up of the character.' }); await request;
  expect(s.get().messages.at(-1)).toMatchObject({ text: 'A close-up of the character.', stage: 'Responded', elapsedMs: 2500 });
  expect(s.get().messages.some(message => message.pending)).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(s.get().messages.at(-1)?.elapsedMs).toBe(2500); s.setActive(false);
});

it('responds to empty results, repeated failures and interrupted queries', async () => {
  const s = session();
  mocks.turn.mockResolvedValueOnce({ message: '   ' }).mockRejectedValue(new Error('Provider unavailable'));
  await s.send('First query');
  expect(s.get().messages.at(-1)?.text).toContain('Please try again');
  await s.send('Second query'); await s.send('Third query');
  expect(s.get().messages.filter(message => message.text === 'Provider unavailable')).toHaveLength(2);
  let release!: (value: { message: string }) => void;
  mocks.turn.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const request = s.send('Fourth query');
  await vi.advanceTimersByTimeAsync(1000); s.setActive(false);
  release({ message: 'Too late' }); await request;
  expect(s.get().messages.at(-1)).toMatchObject({ stage: 'Stopped' });
  expect(s.get().messages.at(-1)?.text).toContain('Request stopped');
});

it('responds when asked for an unchanged execution status and tracks generation through completion', async () => {
  const plan = proposal([{ kind: 'generate_object', objectId: 'chair', name: 'Chair', prompt: 'A chair', dimensions: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] }]);
  const running: DirectorExecution = { ...ready(plan), status: 'running', preparation: { actionIndex: 0, stage: 'object-concept' } };
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan });
  mocks.decision.mockResolvedValue(running); mocks.execution.mockResolvedValue(running);
  const s = session(); await s.send('Generate a chair');
  const startedAt = s.get().messages.at(-1)?.startedAt;
  expect(s.get().messages.at(-1)).toMatchObject({ working: true, stage: 'Generating the object image' });
  await vi.advanceTimersByTimeAsync(1200); await s.send('status');
  expect(s.get().messages.at(-1)?.text).toContain('Still preparing');
  mocks.execution.mockResolvedValue({ ...running, preparation: { actionIndex: 0, stage: 'object-mesh' } });
  await vi.advanceTimersByTimeAsync(1200);
  expect(s.get().messages.find(message => message.stage === 'Generating the object image')).toMatchObject({ working: false, elapsedMs: 2400 });
  expect(s.get().messages.at(-1)).toMatchObject({ working: true, stage: 'Building the 3D object', startedAt });
  mocks.execution.mockResolvedValue(ready(plan)); await vi.advanceTimersByTimeAsync(1200);
  expect(s.get().messages.at(-1)).toMatchObject({ stage: 'Complete', elapsedMs: 3600 });
  expect(s.get().messages.some(message => message.working)).toBe(false); s.setActive(false);
});

it('locks status queries and restores live progress on retry', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  const running: DirectorExecution = { ...ready(plan), status: 'running' };
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan }); mocks.decision.mockResolvedValue(running);
  const s = session(); await s.send('Frame the scene');
  let release!: (value: DirectorExecution) => void;
  mocks.execution.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const status = s.send('status'); expect(s.get().busy).toBe(true);
  await s.send('A competing query'); expect(mocks.turn).toHaveBeenCalledOnce();
  release({ ...running, status: 'failed', error: 'Generation failed' }); await status;
  expect(s.get().messages.at(-1)?.text).toContain('failed');
  await s.send('retry');
  expect(s.get().messages.some(message => message.working)).toBe(true);
  expect(s.get().messages.find(message => message.working)?.startedAt).toBe(Date.now());
  s.setActive(false);
});

it('includes voice thinking and planning in the completed execution duration', async () => {
  const plan = proposal([{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }]);
  mocks.turn.mockResolvedValue({ message: plan.summary, proposal: plan }); mocks.decision.mockResolvedValue(ready(plan));
  const s = session(), voice = { send: vi.fn(() => true), setInputLocked: vi.fn(), stop: vi.fn() };
  (s as any).voice = voice;
  await (s as any).voiceEvent({ type: 'input-start', turn: 1 });
  await vi.advanceTimersByTimeAsync(2100);
  await (s as any).voiceEvent({ type: 'tool', id: 'tool', name: 'director_request', turn: 1, utterance: 'Frame the scene', args: { request: 'Frame the scene' } });
  expect(s.get().messages.find(message => message.stage === 'Complete')?.elapsedMs).toBe(2100);
  s.setActive(false);
});

it('stops a thinking voice turn and freezes its duration', async () => {
  const s = session(), voice = { send: vi.fn(() => true), setInputLocked: vi.fn(), stop: vi.fn() };
  (s as any).voice = voice;
  await (s as any).voiceEvent({ type: 'input-start', turn: 1 });
  await vi.advanceTimersByTimeAsync(1000); s.stop();
  expect(voice.stop).toHaveBeenCalledOnce();
  expect(s.get().messages.at(-1)).toMatchObject({ pending: false, stage: 'Stopped', elapsedMs: 1000 });
  expect(s.get().voice).toBe('off'); s.setActive(false);
});
