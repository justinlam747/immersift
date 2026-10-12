import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Providers } from '../server/providers';
import { makeProject } from '../src/core/project';
import { sceneSignature } from '../src/core/proposals';
import { defaultDirectorAgentSettings, type DirectorAssessment, type DirectorTake } from '../src/core/directorAgent';
import type { DirectorInput } from '../src/core/director';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';
import { environmentCost, environmentSchema, type Environment } from '../src/core/environment';
import { mockProviders, referencePng } from './fixtures/providers';
import { mockWorlds } from './fixtures/environment';

const directories: string[] = [];
async function context(adapter?: Providers['directorAgent'], configured: Partial<Providers['configured']> = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'composition-director-agent-api-'));
  directories.push(dataDir);
  const worlds = mockWorlds(), submit = vi.spyOn(worlds, 'submit');
  const result = await createApp({ dataDir, worlds, providers: store => {
    const providers = mockProviders(store);
    return { ...providers, configured: { ...providers.configured, ...configured }, ...(adapter ? { directorAgent: adapter } : {}) };
  } });
  return { ...result, worlds, submit };
}
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))); });
function input(overrides: Partial<DirectorInput> = {}): DirectorInput {
  return { sessionId: 'agent-session', project: makeProject(), context: { time: 0, objectId: null, clipId: null, placement: null },
    messages: [], text: 'Generate a café scene.', agent: defaultDirectorAgentSettings(), ...overrides };
}
const assessment: DirectorAssessment = { summary: 'The cup is centered and recognizable.', confidence: 'medium', criteria: [
  { criterion: 'fidelity', score: 4, evidence: 'The main shot shows the red cup at the center of the table.', viewIds: ['main-view'] },
], suggestions: ['Soften the fill light.'] };
function generatedEnvironment(): Environment {
  return environmentSchema.parse({ assetId: 'world-splat', name: 'Café', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
    provenance: { name: 'Café', prompt: 'A red cup in a warm café.', quality: 'draft', model: 'marble-1.0-draft', worldId: 'world-one' } });
}
function savedTake(projectId: string): DirectorTake {
  const environment = generatedEnvironment();
  return { id: 'saved-take', executionId: 'saved-take', projectId, brief: 'Generate a café scene with a red cup.', prompt: environment.provenance.prompt,
    strategy: 'faithful', quality: 'draft', referenceAssetIds: [], model: environment.provenance.model, estimatedCostUsd: .184,
    createdAt: '2026-10-12T12:00:00.000Z', status: 'completed', environment };
}

