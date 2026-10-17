import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runDirectorAgent, directorAgentToolDeclarations } from '../server/directorAgentProvider';
import { FileStore, AppError } from '../server/storage';
import { makeProject } from '../src/core/project';
import { defaultDirectorAgentSettings, type DirectorAgentContext, type DirectorView } from '../src/core/directorAgent';
import type { DirectorInput } from '../src/core/director';
import { referencePng } from './fixtures/providers';
import { defaultCharacterLighting } from '../src/core/sceneTheme';
import { sceneSignature } from '../src/core/proposals';

const store = new FileStore('unused');
const input = (): DirectorInput => ({ sessionId: 'test', project: makeProject(), context: { time: 0, objectId: null, clipId: null, placement: null }, messages: [], text: 'Assess the room' });
const context = (): DirectorAgentContext => ({ settings: defaultDirectorAgentSettings(), memories: [{ id: 'memory', text: 'Keep the layout', kind: 'preference', source: 'user', locked: true, updatedAt: '2026-10-12' }], summary: 'User chose oak furniture.' });
const toolPart = (name: string, args: unknown = {}, extra = {}) => ({ functionCall: { name, args }, ...extra });
const model = (parts: unknown[], extra = {}) => Response.json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts }, ...extra }] });
const finish = (message = 'The layout is preserved.') => model([toolPart('finish', { message })]);
const body = (mock: ReturnType<typeof vi.fn>, call = 0) => JSON.parse(mock.mock.calls[call][1].body);

