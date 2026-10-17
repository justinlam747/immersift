import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DirectorAgentStore } from '../server/directorAgentStore';
import { FileStore } from '../server/storage';
import type { DirectorTake } from '../src/core/directorAgent';

const directories: string[] = [];
async function context() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'composition-director-memory-'));
  directories.push(directory);
  const store = new FileStore(directory);
  await store.init();
  await mkdir(path.join(directory, 'director-agent-projects'), { recursive: true });
  return { store, memory: new DirectorAgentStore(store) };
}
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))); });
function take(id = 'take-one', projectId = 'project-one'): DirectorTake {
  return { id, projectId, executionId: `execution-${id}`, brief: 'A warm café.', prompt: 'A warm café with a red product on its central table.',
    strategy: 'faithful', quality: 'draft', referenceAssetIds: ['product-reference'], model: 'marble-1.0-draft', estimatedCostUsd: .184,
    createdAt: '2026-10-12T12:00:00.000Z', status: 'generating' };
}

describe('persistent Director project memory', () => {
  it('defaults a new project, persists decisions after reload, and isolates project records', async () => {
    const { store, memory } = await context();
    expect(await memory.get('project-one')).toEqual({ projectId: 'project-one', memories: [], summary: '', messages: [], takes: [],
      constraints: { canEdit: true, canGenerate: true }, nextActions: [] });
    await memory.remember('project-one', { text: 'Preserve the red cup.', locked: true });
    await memory.recordTurn('project-one', 'Keep the cup unchanged.', 'I will preserve the cup.');
    await memory.saveTake(take());
    const reloaded = new DirectorAgentStore(new FileStore(store.root));
    expect(await reloaded.get('project-one')).toEqual(await memory.get('project-one'));
    expect((await reloaded.get('project-two')).memories).toEqual([]);
    expect((await reloaded.get('project-two')).takes).toEqual([]);
    expect((await reloaded.events('project-one')).map(event => event.action)).toEqual(['remember', 'record_turn', 'save_take']);
    expect((await reloaded.get('project-one'))).not.toHaveProperty('events');
  });

  it('rejects unsafe project IDs before deriving storage paths', async () => {
    const { memory } = await context();
    await expect(memory.get('../other')).rejects.toMatchObject({ status: 400 });
    await expect(memory.remember('project/../../other', { text: 'A preference.' })).rejects.toMatchObject({ status: 400 });
    await expect(memory.saveTake({ ...take(), projectId: '../other' })).rejects.toMatchObject({ status: 400 });
  });

  it('serializes simultaneous updates across service instances so none are lost', async () => {
    const { store, memory } = await context(), other = new DirectorAgentStore(new FileStore(store.root));
    await Promise.all(Array.from({ length: 20 }, (_, index) => (index % 2 ? other : memory).remember('project-one', { text: `Preference ${index}.` })));
    const project = await memory.get('project-one');
    expect(project.memories).toHaveLength(20);
    expect(new Set(project.memories.map(item => item.text)).size).toBe(20);
    expect(await memory.events('project-one')).toHaveLength(20);
  });

  it('lets the user correct and unlock their memory while refusing agent overwrites', async () => {
    const { memory } = await context();
    const first = await memory.remember('project-one', { text: 'Use white lights.', locked: true });
    const id = first.memories[0].id;
    await expect(memory.remember('project-one', { id, text: 'Use blue lights.' }, 'agent')).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_PROTECTED' });
    expect((await memory.get('project-one')).memories[0].text).toBe('Use white lights.');
    expect((await memory.events('project-one')).at(-1)).toMatchObject({ actorId: 'agent', action: 'remember', status: 'failed', code: 'DIRECTOR_MEMORY_PROTECTED' });
    const corrected = await memory.remember('project-one', { id, text: 'Use warm lights.', locked: false });
    expect(corrected.memories[0]).toMatchObject({ id, text: 'Use warm lights.', locked: false, kind: 'preference', source: 'user' });
    await expect(memory.remember('project-one', { id, text: 'Use blue lights.' }, 'agent')).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_PROTECTED' });
    expect((await memory.forget('project-one', id)).memories).toEqual([]);
    await expect(memory.remember('project-one', { id, text: 'Stale correction.' })).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_NOT_FOUND' });
  });

  it('keeps agent observations as unlocked lessons even when their request claims user authority', async () => {
    const { memory } = await context();
    const state = await memory.remember('project-one', { text: 'The generated table may be too wide.', kind: 'preference', source: 'user', locked: true }, 'agent');
    expect(state.memories[0]).toMatchObject({ kind: 'lesson', source: 'assessment', locked: false });
    const edited = await memory.remember('project-one', { id: state.memories[0].id, text: 'The table has enough clearance.' }, 'agent');
    expect(edited.memories[0]).toMatchObject({ text: 'The table has enough clearance.', kind: 'lesson', source: 'assessment', locked: false });
    const locked = await memory.remember('project-one', { id: edited.memories[0].id, text: 'Keep this table width.', kind: 'preference', locked: true });
    expect(locked.memories[0]).toMatchObject({ source: 'user', locked: true });
    await expect(memory.remember('project-one', { id: locked.memories[0].id, text: 'Change table.' }, 'agent')).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_PROTECTED' });
  });

  it('bounds memory while preserving locks and prevents agent eviction of user preferences', async () => {
    const { memory } = await context();
    const locked = (await memory.remember('project-one', { text: 'Always preserve the product.', locked: true })).memories[0];
    for (let index = 0; index < 34; index++) await memory.remember('project-one', { text: `Lesson ${index}.` }, 'agent');
    const state = await memory.get('project-one');
    expect(state.memories).toHaveLength(32);
    expect(state.memories).toContainEqual(locked);
    expect(state.memories.some(item => item.text === 'Lesson 0.')).toBe(false);
    for (let index = 0; index < 32; index++) await memory.remember('all-user', { text: `User preference ${index}.` });
    await expect(memory.remember('all-user', { text: 'Agent lesson.' }, 'agent')).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_LIMIT' });
    expect((await memory.get('all-user')).memories.every(item => item.source === 'user')).toBe(true);
    for (let index = 0; index < 32; index++) await memory.remember('all-locked', { text: `Locked preference ${index}.`, locked: true });
    await expect(memory.remember('all-locked', { text: 'Extra preference.' })).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_LIMIT' });
  });

  it('retrieves bounded relevant lessons and gives locked user preferences priority', async () => {
    const { memory } = await context();
    await memory.remember('project-one', { text: 'Preserve the original product.', locked: true });
    await memory.remember('project-one', { text: 'Use warm café lighting.' });
    await memory.remember('project-one', { text: 'The café was too bright.' }, 'agent');
    await memory.remember('project-one', { text: 'Mountains need more detail.' }, 'agent');
    const relevant = await memory.search('project-one', 'café lighting', 1);
    expect(relevant.map(item => item.text)).toEqual(['Preserve the original product.', 'Use warm café lighting.']);
    expect((await memory.search('project-one', 'café', 8)).some(item => item.text.includes('Mountains'))).toBe(false);
  });

  it('always includes every locked user correction beyond the relevance limit while bounding other retrieval', async () => {
    const { memory } = await context();
    for (let index = 0; index < 14; index++) await memory.remember('project-one', { text: `Locked product correction ${index}.`, locked: true });
    for (let index = 0; index < 18; index++) await memory.remember('project-one', { text: `Lighting lesson ${index}.` }, 'agent');
    const relevant = await memory.search('project-one', 'lighting', 2);
    expect(relevant).toHaveLength(16);
    expect(relevant.filter(item => item.source === 'user' && item.locked)).toHaveLength(14);
    expect(relevant.filter(item => item.source === 'assessment')).toHaveLength(2);
    expect((await memory.search('project-one', 'lighting', 100))).toHaveLength(32);
    expect((await memory.search('project-one', 'unrelated topic')).filter(item => item.locked)).toHaveLength(14);
  });

  it('compacts old conversation deterministically and clears it without losing memory or takes', async () => {
    const { memory } = await context();
    await memory.remember('project-one', { text: 'Keep the product.' });
    await memory.saveTake(take());
    for (let index = 0; index < 52; index++) await memory.recordTurn('project-one', `User decision ${index}.`, `Acknowledged decision ${index}.`);
    const project = await memory.get('project-one');
    expect(project.messages).toHaveLength(100);
    expect(project.messages[0]).toEqual({ role: 'user', text: 'User decision 2.' });
    expect(project.summary).toBe('User: User decision 0.\nDirector: Acknowledged decision 0.\nUser: User decision 1.\nDirector: Acknowledged decision 1.');
    const cleared = await memory.clearConversation('project-one');
    expect(cleared.messages).toEqual([]);
    expect(cleared.summary).toBe('');
    expect(cleared.memories).toEqual(project.memories);
    expect(cleared.takes).toEqual(project.takes);
  });

  it('omits inline media bytes and stores bounded structured audit events', async () => {
    const { memory, store } = await context();
    await memory.recordTurn('project-one', 'See data:image/jpeg;base64,YmluYXJ5', 'A café.');
    await expect(memory.remember('project-one', { text: 'data:image/jpeg;base64,YmluYXJ5' })).rejects.toMatchObject({ code: 'INVALID_DIRECTOR_RECORD' });
    for (let index = 0; index < 105; index++) await memory.recordEvent('project-one', { action: 'inspect_scene', status: 'completed' });
    const events = await memory.events('project-one');
    expect(events).toHaveLength(100);
    expect(events.at(-1)).toMatchObject({ actorId: 'agent', action: 'inspect_scene', status: 'completed', state: { messages: 2, memories: 0, takes: 0 } });
    expect(await readFile(store.file('director-agent-projects', 'project-one'), 'utf8')).not.toContain('YmluYXJ5');
  });
});