describe('Director agent turn integration', () => {
  it('uses the optional agent adapter, stages actual refined generation inputs, and persists their provenance', async () => {
    const refinedPrompt = 'A red cup on a central table in a warm café, with clear space for the camera.';
    const adapter = vi.fn<NonNullable<Providers['directorAgent']>>(async (_input, _context, execute) => {
      await execute('inspect_scene', {});
      await execute('refine_world_prompt', { prompt: refinedPrompt, reason: 'Keep the cup and clarify the camera space.' });
      await execute('generate_world', { name: 'Café', prompt: refinedPrompt, quality: 'draft' });
      return { kind: 'message', message: 'I prepared one café scene with the original product.' };
    });
    const { app, store, director, submit } = await context(adapter), project = makeProject();
    const front = await store.asset(referencePng, 'image/png', 'reference');
    const back = await store.asset(Buffer.concat([referencePng, Buffer.from('second-view')]), 'image/png', 'reference');
    project.sceneKnowledge = { ...makeSceneKnowledge(), brief: 'A red cup in a café.', quality: 'standard', anchorSourceId: 'front', sources: [
      { id: 'front', assetId: front.id, label: 'Front composition', kind: 'image', role: 'composition', enabled: true },
      { id: 'back', assetId: back.id, label: 'Back composition', kind: 'image', role: 'composition', enabled: true },
    ], facts: [{ id: 'locked-product', text: 'The cup stays red.', sourceIds: ['front'], certainty: 'observed', locked: true }] };
    await director.agent.remember(project.id, { text: 'Always preserve the product.', locked: true });
    const response = await request(app).post('/api/director/turns').send(input({ project })).expect(200);
    expect(adapter).toHaveBeenCalledOnce();
    expect(adapter.mock.calls[0][1].memories[0]).toMatchObject({ text: 'Always preserve the product.', source: 'user', locked: true });
    const action = response.body.proposal.actions[0];
    expect(action).toMatchObject({ kind: 'generate_environment', quality: 'standard', sourceAssetIds: [front.id, back.id], prompt: expect.stringContaining(refinedPrompt) });
    expect(action.prompt).toContain('Preserve: The cup stays red.');
    expect(response.body.agent).toMatchObject({ refinedPrompt, refinementReason: 'Keep the cup and clarify the camera space.' });
    expect(response.body.agent.trace.map((item: { name: string }) => item.name)).toEqual(['inspect_scene', 'refine_world_prompt', 'generate_world']);
    const projectState = (await request(app).get(`/api/director/projects/${project.id}`).expect(200)).body;
    expect(projectState.takes[0]).toMatchObject({ id: response.body.proposal.id, executionId: response.body.proposal.id, projectId: project.id,
      brief: 'Generate a café scene.', prompt: action.prompt, quality: 'standard', referenceAssetIds: [front.id, back.id],
      model: environmentCost('standard', 2).model, estimatedCostUsd: environmentCost('standard', 2).usd, status: 'planned' });
    expect(projectState.messages).toEqual([{ role: 'user', text: 'Generate a café scene.' }, { role: 'assistant', text: response.body.message }]);
    expect(submit).not.toHaveBeenCalled();
  });

  it('keeps legacy provider behavior when agent settings are absent', async () => {
    const adapter = vi.fn<NonNullable<Providers['directorAgent']>>(async () => ({ kind: 'message', message: 'Agent response.' }));
    const { app } = await context(adapter);
    const requestInput = input({ text: 'Where should the desk go?' }); delete requestInput.agent;
    const response = await request(app).post('/api/director/turns').send(requestInput).expect(200);
    expect(response.body.message).toContain('Pick placement point');
    expect(adapter).not.toHaveBeenCalled();
    expect(response.body.agent).toBeUndefined();
  });

  it('does not expose or update persistent memory when memory is disabled', async () => {
    const adapter = vi.fn<NonNullable<Providers['directorAgent']>>(async (_input, _context, execute) => {
      expect(await execute('search_memory', { query: 'product' })).toEqual([]);
      return { kind: 'message', message: 'I will use the current brief.' };
    });
    const { app, director } = await context(adapter), requestInput = input({ text: 'Discuss the product.', agent: { ...defaultDirectorAgentSettings(), memoryEnabled: false } });
    await director.agent.remember(requestInput.project.id, { text: 'Preserve the product.', locked: true });
    await director.agent.recordTurn(requestInput.project.id, 'Prior request.', 'Prior response.');
    await request(app).post('/api/director/turns').send(requestInput).expect(200);
    expect(adapter.mock.calls[0][1]).toMatchObject({ memories: [], summary: '' });
    expect((await director.agent.get(requestInput.project.id)).messages).toHaveLength(2);
    expect((await director.agent.get(requestInput.project.id)).memories[0]).toMatchObject({ source: 'user', locked: true });
  });

  it('provides a bounded history of completed take assessments and user feedback to improve later prompts', async () => {
    const adapter = vi.fn<NonNullable<Providers['directorAgent']>>(async () => ({ kind: 'message', message: 'I will reduce clutter in the next prompt.' }));
    const { app, director } = await context(adapter), requestInput = input({ text: 'Improve the café prompt.' });
    for (let index = 0; index < 5; index++) {
      await director.agent.saveTake({ ...savedTake(requestInput.project.id), id: `prior-take-${index}`, executionId: `prior-take-${index}`, rating: 2, feedback: 'Too much clutter.', assessment });
    }
    await director.agent.saveTake({ ...savedTake(requestInput.project.id), id: 'pending-take', executionId: 'pending-take', status: 'generating' });
    await request(app).post('/api/director/turns').send(requestInput).expect(200);
    const history = adapter.mock.calls[0][1].recentTakes;
    expect(history).toHaveLength(4);
    expect(history?.map(take => take.id)).toEqual(['prior-take-1', 'prior-take-2', 'prior-take-3', 'prior-take-4']);
    expect(history?.[0]).toMatchObject({ rating: 2, feedback: 'Too much clutter.', assessment, prompt: savedTake(requestInput.project.id).prompt });
    expect(history?.[0]).not.toHaveProperty('environment');
  });

  it('rejects an over-budget routed request and never submits a World Labs job', async () => {
    const adapter: Providers['directorAgent'] = async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café with a red cup.', quality: 'draft' });
      return { kind: 'message', message: 'Prepared a café.' };
    };
    const { app, director, submit, store } = await context(adapter), requestInput = input({ agent: { ...defaultDirectorAgentSettings(), maxCostUsd: .2 } });
    requestInput.project.sceneKnowledge = { ...makeSceneKnowledge(), brief: 'A café.', quality: 'standard' };
    const result = await request(app).post('/api/director/turns').send(requestInput).expect(409);
    expect(result.body.error.code).toBe('DIRECTOR_BUDGET_LIMIT');
    expect((await director.agent.get(requestInput.project.id)).takes).toEqual([]);
    expect(await store.list('director-proposals')).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects direct agent world proposals in ordinary discussion without using tool authorization', async () => {
    const { app, submit, store } = await context(async () => ({ kind: 'proposal', message: 'Generate a scene.', actions: [
      { kind: 'generate_environment', name: 'Café', prompt: 'A café.', quality: 'draft' },
    ] }));
    const result = await request(app).post('/api/director/turns').send(input({ text: 'What do you think of this café?' })).expect(409);
    expect(result.body.error.code).toBe('DIRECTOR_GENERATION_INTENT');
    expect(await store.list('director-proposals')).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
  });

  it('discards staged work when the request is cancelled before proposal persistence', async () => {
    const controller = new AbortController();
    const { director, store, submit } = await context(async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café.', quality: 'draft' });
      controller.abort();
      return { kind: 'message', message: 'Prepared a café.' };
    });
    const requestInput = input();
    await expect(director.turn(requestInput, controller.signal)).rejects.toMatchObject({ code: 'DIRECTOR_STOPPED' });
    expect(await store.list('director-proposals')).toEqual([]);
    expect((await director.agent.get(requestInput.project.id)).takes).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
  });

  it('marks a planned take failed when approval cannot start the configured provider', async () => {
    const { app, director, submit } = await context(async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café with a red cup.', quality: 'draft' });
      return { kind: 'message', message: 'Prepared a café.' };
    }, { environments: false });
    const requestInput = input(), result = await request(app).post('/api/director/turns').send(requestInput).expect(200);
    const proposal = result.body.proposal;
    expect((await director.agent.get(requestInput.project.id)).takes[0].status).toBe('planned');
    const rejected = await request(app).post(`/api/director/proposals/${proposal.id}/decision`)
      .send({ sessionId: requestInput.sessionId, revision: proposal.revision, decision: 'approve', project: requestInput.project }).expect(503);
    expect(rejected.body.error.code).toBe('WORLDLABS_NOT_CONFIGURED');
    expect((await director.agent.get(requestInput.project.id)).takes[0].status).toBe('failed');
    expect(submit).not.toHaveBeenCalled();
  });

  it('marks an older planned take cancelled when another pending proposal supersedes it', async () => {
    const { app, director, submit } = await context(async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café with a red cup.', quality: 'draft' });
      return { kind: 'message', message: 'Prepared a café.' };
    });
    const requestInput = input();
    const first = await request(app).post('/api/director/turns').send(requestInput).expect(200);
    const second = await request(app).post('/api/director/turns').send({ ...requestInput, text: 'Generate a café scene with softer light.' }).expect(200);
    const takes = (await director.agent.get(requestInput.project.id)).takes;
    expect(takes.find(take => take.id === first.body.proposal.id)?.status).toBe('cancelled');
    expect(takes.find(take => take.id === second.body.proposal.id)?.status).toBe('planned');
    expect(submit).not.toHaveBeenCalled();
  });

  it('marks an approved take completed automatically without polling Director.get', async () => {
    const { app, director, store, submit } = await context(async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café with a red cup.', quality: 'draft' });
      return { kind: 'message', message: 'Prepared a café.' };
    });
    const requestInput = input(), planned = await request(app).post('/api/director/turns').send(requestInput).expect(200);
    const proposal = planned.body.proposal;
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`)
      .send({ sessionId: requestInput.sessionId, revision: proposal.revision, decision: 'approve', project: requestInput.project }).expect(200);
    await vi.waitFor(async () => {
      expect((await store.get<{ status: string }>('director-executions', proposal.id)).status).toBe('ready');
    }, { timeout: 4000, interval: 30 });
    await vi.waitFor(async () => {
      const take = (await director.agent.get(requestInput.project.id)).takes[0];
      expect(take.status).toBe('completed');
      expect(take.environment?.provenance.worldId).toBe('workshop-world');
    }, { timeout: 1000, interval: 30 });
    expect(submit).toHaveBeenCalledOnce();
  });

  it('marks a detached failed generation without polling Director.get', async () => {
    const { app, director, store, worlds } = await context(async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café.', quality: 'draft' });
      return { kind: 'message', message: 'Prepared a café.' };
    });
    vi.spyOn(worlds, 'submit').mockRejectedValue(new Error('World generation rejected.'));
    const requestInput = input(), planned = await request(app).post('/api/director/turns').send(requestInput).expect(200);
    const proposal = planned.body.proposal;
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`)
      .send({ sessionId: requestInput.sessionId, revision: proposal.revision, decision: 'approve', project: requestInput.project }).expect(200);
    await vi.waitFor(async () => {
      expect((await store.get<{ status: string }>('director-executions', proposal.id)).status).toBe('failed');
      expect((await director.agent.get(requestInput.project.id)).takes[0].status).toBe('failed');
    });
  });

  it('keeps a cancelled take cancelled after a rejected repeat approval', async () => {
    const { app, director, submit } = await context(async (_input, _context, execute) => {
      await execute('generate_world', { name: 'Café', prompt: 'A café.', quality: 'draft' });
      return { kind: 'message', message: 'Prepared a café.' };
    });
    const requestInput = input(), planned = await request(app).post('/api/director/turns').send(requestInput).expect(200);
    const proposal = planned.body.proposal, decision = { sessionId: requestInput.sessionId, revision: proposal.revision, project: requestInput.project };
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`).send({ ...decision, sessionId: 'another-session', decision: 'approve' }).expect(409);
    expect((await director.agent.get(requestInput.project.id)).takes[0].status).toBe('planned');
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`).send({ ...decision, decision: 'cancel' }).expect(200);
    await request(app).post(`/api/director/proposals/${proposal.id}/decision`).send({ ...decision, decision: 'approve' }).expect(409);
    expect((await director.agent.get(requestInput.project.id)).takes[0].status).toBe('cancelled');
    expect(submit).not.toHaveBeenCalled();
  });

  it('synchronizes terminal and interrupted take statuses during server recovery', async () => {
    const { store, director, worlds } = await context(), project = makeProject();
    for (const status of ['ready', 'running', 'cancelled'] as const) {
      const id = `${status}-take`, take = { ...savedTake(project.id), id, executionId: id, status: 'generating' as const, environment: undefined };
      await director.agent.saveTake(take);
      await store.put('director-executions', id, { id, status, project, animations: {}, motionJobIds: {},
        proposal: { id, projectId: project.id, sessionId: 'agent-session', revision: 1, baseSignature: sceneSignature(project), summary: 'A café.',
          status: status === 'cancelled' ? 'cancelled' : 'approved', actions: [{ kind: 'generate_environment', name: 'Café', prompt: take.prompt, quality: take.quality }] },
        ...(status === 'ready' ? { generatedObjects: { 0: { environment: generatedEnvironment(), referenceAssetIds: [] } } } : {}) });
    }
    const restarted = await createApp({ dataDir: store.root, worlds, providers: mockProviders });
    const recovered = (await restarted.director.agent.get(project.id)).takes;
    expect(recovered.find(take => take.id === 'ready-take')).toMatchObject({ status: 'completed', environment: generatedEnvironment() });
    expect(recovered.find(take => take.id === 'running-take')?.status).toBe('failed');
    expect(recovered.find(take => take.id === 'cancelled-take')?.status).toBe('cancelled');
    expect((await store.get<{ status: string }>('director-executions', 'running-take')).status).toBe('failed');
  });
});

