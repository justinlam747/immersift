import { assetUrl } from '../core/api';
import { workflowGenerationReferences, workflowReferenceDraft, type WorkflowGraph, type WorkflowNode, type WorkflowReference } from '../core/workflow';

export default function WorkflowReferencePreview({ graph, node }: { graph: WorkflowGraph; node: WorkflowNode }) {
  let references: WorkflowReference[] = [], prompt = '', error = '';
  try {
    references = workflowReferenceDraft(graph, node.id).filter(reference => reference.sourceNodeId !== node.id);
    if (node.type === 'ai-generation') prompt = workflowGenerationReferences(node, references).prompt;
  } catch (reason) { error = (reason as Error).message; }
  return <>
    {!!references?.length && <section className="workflow-received-references" aria-label="Connected references">
      <h4>Connected references</h4>
      {references.map(reference => <article key={reference.sourceNodeId}><strong>{reference.label}</strong><div className="workflow-images">{reference.assetIds.map(id => <img key={id} src={assetUrl(id)} alt={`${reference.label} reference`} />)}</div>{reference.description && <p>{reference.description}</p>}</article>)}
    </section>}
    {node.type === 'ai-generation' && !!references?.length && <details className="workflow-reference-prompt"><summary>Prompt with reference descriptions</summary><p>{prompt}</p></details>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </>;
}
