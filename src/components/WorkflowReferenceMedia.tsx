import { assetUrl } from '../core/api';
import type { WorkflowNode } from '../core/workflow';

export default function WorkflowReferenceMedia({ node }: { node: WorkflowNode<'reference'> }) {
  return <div className="workflow-reference-media"><div className="workflow-images">{node.config.assetIds.map(id => <img key={id} src={assetUrl(id)} alt={`${node.label} reference`} draggable={false} />)}</div><p>{node.config.description || 'Describe a reference and connect it to your next step.'}</p></div>;
}
