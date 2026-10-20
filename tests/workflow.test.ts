import { describe, expect, it } from 'vitest';
import { makeProject, parseProject } from '../src/core/project';
import { addWorkflowNode, beginWorkflowNode, branchWorkflowNode, completeWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, currentWorkflowRevision, deleteWorkflowNode, disconnectWorkflow, failWorkflowNode, updateWorkflowNode, validateWorkflow, workflowExecutionPlan, workflowInputs, WORKFLOW_NODE_TYPES, type WorkflowGraph, type WorkflowOutput } from '../src/core/workflow';

function graphFixture(): WorkflowGraph {
  let graph = createWorkflow('graph');
  for (const [id, type] of [['scene', 'scene'], ['take', 'camera-take'], ['render', 'reference-render'], ['generation', 'ai-generation'], ['sibling', 'ai-generation'], ['motion', 'text-to-motion'], ['character', 'character'], ['output', 'output']] as const) graph = addWorkflowNode(graph, createWorkflowNode(type, {}, { id }));
  for (const [fromNodeId, fromPortId, toNodeId, toPortId] of [['scene', 'scene', 'render', 'scene'], ['take', 'trajectory', 'render', 'camera'], ['render', 'video', 'generation', 'reference'], ['render', 'video', 'sibling', 'reference'], ['motion', 'motion', 'character', 'motion'], ['render', 'video', 'output', 'reference'], ['generation', 'video', 'output', 'generated'], ['sibling', 'video', 'output', 'generated']]) graph = connectWorkflow(graph, { fromNodeId, fromPortId, toNodeId, toPortId });
  return graph;
}
const videoOutputs = (type: 'reference-video' | 'generated-video', assetId: string): WorkflowOutput[] => [{ portId: 'video', type, assetId, format: 'mp4', duration: 5 }, { portId: 'metadata', type: type === 'reference-video' ? 'render-metadata' : 'generation-metadata', metadata: { duration: 5 } }];
function completeInputs(graph: WorkflowGraph) {
  graph = completeWorkflowNode(graph, 'scene', [{ portId: 'scene', type: 'scene', sceneId: 'project' }], { revisionId: 'scene-v1' });
  return completeWorkflowNode(graph, 'take', [{ portId: 'trajectory', type: 'camera-trajectory', takeId: 'take-one' }], { revisionId: 'take-v1' });
}
function completeBranches(graph = graphFixture()) {
  graph = completeInputs(graph);
  graph = completeWorkflowNode(graph, 'render', videoOutputs('reference-video', 'reference-one'), { revisionId: 'render-v1' });
  graph = completeWorkflowNode(graph, 'generation', videoOutputs('generated-video', 'output-one'), { revisionId: 'generation-v1' });
  return completeWorkflowNode(graph, 'sibling', videoOutputs('generated-video', 'output-two'), { revisionId: 'sibling-v1' });
}
describe('typed reusable workflow graph', () => {
  it('orders mixed rendered/generated videos and preserves immutable output revisions', () => {
    let graph = addWorkflowNode(completeBranches(), createWorkflowNode('video-output', {}, { id: 'joined' }));
    graph = connectWorkflow(graph, { id: 'render-edge', fromNodeId: 'render', fromPortId: 'video', toNodeId: 'joined', toPortId: 'clips' });
    graph = connectWorkflow(graph, { id: 'gen-edge', fromNodeId: 'generation', fromPortId: 'video', toNodeId: 'joined', toPortId: 'clips' });
    graph = updateWorkflowNode(graph, 'joined', { clipOrder: ['gen-edge', 'render-edge'] });
    expect(workflowInputs(graph, 'joined').clips.map(value => 'assetId' in value && value.assetId)).toEqual(['output-one', 'reference-one']);
    const branched = branchWorkflowNode(graph, 'joined', { id: 'joined-copy' });
    expect(workflowInputs(branched, 'joined-copy').clips.map(value => 'assetId' in value && value.assetId)).toEqual(['output-one', 'reference-one']);
    graph = completeWorkflowNode(graph, 'joined', [{ portId: 'video', type: 'generated-video', assetId: 'joined-mp4', format: 'mp4', duration: 10 }]);
    const revision = structuredClone(currentWorkflowRevision(graph.nodes.find(node => node.id === 'joined')!)!);
    expect(revision.inputRevisionIds.clips).toEqual(['generation-v1', 'render-v1']);
    const forged = structuredClone(graph);
    currentWorkflowRevision(forged.nodes.find(node => node.id === 'joined')!)!.inputOutputs!.clips[0] = { portId: 'video', type: 'video' } as unknown as WorkflowOutput;
    expect(() => validateWorkflow(forged)).toThrow('supported media type');
    expect(parseProject(JSON.stringify({ ...makeProject(), workflow: graph })).workflow).toEqual(graph);
    graph = updateWorkflowNode(graph, 'joined', { clipOrder: ['render-edge', 'gen-edge'] });
    expect(graph.nodes.find(node => node.id === 'joined')!.status).toBe('stale');
    expect(currentWorkflowRevision(graph.nodes.find(node => node.id === 'joined')!)).toEqual(revision);
    expect(graph.nodes.find(node => node.id === 'generation')!.status).toBe('completed');
    graph = disconnectWorkflow(graph, 'render-edge');
    expect(workflowInputs(graph, 'joined').clips).toHaveLength(1);
    expect(() => connectWorkflow(graph, { fromNodeId: 'take', fromPortId: 'trajectory', toNodeId: 'joined', toPortId: 'clips' })).toThrow('not compatible');
    expect(() => updateWorkflowNode(graph, 'joined', { clipOrder: ['gen-edge', 'gen-edge'] })).toThrow('only once');
  });
  it('creates versioned node types with stable IDs and explicit ports', () => {
    expect(WORKFLOW_NODE_TYPES).toHaveLength(14);
    for (const type of WORKFLOW_NODE_TYPES) {
      const node = createWorkflowNode(type, {}, { id: `node-${type}` });
      expect(node).toMatchObject({ type, configVersion: 1, configRevision: 1, status: 'pending', revisions: [], dependencies: [] });
      expect(node.outputs.length).toBeGreaterThan(0);
      expect(validateWorkflow(addWorkflowNode(createWorkflow(), node)).nodes[0]).toEqual(node);
    }
  });
  it('allows short reference blocks but rejects durations outside the timeline frame grid', () => {
    expect(createWorkflowNode('reference-render', { duration: 1 / 30 }).config.duration).toBe(1 / 30);
    expect(() => createWorkflowNode('reference-render', { duration: 2.51 })).toThrow('aligned to 30 FPS');
  });
  it('renders with the current scene or a connected scene without requiring a camera take', () => {
    const bare = createWorkflowWithRender();
    expect(workflowInputs(bare, 'render')).toEqual({});
    expect(beginWorkflowNode(bare, 'render').nodes[0].status).toBe('running');
    let graph = addWorkflowNode(bare, createWorkflowNode('scene', {}, { id: 'scene' }));
    graph = connectWorkflow(graph, { fromNodeId: 'scene', fromPortId: 'scene', toNodeId: 'render', toPortId: 'scene' });
    graph = completeWorkflowNode(graph, 'scene', [{ portId: 'scene', type: 'scene', sceneId: 'project' }]);
    expect(workflowInputs(graph, 'render')).toEqual({ scene: [{ portId: 'scene', type: 'scene', sceneId: 'project' }] });
    expect(beginWorkflowNode(graph, 'render').nodes.find(node => node.id === 'render')?.status).toBe('running');
  });
  it('migrates saved camera and reference ports without losing connections or completed revisions', () => {
    const graph = completeBranches();
    const saved = structuredClone(graph);
    saved.nodes.find(node => node.id === 'render')!.inputs = [
      { id: 'scene', label: 'Scene', type: 'scene', required: true },
      { id: 'characters', label: 'Characters', type: 'character', multiple: true },
      { id: 'camera', label: 'Camera trajectory', type: 'camera-trajectory', required: true },
    ];
    saved.nodes.find(node => node.id === 'take')!.outputs = [{ id: 'trajectory', label: 'Camera trajectory', type: 'camera-trajectory' }];
    expect(validateWorkflow(saved)).toEqual(graph);
    expect(parseProject(JSON.stringify({ ...makeProject(), workflow: saved })).workflow).toEqual(graph);
    saved.nodes.find(node => node.id === 'render')!.inputs[2].type = 'motion';
    expect(() => validateWorkflow(saved)).toThrow('ports do not match');
  });
  it('rejects incompatible media, occupied ports and forged port declarations', () => {
    const graph = graphFixture();
    expect(() => connectWorkflow(graph, { fromNodeId: 'take', fromPortId: 'trajectory', toNodeId: 'character', toPortId: 'motion' })).toThrow('not compatible');
    expect(() => connectWorkflow(graph, { fromNodeId: 'scene', fromPortId: 'scene', toNodeId: 'render', toPortId: 'scene' })).toThrow('already has');
    const forged = structuredClone(graph); forged.nodes[0].outputs[0].type = 'motion';
    expect(() => validateWorkflow(forged)).toThrow('ports do not match');
  });
  it('rejects graph cycles and missing endpoint nodes when loading', () => {
    const graph = graphFixture();
    graph.connections.push({ id: 'loop', fromNodeId: 'output', fromPortId: 'comparison', toNodeId: 'scene', toPortId: 'bad' });
    expect(() => validateWorkflow(graph)).toThrow('cycle');
    graph.connections.pop(); graph.connections[0].fromNodeId = 'missing';
    expect(() => validateWorkflow(graph)).toThrow('no longer exists');
  });
  it('checks provider reference and appearance conditioning instead of accepting an arbitrary model', () => {
    const graph = graphFixture();
    expect(() => updateWorkflowNode(graph, 'generation', { model: 'text-only' })).toThrow('cannot use an MP4');
    const textOnly = [{ provider: 'fal', model: 'text-only', conditioning: ['text' as const] }];
    let standalone = createWorkflow(); standalone = addWorkflowNode(standalone, createWorkflowNode('ai-generation', { model: 'text-only' }, { id: 'gen' }));
    standalone = addWorkflowNode(standalone, createWorkflowNode('reference-render', {}, { id: 'ref' }));
    expect(() => connectWorkflow(standalone, { fromNodeId: 'ref', fromPortId: 'video', toNodeId: 'gen', toPortId: 'reference' }, textOnly)).toThrow('cannot use an MP4');
    expect(() => updateWorkflowNode(standalone, 'gen', { appearanceAssetIds: ['appearance'] }, textOnly)).toThrow('cannot use appearance');
  });
  it('keeps the reference and successful sibling cached when only one generation prompt changes', () => {
    const original = completeBranches();
    const graph = updateWorkflowNode(original, 'generation', { prompt: 'An alternate cinematic style' });
    expect(graph.nodes.find(node => node.id === 'render')?.status).toBe('completed');
    expect(graph.nodes.find(node => node.id === 'sibling')?.status).toBe('completed');
    expect(graph.nodes.find(node => node.id === 'generation')?.status).toBe('stale');
    expect(currentWorkflowRevision(graph.nodes.find(node => node.id === 'generation')!)?.outputs).toEqual(videoOutputs('generated-video', 'output-one'));
    expect(workflowExecutionPlan(graph, ['generation'])).toEqual(['generation']);
    expect(original.nodes.find(node => node.id === 'generation')?.status).toBe('completed');
  });
  it('invalidates camera dependents while preserving unrelated generated motion', () => {
    let graph = completeBranches();
    const motion = createWorkflowNode('text-to-motion', {}, { id: 'unrelated' });
    graph = addWorkflowNode(graph, motion);
    graph = completeWorkflowNode(graph, 'unrelated', [{ portId: 'motion', type: 'motion', animation: { id: 'idle', name: 'Idle', kind: 'humanoid', source: 'prepared', duration: 5, tracks: [] } }]);
    graph = updateWorkflowNode(graph, 'take', { takeId: 'take-two' });
    expect(graph.nodes.find(node => node.id === 'render')?.status).toBe('stale');
    expect(graph.nodes.find(node => node.id === 'generation')?.status).toBe('stale');
    expect(graph.nodes.find(node => node.id === 'unrelated')?.status).toBe('completed');
    expect(graph.nodes.find(node => node.id === 'scene')?.status).toBe('completed');
  });
  it('branches using the same reference without overwriting outputs or original settings', () => {
    const original = completeBranches();
    let graph = branchWorkflowNode(original, 'generation', { id: 'variation' });
    graph = updateWorkflowNode(graph, 'variation', { prompt: 'Anime' });
    graph = completeWorkflowNode(graph, 'variation', videoOutputs('generated-video', 'anime-output'));
    const node = graph.nodes.find(node => node.id === 'variation')!;
    expect(node.dependencies).toEqual(['render']);
    expect(node.revisions[0].inputRevisionIds).toEqual({ reference: ['render-v1'] });
    expect(graph.nodes.find(node => node.id === 'generation')?.revisions).toEqual(original.nodes.find(node => node.id === 'generation')?.revisions);
    expect(graph.nodes.find(node => node.id === 'render')?.status).toBe('completed');
  });
  it('places repeated variations outside the source and occupied neighbouring cards', () => {
    let graph = addWorkflowNode(createWorkflow(), createWorkflowNode('object', {}, { id: 'source', position: { x: 40, y: 80 } }));
    graph = addWorkflowNode(graph, createWorkflowNode('object', {}, { id: 'neighbour', position: { x: 520, y: 80 } }));
    for (const id of ['first-variation', 'second-variation']) {
      const before = graph;
      graph = branchWorkflowNode(graph, 'source', { id });
      const placed = graph.nodes.find(node => node.id === id)!.position!;
      for (const node of before.nodes) {
        const existing = node.position!;
        expect(Math.abs(placed.x - existing.x) >= 420 || Math.abs(placed.y - existing.y) >= 750).toBe(true);
      }
      expect(graph.nodes.filter(node => node.id !== id)).toEqual(before.nodes);
    }
  });
  it('records immutable configuration revisions and does not lose old output on failure', () => {
    let graph = completeBranches(); graph = updateWorkflowNode(graph, 'generation', { prompt: 'Different prompt' });
    graph = completeWorkflowNode(graph, 'generation', videoOutputs('generated-video', 'new-output'), { revisionId: 'generation-v2' });
    const node = graph.nodes.find(node => node.id === 'generation')!;
    expect(node.revisions).toHaveLength(2);
    expect(node.revisions[0].config).toHaveProperty('prompt', '');
    expect(node.revisions[1].config).toHaveProperty('prompt', 'Different prompt');
    graph = failWorkflowNode(graph, 'generation', new Error('Provider unavailable'));
    expect(graph.nodes.find(node => node.id === 'generation')).toMatchObject({ status: 'failed', revisions: node.revisions, error: { code: 'EXECUTION_FAILED' } });
    expect(graph.nodes.find(node => node.id === 'sibling')?.status).toBe('completed');
  });
  it('requires cached inputs and protects results from an outdated config', () => {
    const graph = graphFixture();
    expect(() => beginWorkflowNode(graph, 'render')).toThrow('needs to run first');
    const completed = completeBranches();
    expect(workflowInputs(completed, 'generation').reference[0]).toMatchObject({ assetId: 'reference-one' });
    const updated = updateWorkflowNode(completed, 'generation', { prompt: 'Changed' });
    expect(() => completeWorkflowNode(updated, 'generation', videoOutputs('generated-video', 'outdated'), { expectedConfigRevision: 1 })).toThrow('changed while');
  });
  it('rejects a running generation after an upstream rerender and retains its original input history', () => {
    let graph = completeBranches();
    graph = beginWorkflowNode(graph, 'generation', { jobId: 'paid-job', kind: 'generation', configRevision: 1, inputRevisionIds: ['render-v1'], startedAt: new Date().toISOString() });
    graph = completeWorkflowNode(graph, 'render', videoOutputs('reference-video', 'reference-two'), { revisionId: 'render-v2' });
    expect(() => completeWorkflowNode(graph, 'generation', videoOutputs('generated-video', 'outdated-output'))).toThrow('upstream output changed');
    const generation = graph.nodes.find(node => node.id === 'generation')!;
    expect(generation.execution?.jobId).toBe('paid-job');
    expect(generation.revisions[0].inputOutputs?.reference[0]).toMatchObject({ assetId: 'reference-one' });
    const invalid = structuredClone(graph); invalid.nodes.find(node => node.id === 'generation')!.status = 'completed';
    expect(() => validateWorkflow(invalid)).toThrow('no longer matches its saved input');
  });
  it('stales a completed comparison when a cached generation is explicitly rerun', () => {
    let graph = completeBranches();
    graph = completeWorkflowNode(graph, 'output', [{ portId: 'comparison', type: 'comparison', referenceAssetId: 'reference-one', outputAssetIds: ['output-one', 'output-two'] }]);
    const running = beginWorkflowNode(graph, 'generation');
    expect(running.nodes.find(node => node.id === 'output')?.status).toBe('stale');
    expect(running.nodes.find(node => node.id === 'output')?.revisions).toEqual(graph.nodes.find(node => node.id === 'output')?.revisions);
    expect(validateWorkflow(running)).toEqual(running);
  });
  it('disconnects a deleted input only after reference confirmation and preserves downstream history', () => {
    const graph = completeBranches();
    expect(() => deleteWorkflowNode(graph, 'render')).toThrow('Other workflow nodes');
    const deleted = deleteWorkflowNode(graph, 'render', true);
    expect(deleted.nodes.some(node => node.id === 'render')).toBe(false);
    expect(deleted.nodes.find(node => node.id === 'generation')?.status).toBe('stale');
    expect(deleted.nodes.find(node => node.id === 'generation')?.revisions).toHaveLength(1);
    const disconnected = disconnectWorkflow(graph, graph.connections.find(edge => edge.toNodeId === 'generation')!.id);
    expect(disconnected.nodes.find(node => node.id === 'generation')?.dependencies).toEqual([]);
  });
  it('persists full workflows, inline motion, pending execution and immutable scene snapshots', () => {
    let graph = completeBranches();
    const snapshot = makeProject();
    graph = updateWorkflowNode(graph, 'scene', { projectSnapshot: snapshot });
    graph = completeWorkflowNode(graph, 'scene', [{ portId: 'scene', type: 'scene', sceneId: snapshot.id, projectSnapshot: snapshot }], { projectSnapshot: snapshot });
    graph = beginWorkflowNode(graph, 'motion', { jobId: 'motion-job', kind: 'motion', configRevision: 1, inputRevisionIds: [], startedAt: new Date().toISOString(), projectSnapshot: snapshot });
    const project = { ...makeProject(), workflow: graph };
    expect(parseProject(JSON.stringify(project))).toEqual(project);
    const bad = structuredClone(project); bad.workflow.nodes[0].configVersion = 2 as 1;
    expect(() => parseProject(JSON.stringify(bad))).toThrow('unsupported workflow node');
  });
});
function createWorkflowWithRender() { return addWorkflowNode(createWorkflow(), createWorkflowNode('reference-render', {}, { id: 'render' })); }
