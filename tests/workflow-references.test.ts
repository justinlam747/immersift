import { describe, expect, it } from 'vitest';
import { makeProject, validateProject } from '../src/core/project';
import { sceneAssetReferences } from '../src/core/sceneFile';
import { addWorkflowNode, attachWorkflowReferenceImage, completeWorkflowNode, connectWorkflow, createWorkflow, createWorkflowNode, deleteWorkflowNode, validateWorkflow, workflowGenerationReferences, workflowReferenceDraft } from '../src/core/workflow';

describe('reusable workflow references', () => {
  it('blocks a late uploaded image while any saved execution is running', () => {
    const reference = createWorkflowNode('reference', { description: 'Keep this coat.' }), generation = createWorkflowNode('ai-generation');
    const graph = addWorkflowNode(addWorkflowNode(createWorkflow(), reference), generation);
    generation.execution = { kind: 'generation', jobId: 'pending', configRevision: 1, inputRevisionIds: [], startedAt: new Date().toISOString() };
    const running = { ...graph, nodes: [reference, generation] };
    expect(() => attachWorkflowReferenceImage(running, reference.id, 'late-image')).toThrow('started running during upload');
    expect(reference.config.assetIds).toEqual([]);
    expect(attachWorkflowReferenceImage(graph, reference.id, 'image').nodes.find(node => node.id === reference.id)?.config).toMatchObject({ assetIds: ['image'] });
  });
  it('merges connected reference drafts once and excludes disconnected nodes', () => {
    const a = createWorkflowNode('reference', { assetIds: ['image-a'], description: 'Red coat' });
    const b = createWorkflowNode('reference', { assetIds: ['image-a'], description: 'Warm light' });
    const unused = createWorkflowNode('reference', { assetIds: ['unused'], description: 'Ignore this' });
    const generation = createWorkflowNode('ai-generation', { prompt: 'A forest', appearanceAssetIds: ['image-a'] });
    let graph = createWorkflow();
    for (const node of [a, b, unused, generation]) graph = addWorkflowNode(graph, node);
    for (const [from, to, port] of [[a, b, 'references'], [a, generation, 'appearance'], [b, generation, 'appearance']] as const) graph = connectWorkflow(graph, { fromNodeId: from.id, fromPortId: 'references', toNodeId: to.id, toPortId: port });
    const references = workflowReferenceDraft(graph, generation.id);
    expect(references.map(reference => reference.sourceNodeId)).toEqual([a.id, b.id]);
    expect(workflowGenerationReferences(generation, references)).toEqual({ assetIds: ['image-a'], prompt: 'A forest\nReference direction (Reference): Red coat\nReference direction (Reference): Warm light' });
    expect(() => connectWorkflow(graph, { fromNodeId: b.id, fromPortId: 'references', toNodeId: a.id, toPortId: 'references' })).toThrow('cycle');
    expect(() => workflowGenerationReferences(generation, references.map(reference => ({ ...reference, description: 'x'.repeat(1000) })).concat(Array.from({ length: 4 }, (_, i) => ({ sourceNodeId: `extra-${i}`, label: 'More', assetIds: [], description: 'x'.repeat(1000) }))))).toThrow('4,000');
  });
  it('retains images in historical configs and cached inputs after source references are deleted', () => {
    const a = createWorkflowNode('reference', { assetIds: ['image-a'], description: 'Red coat' });
    const b = createWorkflowNode('reference', { description: 'Warm light' });
    let graph = addWorkflowNode(addWorkflowNode(createWorkflow(), a), b);
    graph = connectWorkflow(graph, { fromNodeId: a.id, fromPortId: 'references', toNodeId: b.id, toPortId: 'references' });
    graph = completeWorkflowNode(graph, a.id, [{ portId: 'references', type: 'reference-context', references: [{ sourceNodeId: a.id, label: a.label, ...a.config }] }]);
    graph = completeWorkflowNode(graph, b.id, [{ portId: 'references', type: 'reference-context', references: workflowReferenceDraft(graph, b.id) }]);
    graph = deleteWorkflowNode(graph, a.id, true);
    const project = validateProject({ ...makeProject(), workflow: graph });
    expect(sceneAssetReferences(project)).toContainEqual({ id: 'image-a', role: 'reference' });
    expect(validateWorkflow(JSON.parse(JSON.stringify(graph)))).toEqual(graph);
  });
  it('upgrades saved generation ports while continuing to reject incompatible imported ports', () => {
    const generation = createWorkflowNode('ai-generation'); generation.inputs = generation.inputs.slice(0, 1);
    const graph = { ...createWorkflow(), nodes: [generation] };
    expect(validateWorkflow(graph).nodes[0].inputs.map(port => port.id)).toEqual(['reference', 'appearance']);
    generation.inputs[0].type = 'motion';
    expect(() => validateWorkflow(graph)).toThrow('ports');
  });
});