describe('bounded live Director agent (transport mocked, no paid calls)', () => {
  beforeEach(() => { vi.stubEnv('GEMINI_API_KEY', 'test-only'); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('uses declared Gemini JSON-schema tools with the full existing action contract', async () => {
    const fetchMock = vi.fn().mockResolvedValue(finish()); vi.stubGlobal('fetch', fetchMock);
    await expect(runDirectorAgent(store, input(), context(), vi.fn())).resolves.toEqual({ kind: 'message', message: 'The layout is preserved.' });
    const request = body(fetchMock);
    expect(request.tools[0].functionDeclarations).toEqual(directorAgentToolDeclarations);
    expect(request.toolConfig.functionCallingConfig.mode).toBe('ANY');
    expect(request.generationConfig.responseMimeType).toBeUndefined();
    expect(fetchMock.mock.calls[0][1].headers['x-goog-api-key']).toBe('test-only');
    const actions = directorAgentToolDeclarations.find(tool => tool.name === 'apply_scene_actions');
    for (const kind of ['generate_environment', 'generate_character', 'pose_character', 'generate_object', 'set_placement', 'animate', 'retime_clip', 'set_scene_theme', 'set_character_lighting']) expect(JSON.stringify(actions)).toContain(kind);
    expect(JSON.stringify(actions)).not.toContain('prefixItems');
    expect(request.systemInstruction.parts[0].text).toContain('ANY visible humanoid');
    expect(request.systemInstruction.parts[0].text).toContain('Tripo H3.1');
    expect(request.systemInstruction.parts[0].text).toContain('Explore is read-only');
    expect(request.systemInstruction.parts[0].text).toContain('Generation requires an explicit request');
    for (const name of ['apply_scene_theme', 'match_character_lighting', 'probe_scene_surface', 'assess_scene_style']) expect(directorAgentToolDeclarations.some(tool => tool.name === name)).toBe(true);
    expect(request.systemInstruction.parts[0].text).toContain('never regenerate a world, character or texture by default');
    expect(request.systemInstruction.parts[0].text).toContain('Baked splat lighting');
  });

  it('provides current probe IDs and forwards bounded appearance calls without world generation', async () => {
    const request = input(); request.text = 'Match this scene and character with a cartoon theme.';
    request.surfaceProbes = { projectId: request.project.id, signature: sceneSignature(request.project), time: request.context.time,
      probes: [{ id: 'camera-center', label: 'Camera center', origin: [0, 2, 4], direction: [0, 0, -1], hit: null }] };
    const fetchMock = vi.fn().mockResolvedValueOnce(model([toolPart('apply_scene_theme', { preset: 'cartoon', strength: .6 }),
      toolPart('match_character_lighting', { lighting: defaultCharacterLighting(), reason: 'The view shows a warm key light.' })])).mockResolvedValueOnce(finish('The shared cartoon look is planned.'));
    vi.stubGlobal('fetch', fetchMock); const execute = vi.fn().mockResolvedValue({ status: 'planned' });
    await runDirectorAgent(store, request, context(), execute);
    expect(execute.mock.calls.map(call => call[0])).toEqual(['apply_scene_theme', 'match_character_lighting']);
    const payload = JSON.parse(body(fetchMock).contents[0].parts[0].text);
    expect(payload.surfaceProbes).toMatchObject({ status: 'available', probes: [{ id: 'camera-center', label: 'Camera center' }] });
    expect(payload.surfaceProbes.probes[0].origin).toBeUndefined();
  });

  it('forwards complete raw model contents and actual tool evidence across rounds', async () => {
    const rawContent = { role: 'model', parts: [{ text: '', thought: true, thoughtSignature: 'thought-on-text' }, toolPart('inspect_scene', {}, { thoughtSignature: 'signature-one' }), toolPart('search_memory', { query: 'layout' })] };
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: 'STOP', content: rawContent }] })).mockResolvedValueOnce(model([toolPart('refine_world_prompt', { prompt: 'Warm oak furniture, same layout', reason: 'Preserves the remembered layout' }, { thoughtSignature: 'signature-two' })])).mockResolvedValueOnce(finish('Saved a prompt that preserves your layout.'));
    vi.stubGlobal('fetch', fetchMock);
    const execute = vi.fn().mockResolvedValueOnce({ scene: { signature: 'current', objects: ['desk'] } }).mockResolvedValueOnce({ memories: [{ text: 'Keep the layout', locked: true }] }).mockResolvedValueOnce({ saved: true });
    const result = await runDirectorAgent(store, input(), context(), execute);
    expect(result.message).toContain('preserves your layout');
    expect(execute.mock.calls.map(call => call[0])).toEqual(['inspect_scene', 'search_memory', 'refine_world_prompt']);
    expect(body(fetchMock, 1).contents[1]).toEqual(rawContent);
    expect(body(fetchMock, 2).contents[1]).toEqual(rawContent);
    expect(body(fetchMock, 1).contents[2].parts).toEqual([
      { functionResponse: { name: 'inspect_scene', response: { output: { scene: { signature: 'current', objects: ['desk'] } } } } },
      { functionResponse: { name: 'search_memory', response: { output: { memories: [{ text: 'Keep the layout', locked: true }] } } } },
    ]);
    expect(body(fetchMock, 2).contents[3].parts[0].thoughtSignature).toBe('signature-two');
  });

  it('labels input and freshly captured view pixels with exact evidence IDs', async () => {
    const view: DirectorView = { id: 'view-main', label: 'Main camera', image: 'data:image/jpeg;base64,YQ==' };
    const fetchMock = vi.fn().mockResolvedValueOnce(model([toolPart('capture_scene_views')])).mockResolvedValueOnce(finish()); vi.stubGlobal('fetch', fetchMock);
    const request = { ...input(), image: 'data:image/jpeg;base64,Yg==', agentViews: [view] };
    await runDirectorAgent(store, request, context(), vi.fn().mockResolvedValue({ views: [{ ...view, id: 'view-side', label: 'Side view' }] }));
    const initial = body(fetchMock).contents[0].parts;
    expect(initial).toContainEqual({ inlineData: { mimeType: 'image/jpeg', data: 'YQ==' } });
    expect(initial).toContainEqual({ inlineData: { mimeType: 'image/jpeg', data: 'Yg==' } });
    expect(initial.some((part: { text?: string }) => part.text?.includes('viewId: view-main'))).toBe(true);
    const next = body(fetchMock, 1).contents[2].parts;
    expect(next[0].functionResponse.response.output).toEqual({ views: [{ id: 'view-side', label: 'Side view' }] });
    expect(next).toContainEqual({ inlineData: { mimeType: 'image/jpeg', data: 'YQ==' } });
    expect(next.some((part: { text?: string }) => part.text?.includes('viewId: view-side'))).toBe(true);
  });

  it.each([false, true])('sends captured assessment pixels once and preserves changed view evidence: %s', async changed => {
    const view: DirectorView = { id: 'current', label: 'Main view', image: 'data:image/jpeg;base64,YQ==' };
    const side: DirectorView = { id: 'side', label: 'Side view', image: 'data:image/jpeg;base64,Yg==' };
    const fetchMock = vi.fn().mockResolvedValueOnce(model([toolPart('capture_scene_views')])).mockResolvedValueOnce(finish());
    vi.stubGlobal('fetch', fetchMock);
    const captured = changed ? [{ ...view, image: 'data:image/jpeg;base64,Yw==' }, side] : [view, side];
    await runDirectorAgent(store, { ...input(), image: view.image, agentViews: [view, side] }, context(), vi.fn().mockResolvedValue({ views: captured }));
    expect(body(fetchMock).contents[0].parts.filter((part: { inlineData?: unknown }) => part.inlineData)).toHaveLength(2);
    const next = body(fetchMock, 1).contents[2].parts;
    expect(next[0].functionResponse.response.output.views).toEqual([{ id: 'current', label: 'Main view' }, { id: 'side', label: 'Side view' }]);
    expect(next.filter((part: { inlineData?: unknown }) => part.inlineData)).toHaveLength(changed ? 1 : 0);
    if (changed) expect(next).toContainEqual({ inlineData: { mimeType: 'image/jpeg', data: 'Yw==' } });
  });

  it('sends actual stored reference bytes with their authoritative asset IDs', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'composition-agent-provider-test-'));
    try {
      const referenceStore = new FileStore(directory); await referenceStore.init();
      const reference = await referenceStore.asset(referencePng, 'image/png', 'reference');
      const fetchMock = vi.fn().mockResolvedValue(finish()); vi.stubGlobal('fetch', fetchMock);
      await runDirectorAgent(referenceStore, { ...input(), references: [{ assetId: reference.id, label: 'Oak room' }] }, context(), vi.fn());
      const parts = body(fetchMock).contents[0].parts;
      expect(parts).toContainEqual({ text: `Reference Oak room (assetId: ${reference.id})` });
      expect(parts).toContainEqual({ inlineData: { mimeType: 'image/png', data: referencePng.toString('base64') } });
    } finally {
      const resolved = path.resolve(directory);
      if (resolved.startsWith(path.join(os.tmpdir(), 'composition-agent-provider-test-'))) await rm(resolved, { recursive: true, force: true });
    }
  });

  it('preserves Gemini function call IDs in function responses', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(model([{ functionCall: { name: 'inspect_scene', args: {}, id: 'call-123' } }])).mockResolvedValueOnce(finish()); vi.stubGlobal('fetch', fetchMock);
    await runDirectorAgent(store, input(), context(), vi.fn().mockResolvedValue({ ok: true }));
    expect(body(fetchMock, 1).contents[2].parts[0].functionResponse.id).toBe('call-123');
  });

  it('feeds structured tool errors back so the model can explain or correct them', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(model([toolPart('generate_world', { name: 'Room', prompt: 'An oak room', quality: 'standard' })])).mockResolvedValueOnce(finish('Explore mode can save this prompt; switch mode to generate.')); vi.stubGlobal('fetch', fetchMock);
    const execute = vi.fn().mockRejectedValue(new AppError(409, 'EXPLORE_READ_ONLY', 'Explore mode is read-only.'));
    const result = await runDirectorAgent(store, input(), context(), execute);
    expect(result.message).toContain('Explore');
    expect(body(fetchMock, 1).contents[2].parts[0]).toEqual({ functionResponse: { name: 'generate_world', response: { error: { code: 'EXPLORE_READ_ONLY', message: 'Explore mode is read-only.' } } } });
  });

  it('withholds persistent memories and summary when memory is disabled', async () => {
    const fetchMock = vi.fn().mockResolvedValue(finish()); vi.stubGlobal('fetch', fetchMock);
    const disabled = context(); disabled.settings.memoryEnabled = false;
    disabled.recentTakes = [{ id: 'old-take', brief: 'Previous room', prompt: 'Oak room', strategy: 'faithful', quality: 'draft', rating: 4, feedback: 'Preserved the desk' }];
    await runDirectorAgent(store, input(), disabled, vi.fn());
    const data = JSON.parse(body(fetchMock).contents[0].parts[0].text);
    expect(data.agent).toMatchObject({ memories: [], summary: '', recentTakes: [] });
    expect(JSON.stringify(body(fetchMock))).not.toContain('User chose oak furniture.');
    expect(JSON.stringify(body(fetchMock))).not.toContain('Preserved the desk');
  });

  it('includes recent assessed takes and user feedback for prompt optimization', async () => {
    const fetchMock = vi.fn().mockResolvedValue(finish()); vi.stubGlobal('fetch', fetchMock);
    const informed = context(); informed.recentTakes = [{ id: 'old-take', brief: 'Oak room', prompt: 'Oak room, afternoon light', strategy: 'faithful', quality: 'draft', rating: 4, feedback: 'Preserved the desk' }];
    await runDirectorAgent(store, input(), informed, vi.fn());
    expect(JSON.parse(body(fetchMock).contents[0].parts[0].text).agent.recentTakes).toEqual(informed.recentTakes);
  });

  it.each([
    [400, 'request format'], [403, 'key and model access'], [429, 'rate limit or quota'], [503, 'temporarily unavailable'],
  ])('explains HTTP %i without retrying the submission', async (status, explanation) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: Number(status) })); vi.stubGlobal('fetch', fetchMock);
    const execute = vi.fn();
    await expect(runDirectorAgent(store, input(), context(), execute)).rejects.toMatchObject({ code: 'DIRECTOR_PROVIDER_FAILED', message: expect.stringContaining(explanation) });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed JSON', () => new Response('not-json')],
    ['incomplete output', () => model([toolPart('inspect_scene')], { finishReason: 'MAX_TOKENS' })],
    ['missing candidate', () => Response.json({})],
    ['raw action JSON', () => model([{ text: JSON.stringify({ kind: 'proposal', message: 'Move', actions: [] }) }])],
    ['unknown tool', () => model([toolPart('delete_project')])],
    ['invalid argument', () => model([toolPart('generate_world', { name: 'Room', prompt: 'test', quality: 'ultra' })])],
    ['extra argument', () => model([toolPart('inspect_scene', { secretlyGenerate: true })])],
    ['shader strength outside bounds', () => model([toolPart('apply_scene_theme', { preset: 'cartoon', strength: 2 })])],
    ['shader override outside bounds', () => model([toolPart('apply_scene_theme', { preset: 'cartoon', overrides: { contrast: 3 } })])],
    ['arbitrary server ray', () => model([toolPart('probe_scene_surface', { origin: [0, 0, 0], direction: [0, 0, -1] })])],
    ['overlong message', () => finish('a'.repeat(3001))],
    ['finish alongside mutation', () => model([toolPart('update_memory', { text: 'oak' }), toolPart('finish', { message: 'Saved.' })])],
  ])('rejects %s before executing any tool', async (_, response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response())); const execute = vi.fn();
    await expect(runDirectorAgent(store, input(), context(), execute)).rejects.toMatchObject({ code: 'INVALID_DIRECTOR_RESPONSE' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('validates the complete batch before an earlier valid mutation can run', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(model([toolPart('update_memory', { text: 'Remember oak' }), toolPart('apply_scene_actions', { actions: [{ kind: 'camera_pose', position: [1, 2], rotation: [0, 0, 0] }] })])));
    const execute = vi.fn();
    await expect(runDirectorAgent(store, input(), context(), execute)).rejects.toMatchObject({ code: 'INVALID_DIRECTOR_RESPONSE' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('stops after six model rounds without a finish call', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => model([toolPart('inspect_scene')])); vi.stubGlobal('fetch', fetchMock);
    const execute = vi.fn().mockResolvedValue({ ok: true });
    await expect(runDirectorAgent(store, input(), context(), execute)).rejects.toMatchObject({ code: 'DIRECTOR_AGENT_LIMIT' });
    expect(fetchMock).toHaveBeenCalledTimes(6); expect(execute).toHaveBeenCalledTimes(6);
  });

  it('rejects a batch exceeding twelve total calls before executing that batch', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(model(Array.from({ length: 8 }, () => toolPart('inspect_scene')))).mockResolvedValueOnce(model(Array.from({ length: 5 }, () => toolPart('search_memory')))); vi.stubGlobal('fetch', fetchMock);
    const execute = vi.fn().mockResolvedValue({ ok: true });
    await expect(runDirectorAgent(store, input(), context(), execute)).rejects.toMatchObject({ code: 'DIRECTOR_AGENT_LIMIT' });
    expect(execute).toHaveBeenCalledTimes(8);
  });

  it('does not call Gemini for an unconfigured or already cancelled request', async () => {
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('GEMINI_API_KEY', '');
    await expect(runDirectorAgent(store, input(), context(), vi.fn())).rejects.toMatchObject({ code: 'GEMINI_NOT_CONFIGURED' });
    vi.stubEnv('GEMINI_API_KEY', 'test'); const controller = new AbortController(); controller.abort();
    await expect(runDirectorAgent(store, input(), context(), vi.fn(), controller.signal)).rejects.toMatchObject({ code: 'DIRECTOR_AGENT_CANCELLED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('bounds the entire turn including a hanging tool and stops before another request', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(model([toolPart('inspect_scene')])); vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController(); const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const execute = vi.fn(() => new Promise(() => undefined));
    const running = runDirectorAgent(store, input(), context(), execute);
    const rejected = expect(running).rejects.toMatchObject({ code: 'DIRECTOR_AGENT_TIMEOUT' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    controller.abort(new DOMException('The turn timed out', 'TimeoutError'));
    await rejected;
    expect(timeout).toHaveBeenCalledWith(150_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
