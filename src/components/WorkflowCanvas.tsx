import { Background, Controls, Handle, Position, ReactFlow, useNodesState, type ReactFlowInstance, type NodeProps, type Node } from '@xyflow/react';
import { useEffect, useMemo, useState } from 'react';
import { type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import type { CameraTake } from '../core/cameraTakes';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import { MoreHorizontal, Trash2 } from 'lucide-react';
import WorkflowNodeIdentity from './WorkflowNodeIdentity';
import WorkflowCreativeNode, { type CreativeNodeActions } from './WorkflowCreativeNode';
import '@xyflow/react/dist/style.css';

type CardNode = Node<{ node: WorkflowNode; takes?: CameraTake[]; actions?: CreativeNodeActions; onDelete: (id: string) => void }, 'creative'>;
function CreativeNode({ data, selected }: NodeProps<CardNode>) {
  const node = data.node;
  return <div className={`workflow-canvas-card workflow-type-${node.type} ${selected ? 'selected' : ''}`}>
    <header className="workflow-canvas-node-heading"><WorkflowNodeIdentity node={node} />{data.actions?.onConfigure && <button className="icon-button nodrag nopan" aria-label={`More ${node.label} options`} onClick={() => data.actions?.onConfigure?.(node.id)}><MoreHorizontal size={16} /></button>}<button className="icon-button nodrag nopan" aria-label={`Delete ${node.label}`} disabled={data.actions?.disabled} onClick={() => data.onDelete(node.id)}><Trash2 size={16} /></button></header>
    {data.actions ? <WorkflowCreativeNode node={node} actions={data.actions} /> : <WorkflowNodeMedia node={node} takes={data.takes} />}
    {node.error && <p className="inline-error" role="alert">{node.error.message}</p>}
    <div className="workflow-canvas-ports">{node.inputs.map(port => <div key={port.id}><Handle type="target" position={Position.Left} id={port.id} aria-label={`${node.label} ${port.label} input`} style={{ top: '50%', left: -22 }} /><small>{port.label}</small></div>)}</div>
    <div className="workflow-canvas-ports outputs">{node.outputs.filter(port => port.type !== 'render-metadata' && port.type !== 'generation-metadata' && !(node.type === 'generated' && port.id === 'video')).map(port => <div key={port.id}><small>{port.label}</small><Handle type="source" position={Position.Right} id={port.id} aria-label={`${node.label} ${port.label} output`} style={{ top: '50%', right: -22 }} /></div>)}</div>
  </div>;
}
const nodeTypes = { creative: CreativeNode };
export default function WorkflowCanvas({ graph, takes, selected, disabled, onSelect, onConnect, onMove, actions, onDelete, onDisconnect, onAddMenu }: { onAddMenu: (menu: { x: number; y: number; position: { x: number; y: number } }) => void; graph: WorkflowGraph; takes?: CameraTake[]; selected?: string; disabled: boolean; onSelect: (id: string) => void; onConnect: (connection: { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }) => void; onMove: (id: string, position: { x: number; y: number }) => void; actions?: CreativeNodeActions; onDelete: (id: string) => void; onDisconnect: (id: string) => void }) {
  const [flow, setFlow] = useState<ReactFlowInstance<CardNode>>();
  function openMenu(x: number, y: number) { if (flow) onAddMenu({ x, y, position: flow.screenToFlowPosition({ x, y }) }); }
  const savedNodes = useMemo<CardNode[]>(() => graph.nodes.filter(node => node.type !== 'scene' || graph.connections.some(edge => edge.fromNodeId === node.id)).map((node, index) => ({ id: node.id, type: 'creative', data: { node, takes, actions, onDelete }, selected: selected === node.id, dragHandle: '.workflow-canvas-node-heading', position: node.position ?? { x: (index % 4) * 480, y: Math.floor(index / 4) * 860 } })), [graph.nodes, graph.connections, takes, selected, actions, onDelete]);
  const [nodes, setNodes, onNodesChange] = useNodesState(savedNodes);
  useEffect(() => {
    setNodes(current => {
      const measured = new Map(current.map(node => [node.id, node.measured]));
      // Dropping measurements hides each node until React Flow measures it again,
      // stealing focus and pointer-up events when a prompt saves on blur.
      return savedNodes.map(node => ({ ...node, measured: measured.get(node.id) }));
    });
  }, [savedNodes, setNodes]);
  const edges = useMemo(() => graph.connections.map(edge => ({ id: edge.id, source: edge.fromNodeId, sourceHandle: edge.fromPortId, target: edge.toNodeId, targetHandle: edge.toPortId, label: graph.nodes.find(node => node.id === edge.fromNodeId)!.outputs.find(port => port.id === edge.fromPortId)?.label })), [graph]);
  return <div className="workflow-canvas" aria-label="Workflow canvas" tabIndex={0} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); openMenu(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); } }}><ReactFlow onInit={setFlow} onPaneContextMenu={event => { event.preventDefault(); if ('clientX' in event) openMenu(event.clientX, event.clientY); }} nodes={nodes} onNodesChange={onNodesChange} edges={edges} nodeTypes={nodeTypes} autoPanOnNodeFocus={false} minZoom={.25} maxZoom={1.5} deleteKeyCode={null} nodesDraggable={!disabled} nodesConnectable={!disabled} onEdgeDoubleClick={(_, edge) => { if (!disabled) onDisconnect(edge.id); }} onNodeClick={(_, node) => onSelect(node.id)} onNodeDragStop={(_, node) => onMove(node.id, node.position)} onConnect={connection => { if (connection.source && connection.target && connection.sourceHandle && connection.targetHandle) onConnect({ fromNodeId: connection.source, fromPortId: connection.sourceHandle, toNodeId: connection.target, toPortId: connection.targetHandle }); }}><Background gap={24} size={1} /><Controls showInteractive={false} /></ReactFlow></div>;
}