describe('Director generation take history', () => {
  it('saves original prompts, completion assets, assessments, and ratings across reloads', async () => {
    const { store, memory } = await context();
    await memory.saveTake(take());
    const assessment = { summary: 'The product is centered.', confidence: 'medium' as const,
      criteria: [{ criterion: 'composition' as const, score: 4, evidence: 'The product remains centered in the main view.', viewIds: ['main-view'] }], suggestions: ['Increase fill lighting.'] };
    const environment = { assetId: 'world-splat', name: 'Café', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number],
      scale: 1, metricScale: 1, groundOffset: 0, provenance: { name: 'Café', prompt: take().prompt, quality: 'draft' as const, model: take().model, worldId: 'world-one' } };
    await memory.updateTake('project-one', 'take-one', { status: 'completed', environment, assessment, assessmentSignature: 'scene-123', rating: 4, feedback: 'Good composition.' });
    const persisted = (await new DirectorAgentStore(new FileStore(store.root)).get('project-one')).takes[0];
    expect(persisted).toMatchObject({ ...take(), status: 'completed', environment, assessment, assessmentSignature: 'scene-123', rating: 4, feedback: 'Good composition.' });
  });

  it('rejects identity and provenance edits and invalid ratings without changing the saved take', async () => {
    const { memory } = await context();
    await memory.saveTake(take());
    await expect(memory.updateTake('project-one', 'take-one', { projectId: 'project-two' })).rejects.toMatchObject({ code: 'INVALID_DIRECTOR_RECORD' });
    await expect(memory.updateTake('project-one', 'take-one', { prompt: 'A changed prompt.' })).rejects.toMatchObject({ code: 'INVALID_DIRECTOR_RECORD' });
    await expect(memory.updateTake('project-one', 'take-one', { rating: 6 })).rejects.toMatchObject({ status: 400 });
    await expect(memory.updateTake('project-two', 'take-one', { rating: 3 })).rejects.toMatchObject({ code: 'DIRECTOR_TAKE_NOT_FOUND' });
    await expect(memory.saveTake({ ...take(), executionId: 'different-execution' })).rejects.toMatchObject({ code: 'DIRECTOR_TAKE_CONFLICT' });
    expect((await memory.get('project-one')).takes).toEqual([take()]);
    expect((await memory.get('project-two')).takes).toEqual([]);
  });

  it('retains user feedback on repeated saves and rejects raw media or unrecognized fields', async () => {
    const { memory } = await context();
    await memory.saveTake(take());
    await memory.updateTake('project-one', 'take-one', { rating: 5, feedback: 'Keep this take.' });
    await memory.saveTake({ ...take(), status: 'completed' });
    expect((await memory.get('project-one')).takes[0]).toMatchObject({ rating: 5, feedback: 'Keep this take.', status: 'completed' });
    await expect(memory.saveTake({ ...take('take-two'), image: 'data:image/jpeg;base64,YmluYXJ5' } as DirectorTake)).rejects.toMatchObject({ status: 400 });
    await expect(memory.saveTake({ ...take('take-two'), prompt: 'data:image/jpeg;base64,YmluYXJ5' })).rejects.toMatchObject({ status: 400 });
    await expect(memory.updateTake('project-one', 'take-one', { assessment: { summary: 'data:image/jpeg;base64,YmluYXJ5', confidence: 'low',
      criteria: [{ criterion: 'composition', score: 1, evidence: 'Uncertain.', viewIds: ['main-view'] }], suggestions: [] } })).rejects.toMatchObject({ status: 400 });
  });

  it('retains empty prompts for image-following requests and allows clearing feedback', async () => {
    const { memory } = await context();
    await memory.saveTake({ ...take(), prompt: '' });
    await memory.updateTake('project-one', 'take-one', { rating: 4, feedback: 'Try less fill light.' });
    const cleared = await memory.updateTake('project-one', 'take-one', { feedback: '' });
    expect(cleared.takes[0]).toMatchObject({ prompt: '', rating: 4, feedback: '' });
  });

  it('bounds takes without evicting active generation records', async () => {
    const { memory } = await context();
    await memory.saveTake(take('active-take'));
    for (let index = 0; index < 33; index++) await memory.saveTake({ ...take(`take-${index}`), status: 'completed' });
    const takes = (await memory.get('project-one')).takes;
    expect(takes).toHaveLength(30);
    expect(takes[0].id).toBe('active-take');
    expect(takes.some(item => item.id === 'take-0')).toBe(false);
    for (let index = 0; index < 30; index++) await memory.saveTake(take(`active-${index}`, 'all-active'));
    await expect(memory.saveTake(take('active-overflow', 'all-active'))).rejects.toMatchObject({ code: 'DIRECTOR_TAKE_LIMIT' });
  });
});