describe('Director project memory and take API', () => {
  it('supports memory correction, unlock, forget, conversation clearing, reload, and project isolation', async () => {
    const { app, director, store, worlds } = await context(), projectId = 'project-one';
    const created = await request(app).post(`/api/director/projects/${projectId}/memories`).send({ text: 'Use white light.' }).expect(200);
    const id = created.body.memories[0].id;
    expect(created.body.memories[0]).toMatchObject({ source: 'user', kind: 'preference', locked: true });
    await request(app).post(`/api/director/projects/${projectId}/memories`).send({ id, text: 'Use warm light.', locked: false }).expect(200);
    await director.agent.recordTurn(projectId, 'Keep the cup.', 'The cup stays.');
    const fresh = await createApp({ dataDir: store.root, worlds, providers: mockProviders });
    expect((await request(fresh.app).get(`/api/director/projects/${projectId}`).expect(200)).body).toMatchObject({
      memories: [{ id, text: 'Use warm light.', source: 'user', locked: false }], messages: [{ role: 'user', text: 'Keep the cup.' }, { role: 'assistant', text: 'The cup stays.' }],
    });
    expect((await request(fresh.app).get('/api/director/projects/project-two').expect(200)).body.memories).toEqual([]);
    const cleared = await request(fresh.app).delete(`/api/director/projects/${projectId}/conversation`).expect(200);
    expect(cleared.body.messages).toEqual([]);
    expect(cleared.body.memories).toHaveLength(1);
    expect((await request(fresh.app).delete(`/api/director/projects/${projectId}/memories/${id}`).expect(200)).body.memories).toEqual([]);
    await request(fresh.app).post(`/api/director/projects/${projectId}/memories`).send({ text: 'An assessment.', source: 'assessment' }).expect(400);
    await request(fresh.app).get('/api/director/projects/invalid.id').expect(400);
  });

  it('allows rating/feedback changes and forbids provenance edits or cross-project ratings', async () => {
    const { app, director } = await context(), projectId = 'project-one';
    await director.agent.saveTake(savedTake(projectId));
    const updated = await request(app).patch(`/api/director/projects/${projectId}/takes/saved-take`).send({ rating: 5, feedback: 'Keep this one.' }).expect(200);
    expect(updated.body.takes[0]).toMatchObject({ rating: 5, feedback: 'Keep this one.', prompt: savedTake(projectId).prompt });
    await request(app).patch(`/api/director/projects/${projectId}/takes/saved-take`).send({ feedback: '' }).expect(200);
    await request(app).patch(`/api/director/projects/${projectId}/takes/saved-take`).send({ rating: 6 }).expect(400);
    await request(app).patch(`/api/director/projects/${projectId}/takes/saved-take`).send({ prompt: 'A different scene.' }).expect(400);
    await request(app).patch('/api/director/projects/project-two/takes/saved-take').send({ rating: 2 }).expect(404);
  });

  it('assesses only a completed saved take currently applied with a matching scene signature', async () => {
    const adapter = vi.fn<NonNullable<Providers['directorAgent']>>(async (_input, _context, execute) => {
      await execute('capture_scene_views', {});
      await execute('assess_scene', { assessment });
      return { kind: 'message', message: assessment.summary };
    });
    const { app, director, submit } = await context(adapter), project = makeProject();
    await director.agent.remember(project.id, { text: 'Always preserve the product.', locked: true });
    await director.agent.saveTake(savedTake(project.id));
    const pathPrefix = `/api/director/projects/${project.id}/takes/saved-take/assessment`;
    const viewInput = input({ project, agentViews: [{ id: 'main-view', label: 'Main shot', image: 'data:image/jpeg;base64,YmluYXJ5' }] });
    await request(app).post(pathPrefix).send({ input: viewInput, signature: sceneSignature(project) }).expect(409);
    project.environment = generatedEnvironment();
    const stale = await request(app).post(pathPrefix).send({ input: viewInput, signature: 'stale-signature' }).expect(409);
    expect(stale.body.error.code).toBe('DIRECTOR_STALE');
    project.environment.provenance.worldId = 'different-world';
    await request(app).post(pathPrefix).send({ input: viewInput, signature: sceneSignature(project) }).expect(409);
    project.environment = generatedEnvironment();
    await director.agent.updateTake(project.id, 'saved-take', { status: 'cancelled' });
    await request(app).post(pathPrefix).send({ input: viewInput, signature: sceneSignature(project) }).expect(409);
    await director.agent.updateTake(project.id, 'saved-take', { status: 'completed' });
    const result = await request(app).post(pathPrefix).send({ input: viewInput, signature: sceneSignature(project) });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.agent.assessment).toEqual(assessment);
    expect(adapter.mock.calls[0][0].agent?.mode).toBe('explore');
    expect(adapter.mock.calls[0][0].agentTask).toEqual({ kind: 'assessment', brief: savedTake(project.id).brief, prompt: savedTake(project.id).prompt });
    expect(result.body.proposal).toBeUndefined();
    const persisted = await director.agent.get(project.id);
    expect(persisted.takes[0]).toMatchObject({ assessment, assessmentSignature: sceneSignature(project) });
    expect(persisted.memories).toEqual([
      expect.objectContaining({ text: 'Always preserve the product.', source: 'user', kind: 'preference', locked: true }),
      expect.objectContaining({ source: 'assessment', kind: 'lesson', locked: false }),
    ]);
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects fabricated view evidence from assessment adapters and leaves the saved assessment unchanged', async () => {
    const { app, director } = await context(async (_input, _context, execute) => {
      await execute('assess_scene', { assessment });
      return { kind: 'message', message: assessment.summary };
    });
    const project = makeProject(); project.environment = generatedEnvironment();
    await director.agent.saveTake(savedTake(project.id));
    const result = await request(app).post(`/api/director/projects/${project.id}/takes/saved-take/assessment`)
      .send({ input: input({ project }), signature: sceneSignature(project) });
    expect(result.status, JSON.stringify(result.body)).toBe(400);
    expect(result.body.error.code).toBe('DIRECTOR_ASSESSMENT_EVIDENCE');
    expect((await director.agent.get(project.id)).takes[0].assessment).toBeUndefined();
  });

  it('passes long briefs and prompts as separate bounded assessment data without overflowing conversation input', async () => {
    const adapter = vi.fn<NonNullable<Providers['directorAgent']>>(async (_input, _context, execute) => {
      await execute('assess_scene', { assessment });
      return { kind: 'message', message: assessment.summary };
    });
    const { app, director } = await context(adapter), project = makeProject(); project.environment = generatedEnvironment();
    const take = { ...savedTake(project.id), brief: 'B'.repeat(4000), prompt: 'P'.repeat(4000) };
    await director.agent.saveTake(take);
    await request(app).post(`/api/director/projects/${project.id}/takes/saved-take/assessment`)
      .send({ input: input({ project, agentViews: [{ id: 'main-view', label: 'Main shot', image: 'data:image/jpeg;base64,YmluYXJ5' }] }), signature: sceneSignature(project) }).expect(200);
    expect(adapter.mock.calls[0][0].agentTask).toEqual({ kind: 'assessment', brief: take.brief, prompt: take.prompt });
    expect(adapter.mock.calls[0][0].text.length).toBeLessThan(4000);
    expect((await director.agent.get(project.id)).takes[0].assessment).toEqual(assessment);
  });
});
