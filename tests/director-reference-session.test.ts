import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { makeProject } from '../src/core/project';
import { DirectorSession } from '../src/core/directorSession';

const mocks = vi.hoisted(() => ({ current: {} as any, turn: vi.fn(), upload: vi.fn(), prepare: vi.fn(), patch: vi.fn() }));
vi.mock('../src/core/store', () => ({ studio: { get: () => mocks.current, patch: mocks.patch } }));
vi.mock('../src/core/api', () => ({ api: { directorTurn: mocks.turn, upload: mocks.upload } }));
vi.mock('../src/scene/directorCapture', () => ({ captureDirectorView: () => undefined, prepareDirectorFrame: mocks.prepare, captureDirectorFrame: () => ({ image: 'data:image/jpeg;base64,YQ==', view: { position: [0, 0, 0], rotation: [0, 0, 0], fov: 45 } }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', { getItem: () => null, removeItem: vi.fn() });
  mocks.current = { project: makeProject(), time: 0, selectionActive: false, directorPlacement: null };
  mocks.turn.mockResolvedValue({ message: 'Ready' }); mocks.prepare.mockResolvedValue(undefined);
  mocks.upload.mockImplementation(async (file: File) => ({ id: file.name.replace('.', '-'), size: file.size }));
});
afterEach(() => vi.unstubAllGlobals());
const file = (name = 'room.png') => new File(['image'], name, { type: 'image/png' });
function session() { const s = new DirectorSession(mocks.current.project.id); s.setActive(true); return s; }

it('retains submitted reference labels in history and clears attachments after sending', async () => {
  const s = session(); await s.attachReferences([file()]); s.labelReference('room-png', 'Workshop');
  await s.send('Follow the reference image');
  expect(mocks.turn.mock.calls[0][0].references).toEqual([{ assetId: 'room-png', label: 'Workshop' }]);
  expect(s.get().references).toEqual([]);
  await s.attachReferences([file()]); s.labelReference('room-png', 'Updated'); await s.send('Make the walls red');
  expect(s.get().messages[0].references?.[0].label).toBe('Workshop');
  expect(mocks.turn.mock.calls[1][0].references[0].label).toBe('Updated');
  s.clear(); expect(s.get().references).toEqual([]); expect(s.get().messages).toEqual([]); s.setActive(false);
});
it('allows image-only requests and isolates references by project', async () => {
  const s = session(); await s.attachReferences([file()]); await s.send('');
  expect(mocks.turn.mock.calls[0][0].text).toBe('Create an environment following the reference image');
  expect(new DirectorSession('another-project').get().references).toEqual([]); s.setActive(false);
});
it('deduplicates content-addressed uploads while preserving the original label', async () => {
  const s = session(); await s.attachReferences([file()]); s.labelReference('room-png', 'Workshop'); await s.attachReferences([file()]);
  expect(s.get().references).toEqual([{ assetId: 'room-png', label: 'Workshop' }]); s.setActive(false);
});
it('rejects unsupported files and over-limit selections without uploading', async () => {
  const s = session(); await s.attachReferences([new File(['x'], 'movie.mp4', { type: 'video/mp4' })]);
  expect(s.get().error).toContain('PNG'); expect(mocks.upload).not.toHaveBeenCalled();
  await s.attachReferences(Array.from({ length: 9 }, (_, index) => file(`room${index}.png`)));
  expect(s.get().error).toContain('eight'); expect(mocks.upload).not.toHaveBeenCalled(); s.setActive(false);
});
it('attaches eight references across batches, preserves them in history and rejects a ninth', async () => {
  const s = session(), files = Array.from({ length: 8 }, (_, index) => file(`room${index}.png`));
  await s.attachReferences(files.slice(0, 4)); await s.attachReferences(files.slice(4));
  expect(s.get().references).toHaveLength(8); expect(mocks.upload).toHaveBeenCalledTimes(8);
  await s.attachReferences([file('extra.png')]);
  expect(s.get().error).toContain('eight'); expect(mocks.upload).toHaveBeenCalledTimes(8);
  await s.send('Follow the reference images'); await s.send('Make the walls red');
  expect(mocks.turn.mock.calls[0][0].references).toHaveLength(8);
  expect(mocks.turn.mock.calls[1][0].messages.find((message: { role: string }) => message.role === 'user').references).toHaveLength(8);
  s.setActive(false);
});
it('does not attach an upload that finishes after clearing or leaving a project', async () => {
  let resolve!: (value: unknown) => void; mocks.upload.mockImplementation(() => new Promise(r => { resolve = r; }));
  const s = session(), uploading = s.attachReferences([file()]); s.clear(); resolve({ id: 'old', size: 5 }); await uploading;
  expect(s.get().references).toEqual([]); s.setActive(false);
});
it('snapshots references at the spoken turn and uses the actual utterance for generation', async () => {
  const s = session(); await s.attachReferences([file()]);
  const voice = { send: vi.fn(), setInputLocked: vi.fn(), stop: vi.fn() };
  (s as any).voice = voice;
  await (s as any).voiceEvent({ type: 'input-start', turn: 1 });
  const snapshot = mocks.current.project;
  mocks.current = { ...mocks.current, project: { ...snapshot, name: 'Changed after input' } };
  s.removeReference('room-png'); await s.attachReferences([file('chair.png')]);
  await (s as any).voiceEvent({ type: 'tool', id: 'tool', name: 'director_request', turn: 1, utterance: 'Follow the reference image', args: { request: 'Invent an open workshop' } });
  expect(mocks.turn.mock.calls[0][0]).toMatchObject({ text: 'Follow the reference image', references: [{ assetId: 'room-png', label: 'room.png' }] });
  expect(mocks.turn.mock.calls[0][0].project).toBe(snapshot);
  expect(s.get().references[0].assetId).toBe('chair-png'); s.setActive(false);
});
it('freezes typed voice references before the WebSocket input-start round trip', async () => {
  const s = session(); await s.attachReferences([file()]);
  const voice = { send: vi.fn(() => true), setInputLocked: vi.fn(), stop: vi.fn() };
  (s as any).voice = voice; (s as any).update({ voice: 'listening' });
  await s.send('Follow the reference image');
  const requestId = voice.send.mock.calls.map(call => (call as any)[0]).find(message => message.type === 'text').requestId;
  const snapshot = mocks.current.project;
  mocks.current = { ...mocks.current, project: { ...snapshot, name: 'Changed after input' } };
  s.removeReference('room-png'); await s.attachReferences([file('chair.png')]);
  await (s as any).voiceEvent({ type: 'input-start', turn: 2, requestId });
  await (s as any).voiceEvent({ type: 'tool', id: 'tool', name: 'director_request', turn: 2, utterance: 'Follow the reference image', args: { request: 'Follow reference' } });
  expect(mocks.turn.mock.calls[0][0].references).toEqual([{ assetId: 'room-png', label: 'room.png' }]);
  expect(mocks.turn.mock.calls[0][0].project).toBe(snapshot); s.setActive(false);
});
