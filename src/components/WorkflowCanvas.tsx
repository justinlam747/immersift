import { Background, Controls, Handle, Position, ReactFlow, useNodesState, useNodesInitialized, useReactFlow, type ReactFlowInstance, type NodeProps, type Node } from '@xyflow/react';
import { useEffect, useMemo, useState } from 'react';
import { type WorkflowGraph, type WorkflowNode } from '../core/workflow';
import type { CameraTake } from '../core/cameraTakes';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import { Box, Clapperboard, Download, Film, Trash2 } from 'lucide-react';
import { WORKFLOW_NODE_LABELS } from '../core/workflow';
import WorkflowCreativeNode, { type CreativeNodeActions } from './WorkflowCreativeNode';
import '@xyflow/react/dist/style.css';

type CardNode = Node<{ node: WorkflowNode; takes?: CameraTake[]; actions?: CreativeNodeActions; onDelete: (id: string) => void }, 'creative'>;
function CreativeNode({ data, selected }: NodeProps<CardNode>) {
  const node = data.node;
  const Icon = node.type === 'take' ? Clapperboard : node.type === 'object' ? Box : node.type === 'video-output' ? Download : Film;
  return <div className={`workflow-canvas-card workflow-type-${node.type} ${selected ? 'selected' : ''}`}>
    <header className="workflow-canvas-node-heading"><Icon size={16} /><div><small>{WORKFLOW_NODE_LABELS[node.type]}</small><strong>{node.label}</strong></div><button className="icon-button nodrag nopan" aria-label={`Delete ${node.label}`} disabled={data.actions?.disabled} onClick={() => data.onDelete(node.id)}><Trash2 size={14} /></button></header>
    <span className={`workflow-status ${node.status}`}>{node.status === 'completed' ? 'Ready' : node.status === 'pending' ? 'Not run' : node.status}</span>
    {data.actions ? <WorkflowCreativeNode node={node} actions={data.actions} /> : <WorkflowNodeMedia node={node} takes={data.takes} />}
    {node.error && <p className="inline-error" role="alert">{node.error.message}</p>}
    <div className="workflow-canvas-ports">{node.inputs.map(port => <div key={port.id}><Handle type="target" position={Position.Left} id={port.id} aria-label={`${node.label} ${port.label} input`} style={{ top: '50%', left: -22 }} /><small>{port.label}</small></div>)}</div>
    <div className="workflow-canvas-ports outputs">{node.outputs.filter(port => port.type !== 'render-metadata' && port.type !== 'generation-metadata' && !(node.type === 'generated' && port.id === 'video')).map(port => <div key={port.id}><small>{port.label}</small><Handle type="source" position={Position.Right} id={port.id} aria-label={`${node.label} ${port.label} output`} style={{ top: '50%', right: -22 }} /></div>)}</div>
  </div>;
}
const nodeTypes = { creative: CreativeNode };
function FrameNodes({ count, selected }: { count: number; selected?: string }) {
  const ready = useNodesInitialized(), { fitView, setCenter, getNode } = useReactFlow();
  useEffect(() => {
    if (!ready) return;
    const node = selected ? getNode(selected) : undefined;
    if (node?.measured?.width && node.measured.height) void setCenter(node.position.x + node.measured.width / 2, node.position.y + node.measured.height / 2, { zoom: .95 });
    else void fitView({ padding: .15, minZoom: .65, maxZoom: .95 });
  }, [ready, count, selected, fitView, setCenter, getNode]);
  return null;
}
export default function WorkflowCanvas({ graph, takes, selected, disabled, onSelect, onConnect, onMove, actions, onDelete, onDisconnect, onAddMenu }: { onAddMenu: (menu: { x: number; y: number; position: { x: number; y: number } }) => void; graph: WorkflowGraph; takes?: CameraTake[]; selected?: string; disabled: boolean; onSelect: (id: string) => void; onConnect: (connection: { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }) => void; onMove: (id: string, position: { x: number; y: number }) => void; actions?: CreativeNodeActions; onDelete: (id: string) => void; onDisconnect: (id: string) => void }) {
  const [flow, setFlow] = useState<ReactFlowInstance<CardNode>>();
  function openMenu(x: number, y: number) { if (flow) onAddMenu({ x, y, position: flow.screenToFlowPosition({ x, y }) }); }
  const savedNodes = useMemo<CardNode[]>(() => graph.nodes.filter(node => node.type !== 'scene' || graph.connections.some(edge => edge.fromNodeId === node.id)).map((node, index) => ({ id: node.id, type: 'creative', data: { node, takes, actions, onDelete }, selected: selected === node.id, dragHandle: '.workflow-canvas-node-heading', position: node.position ?? { x: (index % 4) * 440, y: Math.floor(index / 4) * 720 } })), [graph.nodes, graph.connections, takes, selected, actions, onDelete]);
  const [nodes, setNodes, onNodesChange] = useNodesState(savedNodes);
  useEffect(() => { setNodes(savedNodes); }, [savedNodes, setNodes]);
  const edges = useMemo(() => graph.connections.map(edge => ({ id: edge.id, source: edge.fromNodeId, sourceHandle: edge.fromPortId, target: edge.toNodeId, targetHandle: edge.toPortId, label: graph.nodes.find(node => node.id === edge.fromNodeId)!.outputs.find(port => port.id === edge.fromPortId)?.label })), [graph]);
  return <div className="workflow-canvas" aria-label="Workflow canvas" tabIndex={0} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); openMenu(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); } }}><ReactFlow onInit={setFlow} onPaneContextMenu={event => { event.preventDefault(); if ('clientX' in event) openMenu(event.clientX, event.clientY); }} nodes={nodes} onNodesChange={onNodesChange} edges={edges} nodeTypes={nodeTypes} fitView minZoom={.25} maxZoom={1.5} deleteKeyCode={null} nodesDraggable={!disabled} nodesConnectable={!disabled} onEdgeDoubleClick={(_, edge) => { if (!disabled) onDisconnect(edge.id); }} onNodeClick={(_, node) => onSelect(node.id)} onNodeDragStop={(_, node) => onMove(node.id, node.position)} onConnect={connection => { if (connection.source && connection.target && connection.sourceHandle && connection.targetHandle) onConnect({ fromNodeId: connection.source, fromPortId: connection.sourceHandle, toNodeId: connection.target, toPortId: connection.targetHandle }); }}><FrameNodes count={nodes.length} selected={selected} /><Background gap={24} size={1} /><Controls showInteractive={false} /></ReactFlow></div>;
}
