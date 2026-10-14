import { Background, Controls, Handle, Position, ReactFlow, useNodesState, useNodesInitialized, useReactFlow, type NodeProps, type Node } from '@xyflow/react';
import { useEffect, useMemo } from 'react';
import { type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import type { CameraTake } from '../core/cameraTakes';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import '@xyflow/react/dist/style.css';

type CardNode = Node<{ node: WorkflowNode; takes?: CameraTake[] }, 'creative'>;
function CreativeNode({ data, selected }: NodeProps<CardNode>) {
  const node = data.node;
  return <div className={`workflow-canvas-card ${selected ? 'selected' : ''}`}><strong>{node.label}</strong><span>{node.status === 'completed' ? 'Ready' : node.status}</span>
    <WorkflowNodeMedia node={node} takes={data.takes} />
    <div className="workflow-canvas-ports">{node.inputs.map(port => <div key={port.id}><Handle type="target" position={Position.Left} id={port.id} aria-label={`${node.label} ${port.label} input`} style={{ top: '50%', left: -22 }} /><small>{port.label}</small></div>)}</div>
    <div className="workflow-canvas-ports outputs">{node.outputs.filter(port => port.type !== 'render-metadata' && port.type !== 'generation-metadata').map(port => <div key={port.id}><small>{port.label}</small><Handle type="source" position={Position.Right} id={port.id} aria-label={`${node.label} ${port.label} output`} style={{ top: '50%', right: -22 }} /></div>)}</div>
  </div>;
}
const nodeTypes = { creative: CreativeNode };
function FrameNodes({ count }: { count: number }) {
  const ready = useNodesInitialized(), { fitView } = useReactFlow();
  useEffect(() => { if (ready) void fitView({ padding: .15, maxZoom: 1 }); }, [ready, count, fitView]);
  return null;
}
export default function WorkflowCanvas({ graph, takes, selected, disabled, onSelect, onConnect, onMove }: { graph: WorkflowGraph; takes?: CameraTake[]; selected?: string; disabled: boolean; onSelect: (id: string) => void; onConnect: (connection: { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }) => void; onMove: (id: string, position: { x: number; y: number }) => void }) {
  const savedNodes = useMemo<CardNode[]>(() => graph.nodes.map((node, index) => ({ id: node.id, type: 'creative', data: { node, takes }, selected: selected === node.id, position: node.position ?? { x: (index % 4) * 340, y: Math.floor(index / 4) * 320 } })), [graph.nodes, takes, selected]);
  const [nodes, setNodes, onNodesChange] = useNodesState(savedNodes);
  useEffect(() => { setNodes(savedNodes); }, [savedNodes, setNodes]);
  const edges = useMemo(() => graph.connections.map(edge => ({ id: edge.id, source: edge.fromNodeId, sourceHandle: edge.fromPortId, target: edge.toNodeId, targetHandle: edge.toPortId, label: graph.nodes.find(node => node.id === edge.fromNodeId)!.outputs.find(port => port.id === edge.fromPortId)?.label })), [graph]);
  return <div className="workflow-canvas" aria-label="Workflow canvas"><ReactFlow nodes={nodes} onNodesChange={onNodesChange} edges={edges} nodeTypes={nodeTypes} fitView nodesDraggable={!disabled} nodesConnectable={!disabled} onNodeClick={(_, node) => onSelect(node.id)} onNodeDragStop={(_, node) => onMove(node.id, node.position)} onConnect={connection => { if (connection.source && connection.target && connection.sourceHandle && connection.targetHandle) onConnect({ fromNodeId: connection.source, fromPortId: connection.sourceHandle, toNodeId: connection.target, toPortId: connection.targetHandle }); }}><FrameNodes count={nodes.length} /><Background /><Controls showInteractive={false} /></ReactFlow></div>;
}
