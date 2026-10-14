import { Background, Controls, Handle, Position, ReactFlow, useNodesState, type NodeProps, type Node } from '@xyflow/react';
import { useEffect, useMemo } from 'react';
import { type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import '@xyflow/react/dist/style.css';

type CardNode = Node<{ node: WorkflowNode }, 'creative'>;
function CreativeNode({ data, selected }: NodeProps<CardNode>) {
  const node = data.node;
  return <div className={`workflow-canvas-card ${selected ? 'selected' : ''}`}><strong>{node.label}</strong><span>{node.status === 'completed' ? 'Ready' : node.status}</span>
    <div className="workflow-canvas-ports">{node.inputs.map((port, index) => <div key={port.id}><Handle type="target" position={Position.Left} id={port.id} style={{ top: 65 + index * 24 }} /><small>{port.label}</small></div>)}</div>
    <div className="workflow-canvas-ports outputs">{node.outputs.filter(port => port.type !== 'render-metadata' && port.type !== 'generation-metadata').map((port, index) => <div key={port.id}><small>{port.label}</small><Handle type="source" position={Position.Right} id={port.id} style={{ top: 65 + index * 24 }} /></div>)}</div>
  </div>;
}
const nodeTypes = { creative: CreativeNode };
export default function WorkflowCanvas({ graph, selected, disabled, onSelect, onConnect, onMove }: { graph: WorkflowGraph; selected?: string; disabled: boolean; onSelect: (id: string) => void; onConnect: (connection: { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }) => void; onMove: (id: string, position: { x: number; y: number }) => void }) {
  const savedNodes = useMemo<CardNode[]>(() => graph.nodes.map((node, index) => ({ id: node.id, type: 'creative', data: { node }, selected: selected === node.id, position: node.position ?? { x: (index % 4) * 300, y: Math.floor(index / 4) * 250 } })), [graph.nodes, selected]);
  const [nodes, setNodes, onNodesChange] = useNodesState(savedNodes);
  useEffect(() => { setNodes(savedNodes); }, [savedNodes, setNodes]);
  const edges = useMemo(() => graph.connections.map(edge => ({ id: edge.id, source: edge.fromNodeId, sourceHandle: edge.fromPortId, target: edge.toNodeId, targetHandle: edge.toPortId, label: graph.nodes.find(node => node.id === edge.fromNodeId)!.outputs.find(port => port.id === edge.fromPortId)?.label })), [graph]);
  return <div className="workflow-canvas" aria-label="Workflow canvas"><ReactFlow nodes={nodes} onNodesChange={onNodesChange} edges={edges} nodeTypes={nodeTypes} fitView nodesDraggable={!disabled} nodesConnectable={!disabled} onNodeClick={(_, node) => onSelect(node.id)} onNodeDragStop={(_, node) => onMove(node.id, node.position)} onConnect={connection => { if (connection.source && connection.target && connection.sourceHandle && connection.targetHandle) onConnect({ fromNodeId: connection.source, fromPortId: connection.sourceHandle, toNodeId: connection.target, toPortId: connection.targetHandle }); }}><Background /><Controls showInteractive={false} /></ReactFlow></div>;
}
