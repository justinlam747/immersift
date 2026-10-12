import { describe, expect, it } from 'vitest';
import { canConnectSceneNodes, sceneGraph, sceneInputs, compileScenePrompt, makeSceneKnowledge, sceneAnalysisSignature, sceneConditioningIds, sceneEnvironmentRequest, sceneGenerationPending, sceneKnowledgeSchema, sceneKnowledgeSignature, seedSceneKnowledge, type SceneKnowledge } from '../src/core/sceneKnowledge';
import { makeProject, validateProject } from '../src/core/project';
import { environmentSchema } from '../src/core/environment';
import { worldRequestPreview } from '../src/core/worldRequest';
import { directorReferenceInputs, routeDirectorReferences } from '../server/directorReferences';
import type { DirectorInput } from '../src/core/director';

function knowledge(): SceneKnowledge {
  return { ...makeSceneKnowledge(), brief: 'A red cup on a café table.', sources: [
    { id: 'front', assetId: 'front-image', label: 'Front', kind: 'image', role: 'composition', enabled: true },
    { id: 'back', assetId: 'back-image', label: 'Back', kind: 'image', role: 'composition', enabled: true },
    { id: 'product', assetId: 'product-image', label: 'Cup closeup', kind: 'image', role: 'product', enabled: true },
    { id: 'style', assetId: 'style-image', label: 'Mood board', kind: 'image', role: 'style', enabled: true },
    { id: 'video', assetId: 'scene-video', label: 'Walkthrough', kind: 'video', role: 'composition', enabled: true, frames: [{ assetId: 'frame-a', time: 0, enabled: true }, { assetId: 'frame-b', time: 2, enabled: false }] },
  ], anchorSourceId: 'back', facts: [
    { id: 'fact', text: 'Cup handle points right.', sourceIds: ['product'], certainty: 'observed', locked: true },
    { id: 'unknown', text: 'The back label is not visible.', sourceIds: ['product'], certainty: 'unknown', locked: false },
  ] };
}
describe('scene knowledge contracts', () => {
  it('opens empty scenes blank and migrates existing input graphs without losing wiring', () => {
    expect(sceneGraph(makeSceneKnowledge())).toEqual({ nodes: [], edges: [] });
    const saved = knowledge(), graph = sceneGraph(saved);
    expect(graph.nodes).toContain('source-product');
    expect(graph.edges).toContainEqual({ source: 'source-product', target: 'understanding' });
    expect(graph.edges).not.toContainEqual({ source: 'source-product', target: 'request' });
    expect(sceneKnowledgeSchema.parse({ ...saved, graph })).toMatchObject({ graph });
    expect(sceneEnvironmentRequest({ ...saved, graph }, 'Scene')).toEqual(sceneEnvironmentRequest(saved, 'Scene'));
  });
  it('uses only connected inputs for analysis and generation and keeps saved requests intact', () => {
    const saved = knowledge(); saved.look.theme = 'Warm café';
    saved.graph = { nodes: ['brief', 'look', 'understanding', 'request', ...saved.sources.map(source => `source-${source.id}`)], edges: [
      { source: 'brief', target: 'request' }, { source: 'look', target: 'request' }, { source: 'source-back', target: 'request' },
      { source: 'source-product', target: 'understanding' }, { source: 'understanding', target: 'request' },
    ] };
    expect(sceneInputs(saved, 'understanding').sources.map(source => source.id)).toEqual(['product']);
    expect(sceneKnowledgeSchema.safeParse(sceneInputs(saved, 'understanding')).success).toBe(true);
    expect(sceneConditioningIds(saved)).toEqual(['back-image']);
    const request = sceneEnvironmentRequest(saved, 'Scene');
    expect(request.prompt).toContain('Warm café'); expect(request.prompt).toContain('Cup handle');
    saved.graph.edges = saved.graph.edges.filter(edge => edge.source !== 'look' && edge.source !== 'understanding');
    expect(compileScenePrompt(saved)).not.toContain('Warm café'); expect(compileScenePrompt(saved)).not.toContain('Cup handle');
    expect(request.prompt).toContain('Cup handle');
    saved.graph.edges = [];
    expect(() => sceneEnvironmentRequest(saved, 'Scene')).toThrow(/Connect/);
  });
  it('rejects dangling, duplicate and incompatible connectors', () => {
    const saved = { ...knowledge(), graph: { nodes: ['brief', 'request'], edges: [{ source: 'request', target: 'brief' }] } };
    expect(sceneKnowledgeSchema.safeParse(saved).success).toBe(false);
    expect(canConnectSceneNodes('request', 'request')).toBe(false);
    expect(canConnectSceneNodes('source-front', 'understanding')).toBe(true);
    expect(sceneKnowledgeSchema.safeParse({ ...saved, graph: { nodes: ['brief', 'request'], edges: [{ source: 'look', target: 'request' }] } }).success).toBe(false);
  });
  it('uses the live Director instruction from an empty graph without disconnected references', () => {
    const project = makeProject(), saved = knowledge();
    saved.graph = { nodes: ['source-front', 'brief'], edges: [] };
    project.sceneKnowledge = saved;
    const input: DirectorInput = { sessionId: 'session', project, text: 'Create a café with a red cup', messages: [], context: { time: 0, objectId: null, clipId: null, placement: null } };
    expect(directorReferenceInputs(input)).toEqual([]);
    const actions = routeDirectorReferences(input, [{ kind: 'generate_environment', name: 'Café', prompt: 'Model suggestion', quality: 'standard' }]);
    expect(actions[0]).toMatchObject({ prompt: expect.stringContaining('Create a café with a red cup') });
    expect(actions[0]).not.toHaveProperty('sourceAssetIds');
    if (actions[0].kind !== 'generate_environment') throw new Error('Expected world generation');
    expect(actions[0].prompt).not.toContain('Cup handle');
  });
  it('does not invent a completed World Labs request when opening an imported environment', () => {
    const environment = environmentSchema.parse({ assetId: 'imported-ply', format: 'ply', name: 'Imported café', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
      provenance: { name: 'Imported café', prompt: '', quality: 'standard', source: 'imported', model: 'worldlabs-import', filename: 'cafe.ply' } });
    const scene = seedSceneKnowledge(environment, 'project');
    expect(scene.run).toBeUndefined(); expect(scene.sources).toEqual([]);
    expect(sceneKnowledgeSchema.parse(scene)).toEqual(scene);
  });
  it('keeps product/style inputs semantic and sends only selected composition views in anchor order', () => {
    const scene = knowledge();
    expect(sceneConditioningIds(scene)).toEqual(['back-image', 'front-image', 'frame-a']);
    const request = sceneEnvironmentRequest(scene, 'Café');
    expect(request.sourceAssetIds).toEqual(['back-image', 'front-image', 'frame-a']);
    expect(request.prompt).toContain('Preserve: Cup handle points right.');
    expect(request.prompt).toContain('Uncertain; do not invent: The back label is not visible.');
    expect(request.prompt).toContain('relative object placement');
    const preview = worldRequestPreview(request);
    expect(preview.model).toBe('marble-1.1'); expect(preview.world_prompt.type).toBe('multi-image');
    if (preview.world_prompt.type !== 'multi-image') throw new Error('Expected multiple images');
    expect(preview.world_prompt.multi_image_prompt?.map(image => image.content.assetId)).toEqual(request.sourceAssetIds);
    expect(preview.world_prompt.text_prompt).toBe(request.prompt);
  });
  it('does not silently trim references or prompts and refuses a scene with no actual scene input', () => {
    expect(() => sceneEnvironmentRequest(makeSceneKnowledge(), 'Empty')).toThrow();
    const scene = knowledge(); scene.promptOverride = 'x'.repeat(4001);
    expect(() => sceneEnvironmentRequest(scene, 'Too long')).toThrow();
    scene.promptOverride = ''; scene.sources.push(...Array.from({ length: 7 }, (_, i) => ({ id: `extra-${i}`, assetId: `extra-image-${i}`, label: 'View', kind: 'image' as const, role: 'composition' as const, enabled: true })));
    expect(() => sceneEnvironmentRequest(scene, 'Too many')).toThrow();
  });
  it('preserves disabled references without using their evidence or pixels', () => {
    const scene = knowledge(); scene.sources.find(source => source.id === 'product')!.enabled = false;
    expect(compileScenePrompt(scene)).not.toContain('Cup handle');
    expect(scene.facts).toHaveLength(2);
    scene.facts.push({ id: 'draft', text: '', sourceIds: [], certainty: 'observed', locked: true });
    expect(sceneKnowledgeSchema.safeParse(scene).success).toBe(true);
    expect(compileScenePrompt(scene)).not.toContain('Preserve: \n');
    scene.promptOverride = 'Use this exact prompt.';
    expect(compileScenePrompt(scene)).toBe('Use this exact prompt.');
  });
  it('separates graph layout and analysis evidence freshness from generation inputs', () => {
    const scene = knowledge(), generation = sceneKnowledgeSignature(scene), analysis = sceneAnalysisSignature(scene);
    scene.layout.front = { x: 350, y: -10 };
    expect(sceneKnowledgeSignature(scene)).toBe(generation);
    scene.facts[0].text = 'The cup handle points left.';
    expect(sceneKnowledgeSignature(scene)).not.toBe(generation);
    expect(sceneAnalysisSignature(scene)).not.toBe(analysis);
    const corrected = sceneAnalysisSignature(scene);
    scene.facts[1].text = 'An updated unlocked observation';
    expect(sceneAnalysisSignature(scene)).toBe(corrected);
    scene.look.lighting = 'Warm window light';
    expect(sceneAnalysisSignature(scene)).not.toBe(corrected);
    const styled = sceneAnalysisSignature(scene);
    scene.preserve.product = false;
    expect(sceneAnalysisSignature(scene)).not.toBe(styled);
    const preservation = sceneAnalysisSignature(scene);
    scene.anchorSourceId = 'front';
    expect(sceneAnalysisSignature(scene)).not.toBe(preservation);
    scene.sources[0].enabled = false;
    expect(sceneAnalysisSignature(scene)).not.toBe(analysis);
  });
  it('rejects corrupt source evidence, duplicate IDs, and mismatched immutable world jobs on import', () => {
    const scene = knowledge(); scene.facts[0].sourceIds = ['missing'];
    expect(sceneKnowledgeSchema.safeParse(scene).success).toBe(false);
    scene.facts[0].sourceIds = ['product']; scene.sources.push({ ...scene.sources[0] });
    expect(sceneKnowledgeSchema.safeParse(scene).success).toBe(false);
    scene.sources.pop(); const request = sceneEnvironmentRequest(scene, 'Café'), project = makeProject();
    scene.run = { id: 'job', request, signature: sceneKnowledgeSignature(scene), job: { ...request, id: 'job', projectId: project.id, createdAt: '', status: 'running' } };
    project.sceneKnowledge = scene; expect(validateProject(project).sceneKnowledge).toBeDefined();
    scene.run.job!.prompt = 'A different submitted prompt';
    expect(() => validateProject(project)).toThrow();
    scene.run.job!.prompt = request.prompt; scene.run.job!.projectId = 'another-project';
    expect(() => validateProject(project)).toThrow('Invalid scene knowledge world project');
  });
  it('seeds existing environment evidence and actual prior request as a completed applied run', () => {
    const environment = environmentSchema.parse({ assetId: 'splat', name: 'Existing café', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
      provenance: { name: 'Existing café', prompt: '', sourceAssetId: 'reference', referenceMode: 'follow', quality: 'draft', worldId: 'world', model: 'marble-1.0-draft' } });
    const scene = seedSceneKnowledge(environment, 'project');
    expect(scene.sources[0].assetId).toBe('reference');
    expect(scene.run).toMatchObject({ applied: true, request: { prompt: '', sourceAssetId: 'reference' }, job: { status: 'completed', projectId: 'project', environment } });
    expect(sceneKnowledgeSchema.safeParse(scene).success).toBe(true);
  });
  it('retains a long existing world prompt without exceeding the scene description limit', () => {
    const prompt = 'Preserve this composition. '.repeat(120).trim();
    const environment = environmentSchema.parse({ assetId: 'splat', name: 'Café', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
      provenance: { name: 'Café', prompt, quality: 'standard', worldId: 'world', model: 'marble-1.1' } });
    const scene = seedSceneKnowledge(environment, 'project');
    expect(scene.brief.length).toBeLessThanOrEqual(2000);
    expect(compileScenePrompt(scene)).toBe(prompt.trim());
    expect(scene.run!.request.prompt).toBe(prompt);
    expect(sceneKnowledgeSchema.safeParse(scene).success).toBe(true);
  });
});
describe('Director scene graph routing', () => {
  const input = (): DirectorInput => ({ sessionId: 'session', project: { ...makeProject(), sceneKnowledge: knowledge() }, messages: [], text: 'Generate this café with warm lighting', context: { time: 0, objectId: null, clipId: null, placement: null } });
  const action = { kind: 'generate_environment' as const, name: 'Café', prompt: 'Invented scene', quality: 'standard' as const };
  it('makes graph references inspectable to Director and compiles generation from preservation constraints', () => {
    const request = input(); request.project.sceneKnowledge!.quality = 'draft';
    const references = directorReferenceInputs(request);
    expect(references.map(reference => reference.assetId)).toEqual(['front-image', 'back-image', 'product-image', 'style-image', 'frame-a']);
    expect(references.at(-1)?.label).toContain('frame at 0.00s');
    const routed = routeDirectorReferences(request, [action])[0];
    expect(routed).toMatchObject({ quality: 'draft', sourceAssetIds: ['back-image', 'front-image', 'frame-a'] });
    if (routed.kind !== 'generate_environment') throw new Error('Expected world action');
    expect(routed.prompt).toContain('Cup handle points right'); expect(routed.prompt).toContain('Requested change: Generate this café with warm lighting');
    expect(request.project.sceneKnowledge!.brief).toBe('A red cup on a café table.');
  });
  it('prevents a second Director generation while the graph is submitting or running', () => {
    const request = input(), scene = request.project.sceneKnowledge!, generation = sceneEnvironmentRequest(scene, 'Café');
    scene.run = { id: 'job', request: generation, signature: sceneKnowledgeSignature(scene) };
    expect(() => routeDirectorReferences(request, [action])).toThrow('Check the saved Scene Knowledge generation');
    scene.run.job = { ...generation, id: 'job', projectId: request.project.id, status: 'running', createdAt: '' };
    expect(() => routeDirectorReferences(request, [action])).toThrow('Check the saved Scene Knowledge generation');
  });
  it('honors a Director-selected subset of saved composition images and validates its IDs', () => {
    const request = input(); request.text = 'Generate this scene using only the Front reference image';
    const routed = routeDirectorReferences(request, [{ ...action, sourceAssetId: 'front-image' }])[0];
    expect(routed).toMatchObject({ sourceAssetIds: ['front-image'] });
    if (routed.kind !== 'generate_environment') throw new Error('Expected world action');
    expect(routed.prompt).toContain('Cup handle points right');
    expect(() => routeDirectorReferences(request, [{ ...action, sourceAssetId: 'missing' }])).toThrow('not attached');
    expect(() => routeDirectorReferences(request, [{ ...action, sourceAssetId: 'product-image' }])).toThrow('Use composition views');
    expect(() => routeDirectorReferences(request, [{ ...action, sourceAssetId: 'front-image', sourceAssetIds: ['back-image'] }])).toThrow('not both');
  });
  it('keeps graph product details, appearance and quality when Director receives new scene attachments', () => {
    const request = input(), scene = request.project.sceneKnowledge!;
    scene.quality = 'draft'; scene.look.lighting = 'Soft daylight from the window';
    request.references = [{ assetId: 'attached-image', label: 'New scene angle' }];
    request.environmentQuality = 'standard';
    const routed = routeDirectorReferences(request, [action])[0];
    expect(routed).toMatchObject({ quality: 'draft', sourceAssetId: 'attached-image', referenceMode: 'follow' });
    if (routed.kind !== 'generate_environment') throw new Error('Expected world action');
    expect(routed.prompt).toContain('Cup handle points right');
    expect(routed.prompt).toContain('Soft daylight from the window');
    expect(routed.prompt).toContain('Preserve the composition');
    expect(routed.prompt).toContain(`Requested change: ${request.text}`);
    expect(() => routeDirectorReferences(request, [{ ...action, sourceAssetId: 'product-image' }])).toThrow('Use composition views');
    request.text = 'Use these references';
    const follow = routeDirectorReferences(request, [action])[0];
    if (follow.kind !== 'generate_environment') throw new Error('Expected world action');
    expect(follow.prompt).toContain('Cup handle points right');
    expect(follow.prompt).not.toContain('Requested change');
  });
  it('recovers failed polling on the same operation and permits a new generation after terminal failure', () => {
    const request = input(), scene = request.project.sceneKnowledge!, generation = sceneEnvironmentRequest(scene, 'Café');
    scene.run = { id: 'job', request: generation, signature: sceneKnowledgeSignature(scene), job: { ...generation, id: 'job', projectId: request.project.id, status: 'failed', createdAt: '', operationId: 'operation', error: 'Temporary connection failure' } };
    expect(sceneGenerationPending(scene.run)).toBe(true);
    expect(() => routeDirectorReferences(request, [action])).toThrow('Check the saved Scene Knowledge generation');
    scene.run.job!.terminalFailure = true;
    expect(sceneGenerationPending(scene.run)).toBe(false);
    expect(routeDirectorReferences(request, [action])[0].kind).toBe('generate_environment');
    scene.run.job!.terminalFailure = undefined; scene.run.job!.operationId = undefined;
    expect(sceneGenerationPending(scene.run)).toBe(false);
  });
});
