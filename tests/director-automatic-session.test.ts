import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeProject } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { DirectorSession } from '../src/core/directorSession';
import type { DirectorAction, DirectorExecution, DirectorProposal } from '../src/core/director';

const mocks = vi.hoisted(() => ({ current: {} as any, turn: vi.fn(), decision: vi.fn(), execution: vi.fn(), apply: vi.fn(), busy: false }));
vi.mock('../src/core/store', () => ({ studio: { get: () => mocks.current, patch: vi.fn(), clearDirectorStage: vi.fn(), directorBusy: () => mocks.busy, applyDirector: mocks.apply } }));
vi.mock('../src/core/api', () => ({ api: { directorTurn: mocks.turn, directorDecision: mocks.decision, directorExecution: mocks.execution } }));
vi.mock('../src/scene/directorCapture', () => ({ captureDirectorView: () => undefined, prepareDirectorFrame: async () => {}, captureDirectorFrame: () => ({ image: 'data:image/jpeg;base64,YQ==', view: { position: [0, 0, 0], rotation: [0, 0, 0], fov: 45 } }) }));

beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('document', { hidden: false });
  mocks.current = { project: makeProject(), time: 0, selectionActive: false, directorPlacement: null }; mocks.busy = false;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function proposal(actions: DirectorAction[]): DirectorProposal {
  return { id: 'request', sessionId: 'session', projectId: mocks.current.project.id, revision: 1, baseSignature: sceneSignature(mocks.current.project), summary: 'Make the changes.', status: 'pending', actions };
}
function session() { const session = new DirectorSession(mocks.current.project.id); session.setActive(true); return session; }
function ready(plan: DirectorProposal): DirectorExecution { return { id: plan.id, proposal: { ...plan, status: 'approved' }, status: 'ready', animations: {} }; }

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
  await vi.advanceTimersByTimeAsync(4200); expect(mocks.apply).toHaveBeenCalledOnce(); s.setActive(false);
});
