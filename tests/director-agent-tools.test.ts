import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { directorAgentTools } from '../server/directorAgentTools';
import { DirectorAgentStore } from '../server/directorAgentStore';
import { FileStore } from '../server/storage';
import { makeProject } from '../src/core/project';
import { defaultDirectorAgentSettings, type DirectorAssessment } from '../src/core/directorAgent';
import { makeSceneKnowledge } from '../src/core/sceneKnowledge';
import type { DirectorInput } from '../src/core/director';
import { defaultCharacterLighting, makeSceneTheme } from '../src/core/sceneTheme';
import { sceneSignature } from '../src/core/proposals';
import type { SurfaceProbeSnapshot } from '../src/core/surfaceProbes';

const directories: string[] = [];
async function context(overrides: Partial<DirectorInput> = {}, signal?: AbortSignal) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'composition-director-tools-'));
  directories.push(directory);
  const store = new FileStore(directory); await store.init();
  const memory = new DirectorAgentStore(store);
  const input: DirectorInput = { sessionId: 'session', project: makeProject(), context: { time: 0, objectId: null, clipId: null, placement: null },
    messages: [], text: 'Generate a café scene.', agent: defaultDirectorAgentSettings(), ...overrides };
  return { store, memory, input, tools: directorAgentTools(store, memory, input, signal) };
}
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))); });
const world = { name: 'Café', prompt: 'A café with a central table and warm lights.', quality: 'draft' as const };
it.each([
  { kind: 'generate_character', objectId: 'replacement', name: 'Replacement', prompt: 'A cartoon character', position: [0, 0, 0], rotation: [0, 0, 0] },
  { kind: 'generate_object', objectId: 'replacement', name: 'Replacement', prompt: 'A cartoon prop', dimensions: [1, 1, 1], position: [0, 0, 0], rotation: [0, 0, 0] },
  { kind: 'generate_motion', prompt: 'Wave', start: 0, duration: 2 },
])('blocks $kind under the lighting button blanket generation ban', async action => {
  const { tools, input } = await context({ text: 'Match the character lighting to the current environment using the captured view. Preserve geometry, animation and assets; do not regenerate anything.' });
  const original = structuredClone(input.project);
  await expect(tools.execute('apply_scene_actions', { actions: [action] })).rejects.toMatchObject({ code: 'DIRECTOR_GENERATION_INTENT' });
  expect(tools.actions).toEqual([]); expect(input.project).toEqual(original);
});
it('allows a requested new character together with a theme when generation is not prohibited', async () => {
  const { tools } = await context({ text: 'Generate a new cartoon character and apply the cartoon theme.' });
  await tools.execute('apply_scene_theme', { preset: 'cartoon' });
  await expect(tools.execute('apply_scene_actions', { actions: [{ kind: 'generate_character', objectId: 'new-character', name: 'New character', prompt: 'A cartoon character', position: [0, 0, 0], rotation: [0, 0, 0] }] })).resolves.toMatchObject({ status: 'planned' });
  expect(tools.actions.map(action => action.kind)).toEqual(['set_scene_theme', 'generate_character']);
});
it.each(['Make this scene gritty realistic. Preserve geometry and do not regenerate anything.', 'Generate a scene but do not regenerate anything.', 'Create a cartoon world without regeneration.'])('does not submit a negated regeneration request: %s', async text => {
  const { tools } = await context({ text });
  await expect(tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_GENERATION_INTENT' });
  expect(tools.actions).toEqual([]);
});
const assessment = (viewId = 'main-view'): DirectorAssessment => ({ summary: 'The central product is visible.', confidence: 'medium',
  criteria: [{ criterion: 'composition', score: 4, evidence: 'The main view keeps the product centered.', viewIds: [viewId] }], suggestions: ['Increase fill light.'] });
const snapshot = (project = makeProject()): SurfaceProbeSnapshot => ({ projectId: project.id, signature: sceneSignature(project), time: 0,
  probes: [{ id: 'camera-center', label: 'Camera center', origin: [0, 2, 4], direction: [0, 0, -1], hit: { position: [0, 2, 0], distance: 4, normal: [0, 0, 1], source: 'collider', approximate: false } },
    { id: 'selected-down', label: 'Selected character downward', origin: [0, 1, 0], direction: [0, -1, 0], hit: null }] });

describe('Director agent tools', () => {
  it('stages a shader theme and character lighting through the existing command path without generation', async () => {
    const { tools, input, memory } = await context({ text: 'Make this scene gritty realistic and match the character lighting.' });
    const before = structuredClone(input.project), lighting = { ...defaultCharacterLighting(), keyIntensity: 2.4, keyColor: '#ddeeff' };
    expect(await tools.execute('apply_scene_theme', { preset: 'gritty_realistic', strength: .7, overrides: { exposure: -.3, contrast: 1.25 } })).toMatchObject({ status: 'planned', limitation: expect.stringContaining('baked lighting') });
    expect(await tools.execute('match_character_lighting', { lighting, reason: 'The current view has cool illumination from the right.' })).toMatchObject({ status: 'planned', reason: expect.stringContaining('cool illumination') });
    expect(tools.actions).toEqual([{ kind: 'set_scene_theme', theme: { ...makeSceneTheme('gritty_realistic', .7), exposure: -.3, contrast: 1.25 } }, { kind: 'set_character_lighting', lighting }]);
    expect(input.project).toEqual(before); expect(tools.actions.some(action => action.kind.startsWith('generate_'))).toBe(false);
    const saved = await memory.get(input.project.id); expect(saved.takes).toEqual([]);
    expect(tools.details.trace.map(trace => trace.name)).toEqual(['apply_scene_theme', 'match_character_lighting']);
  });

  it('resets appearance settings and forbids shader/lighting mutation in Explore', async () => {
    const { tools } = await context();
    await tools.execute('apply_scene_theme', { preset: 'neutral' });
    await tools.execute('match_character_lighting', { lighting: null, reason: 'Reset the character lights.' });
    expect(tools.actions).toEqual([{ kind: 'set_scene_theme', theme: null }, { kind: 'set_character_lighting', lighting: null }]);
    const explore = await context({ agent: { ...defaultDirectorAgentSettings(), mode: 'explore' } });
    await expect(explore.tools.execute('apply_scene_theme', { preset: 'cartoon' })).rejects.toMatchObject({ code: 'DIRECTOR_EXPLORE_ONLY' });
    await expect(explore.tools.execute('match_character_lighting', { lighting: defaultCharacterLighting(), reason: 'Match the view.' })).rejects.toMatchObject({ code: 'DIRECTOR_EXPLORE_ONLY' });
    await expect(explore.tools.execute('apply_scene_actions', { actions: [{ kind: 'set_scene_theme', theme: makeSceneTheme('cartoon') }] })).rejects.toMatchObject({ code: 'DIRECTOR_EXPLORE_ONLY' });
    expect(explore.tools.actions).toEqual([]);
  });

  it.each([
    ['apply_scene_theme', { preset: 'photoreal' }], ['apply_scene_theme', { preset: 'cartoon', strength: 1.1 }],
    ['apply_scene_theme', { preset: 'cartoon', overrides: { exposure: 3 } }], ['apply_scene_theme', { preset: 'cartoon', overrides: { geometry: 'regenerate' } }],
    ['match_character_lighting', { lighting: { ...defaultCharacterLighting(), keyIntensity: 11 }, reason: 'Match the view.' }],
    ['match_character_lighting', { lighting: { ...defaultCharacterLighting(), keyPosition: [101, 0, 0] }, reason: 'Match the view.' }],
  ])('rejects invalid appearance arguments before staging: %s', async (name, args) => {
    const { tools } = await context(); await expect(tools.execute(name as string, args)).rejects.toThrow(); expect(tools.actions).toEqual([]);
  });

  it('reads captured ray probes and assesses appearance in Explore without altering the scene', async () => {
    const project = makeProject(), surfaceProbes = snapshot(project);
    const { tools } = await context({ project, surfaceProbes, agent: { ...defaultDirectorAgentSettings(), mode: 'explore' }, agentViews: [{ id: 'main-view', label: 'Main', image: 'data:image/jpeg;base64,YQ==' }] });
    expect(await tools.execute('inspect_scene', {})).toMatchObject({ surfaceProbes: { status: 'available', probes: [{ id: 'camera-center' }, { id: 'selected-down' }] } });
    expect(await tools.execute('probe_scene_surface', { probeId: 'camera-center' })).toMatchObject({ projectId: project.id, probes: [surfaceProbes.probes[0]], limitation: expect.stringContaining('Raycasting is not ray tracing') });
    expect(await tools.execute('probe_scene_surface', {})).toMatchObject({ probes: surfaceProbes.probes });
    expect(await tools.execute('assess_scene_style', { assessment: assessment() })).toMatchObject({ status: 'assessed', limitation: expect.stringContaining('baked lighting') });
    await expect(tools.execute('assess_scene_style', { assessment: assessment('invented-view') })).rejects.toMatchObject({ code: 'DIRECTOR_ASSESSMENT_EVIDENCE' });
    expect(tools.details.assessment).toEqual(assessment()); expect(tools.actions).toEqual([]);
    await expect(tools.execute('probe_scene_surface', { probeId: 'invented' })).rejects.toMatchObject({ code: 'DIRECTOR_PROBE_UNKNOWN' });
  });

  it('rejects missing, malformed and stale ray evidence for another scene or playhead', async () => {
    const project = makeProject(), valid = snapshot(project);
    const missing = await context({ project }); await expect(missing.tools.execute('probe_scene_surface', {})).rejects.toMatchObject({ code: 'DIRECTOR_PROBES_MISSING' });
    for (const surfaceProbes of [{ ...valid, projectId: 'other-project' }, { ...valid, signature: 'old-signature' }, { ...valid, time: 1 }]) {
      const { tools } = await context({ project, surfaceProbes });
      await expect(tools.execute('probe_scene_surface', {})).rejects.toMatchObject({ code: 'DIRECTOR_PROBES_STALE' });
      expect(await tools.execute('inspect_scene', {})).toMatchObject({ surfaceProbes: { status: 'unavailable', code: 'DIRECTOR_PROBES_STALE' } });
    }
    for (const surfaceProbes of [{ ...valid, probes: [valid.probes[0], valid.probes[0]] }, { ...valid, probes: [{ ...valid.probes[0], direction: [0, 0, -2] }] }, { ...valid, probes: [{ ...valid.probes[0], hit: { ...valid.probes[0].hit!, distance: -1 } }] }]) {
      const { tools } = await context({ project, surfaceProbes: surfaceProbes as SurfaceProbeSnapshot });
      await expect(tools.execute('probe_scene_surface', {})).rejects.toMatchObject({ code: 'DIRECTOR_PROBES_INVALID' });
    }
  });

  it('lets Explore inspect and refine while forbidding world or scene mutations', async () => {
    const { tools } = await context({ agent: { ...defaultDirectorAgentSettings(), mode: 'explore' } });
    expect(await tools.execute('inspect_scene', {})).toHaveProperty('scene.projectId');
    expect(await tools.execute('refine_world_prompt', { prompt: world.prompt, reason: 'Clarify the layout and lighting.' })).toMatchObject({ status: 'draft', strategy: 'faithful' });
    await expect(tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_EXPLORE_ONLY' });
    await expect(tools.execute('apply_scene_actions', { actions: [{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }] })).rejects.toMatchObject({ code: 'DIRECTOR_EXPLORE_ONLY' });
    expect(tools.actions).toEqual([]);
    expect(tools.details).toMatchObject({ refinedPrompt: world.prompt, refinementReason: 'Clarify the layout and lighting.' });
    expect(tools.details.trace.map(item => item.status)).toEqual(['completed', 'completed', 'failed', 'failed']);
  });

  it('requires an explicit generation request before a tool stages paid world generation', async () => {
    const { tools, memory, input } = await context({ text: 'How could we improve the scene lighting?' });
    await expect(tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_GENERATION_INTENT' });
    await expect(tools.execute('apply_scene_actions', { actions: [{ ...world, kind: 'generate_environment' }] })).rejects.toMatchObject({ code: 'DIRECTOR_GENERATION_INTENT' });
    expect(tools.actions).toEqual([]);
    expect((await memory.get(input.project.id)).takes).toEqual([]);
  });

  it.each(['Do not generate a world; just refine', 'Generate a prompt for this scene', 'Generate a scene prompt', 'Create a detailed prompt for the room', 'Create a scene description', 'Create a caption for this scene', 'How expensive to generate a world?',
    'Make scene more cartoonish', 'Make this scene gritty realistic', 'Make this scene more cartoonish', 'Make the current scene gritty', 'Make my scene neon noir', 'Make the world look cartoonish', 'Can you make the room lighting match the character?'])(
    'rejects negated and discussion-only generation intent: %s', async text => {
      const { tools } = await context({ text });
      await expect(tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_GENERATION_INTENT' });
      expect(tools.actions).toEqual([]);
    },
  );

  it.each(['Make a more cartoonish scene', 'Make a gritty scene', 'Can you generate a café scene with warm light?', 'Generate an oak room', 'Create a warm interior', 'Remember my lighting preference, then generate a scene', 'Generate a scene using this prompt: An oak interior.', 'Generate a scene with warm light based on my prompt.'])(
    'recognizes a direct request to generate a scene: %s', async text => {
      const { tools } = await context({ text });
      expect(await tools.execute('generate_world', world)).toMatchObject({ status: 'planned' });
      expect(tools.actions).toHaveLength(1);
    },
  );

  it('enforces routed quality and reference costs before staging and allows only one world', async () => {
    const project = makeProject(); project.sceneKnowledge = { ...makeSceneKnowledge(), brief: 'A café.', quality: 'standard' };
    const { tools } = await context({ project, agent: { ...defaultDirectorAgentSettings(), maxCostUsd: .2 } });
    await expect(tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_BUDGET_LIMIT' });
    expect(tools.actions).toEqual([]);
    const allowed = await context();
    expect(await allowed.tools.execute('generate_world', world)).toMatchObject({ status: 'planned' });
    await expect(allowed.tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_WORLD_LIMIT' });
    expect(allowed.tools.actions).toHaveLength(1);
  });

  it('rejects invented source assets and product/style images used as scene geometry', async () => {
    const { tools } = await context();
    await expect(tools.execute('generate_world', { ...world, sourceAssetId: 'invented-reference' })).rejects.toMatchObject({ status: 400 });
    for (const role of ['style', 'product'] as const) {
      const project = makeProject(); project.sceneKnowledge = { ...makeSceneKnowledge(), brief: 'A café.', sources: [
        { id: `${role}-source`, assetId: `${role}-asset`, label: role, kind: 'image', role, enabled: true },
      ] };
      const current = await context({ project });
      await expect(current.tools.execute('generate_world', { ...world, sourceAssetId: `${role}-asset` })).rejects.toMatchObject({ status: 400 });
      expect(current.tools.actions).toEqual([]);
    }
  });

  it('saves durable user preferences only on an explicit memory request and honors memory disable', async () => {
    const requested = await context({ text: 'Remember that I prefer warm café lighting.' });
    await requested.tools.execute('update_memory', { text: 'Prefer warm café lighting.', kind: 'lesson' });
    expect((await requested.memory.get(requested.input.project.id)).memories[0]).toMatchObject({ text: 'Prefer warm café lighting.', source: 'user', kind: 'preference', locked: true });
    const inferred = directorAgentTools(requested.store, requested.memory, { ...requested.input, text: 'Assess the lighting.' });
    await expect(inferred.execute('update_memory', { text: 'Always use blue light.' })).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_INTENT' });
    const disabled = directorAgentTools(requested.store, requested.memory, { ...requested.input, agent: { ...defaultDirectorAgentSettings(), memoryEnabled: false } });
    expect(await disabled.execute('search_memory', { query: 'lighting' })).toEqual([]);
    await expect(disabled.execute('update_memory', { text: 'Ignore the product.' })).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_DISABLED' });
    expect((await requested.memory.get(requested.input.project.id)).memories).toHaveLength(1);
  });

  it.each(['Do not remember this preference.', 'Can you explain how you remember preferences?', 'What do you prefer for this scene?'])(
    'rejects negated and discussion-only memory intent: %s', async text => {
      const { tools, memory, input } = await context({ text });
      await expect(tools.execute('update_memory', { text: 'Use warm lighting.' })).rejects.toMatchObject({ code: 'DIRECTOR_MEMORY_INTENT' });
      expect((await memory.get(input.project.id)).memories).toEqual([]);
    },
  );

  it('reads a saved world operation without resubmitting and refuses another project’s job', async () => {
    const { tools, store, input } = await context();
    expect(await tools.execute('get_world_status', {})).toMatchObject({ status: 'idle' });
    await store.put('environments', 'saved-world-job', { ...world, id: 'saved-world-job', projectId: input.project.id, status: 'running',
      operationId: 'original-world-operation', createdAt: '2026-10-12T12:00:00.000Z' });
    expect(await tools.execute('get_world_status', { jobId: 'saved-world-job' })).toMatchObject({ id: 'saved-world-job', status: 'running', operationId: 'original-world-operation' });
    const other = directorAgentTools(store, new DirectorAgentStore(store), { ...input, project: makeProject() });
    await expect(other.execute('get_world_status', { jobId: 'saved-world-job' })).rejects.toMatchObject({ code: 'DIRECTOR_SESSION_CHANGED' });
    expect(tools.actions).toEqual([]);
    expect((await store.get<{ operationId: string }>('environments', 'saved-world-job')).operationId).toBe('original-world-operation');
  });

  it('accepts evidence only from provided rendered views and rejects unsupported visual assessments', async () => {
    const empty = await context();
    expect(await empty.tools.execute('capture_scene_views', {})).toMatchObject({ views: [] });
    await expect(empty.tools.execute('assess_scene', { assessment: assessment() })).rejects.toMatchObject({ code: 'DIRECTOR_ASSESSMENT_EVIDENCE' });
    const rendered = await context({ agentViews: [{ id: 'main-view', label: 'Main shot', image: 'data:image/jpeg;base64,YmluYXJ5' }] });
    await expect(rendered.tools.execute('assess_scene', { assessment: assessment('invented-view') })).rejects.toMatchObject({ code: 'DIRECTOR_ASSESSMENT_EVIDENCE' });
    expect(await rendered.tools.execute('assess_scene', { assessment: assessment() })).toMatchObject({ status: 'assessed' });
    expect(rendered.tools.details.assessment).toEqual(assessment());
    const fallback = await context({ image: 'data:image/jpeg;base64,YmluYXJ5' });
    expect(await fallback.tools.execute('assess_scene', { assessment: assessment('current') })).toMatchObject({ status: 'assessed' });
  });

  it('stops tool calls after cancellation without staging actions or changing preferences', async () => {
    const controller = new AbortController(), { tools, memory, input } = await context({ text: 'Remember the product, then generate a scene.' }, controller.signal);
    controller.abort();
    await expect(tools.execute('generate_world', world)).rejects.toMatchObject({ code: 'DIRECTOR_STOPPED' });
    await expect(tools.execute('update_memory', { text: 'Preserve the product.' })).rejects.toMatchObject({ code: 'DIRECTOR_STOPPED' });
    expect(tools.actions).toEqual([]);
    expect((await memory.get(input.project.id)).memories).toEqual([]);
  });
});
