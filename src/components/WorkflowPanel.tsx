import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Copy, GitBranch, Import, Play, Plus, Trash2, Workflow, X } from 'lucide-react';
import { api, assetUrl, type Capabilities } from '../core/api';
import { studio, useStudioFields } from '../core/store';
import { sceneSignature } from '../core/proposals';
import { saveCurrentProject } from '../core/projectSession';
import { addTakeBranch, importCameraBlocks, previewWorkflowMotion, runWorkflowNode, synchronizeWorkflow } from '../core/workflowSession';
import { isSceneCamera, sceneCameras } from '../core/project';
import { addWorkflowNode, branchWorkflowNode, connectWorkflow, createWorkflowNode, currentWorkflowRevision, deleteWorkflowNode, disconnectWorkflow, renameWorkflowNode, updateWorkflowNode, workflowPortsCompatible, WORKFLOW_NODE_LABELS as labels, WORKFLOW_NODE_TYPES, type WorkflowGraph, type WorkflowNodeType } from '../core/workflow';
import WorkflowNodeSettings from './WorkflowNodeSettings';
import CameraTakeThumbnail from './CameraTakeThumbnail';
import WorkflowNodeMedia from './WorkflowNodeMedia';
import WorkflowVideo from './WorkflowVideo';
import CompositionDuration from './CompositionDuration';
import { createWorkflowMedia, downloadWorkflowOutput, type CreationAction } from '../core/workflowCreation';
import WorkflowCreativeNode, { type CreativeNodeActions } from './WorkflowCreativeNode';
import { CAMERA_ID, type Project } from '../core/project';
import { compositionSnapshot } from '../core/cameraTakes';
import { sceneKnowledgeSession } from '../core/sceneKnowledgeSession';
import './workflow.css';

const WorkflowCanvas = lazy(() => import('./WorkflowCanvas'));
export default function WorkflowPanel({ onClose, onReferenceCreated }: { onClose: () => void; onReferenceCreated?: () => void }) {
  const s = useStudioFields('project', 'phoneControl', 'exporting', 'preview', 'selectedClip'), graph = s.project.workflow;
  const [selected, setSelected] = useState<string>(), [layout, setLayout] = useState<'cards' | 'canvas'>('canvas'), [addType, setAddType] = useState<WorkflowNodeType>('reference-render');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [capabilities, setCapabilities] = useState<Capabilities>();
  const [connection, setConnection] = useState('');
  const [importing, setImporting] = useState(false), [blockIds, setBlockIds] = useState<string[]>([]);
  const [seconds, setSeconds] = useState(5), [elapsed, setElapsed] = useState<number | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; position: { x: number; y: number } }>();
  const panelRef = useRef<HTMLElement>(null);
  function openMenu(value: NonNullable<typeof menu>) {
    const bounds = panelRef.current?.getBoundingClientRect();
    if (bounds) setMenu({ ...value, x: Math.max(8, Math.min(value.x - bounds.x, bounds.width - 308)), y: Math.max(8, Math.min(value.y - bounds.y, bounds.height - 560)) });
  }
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.focus();
    const dismiss = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as globalThis.Node)) setMenu(undefined); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(undefined); };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [menu]);
  const capture = useRef<{ project: Project; started: number; timer: ReturnType<typeof setInterval> } | null>(null);
  useEffect(() => () => { if (capture.current) { clearInterval(capture.current.timer); capture.current = null; studio.patch({ playing: false }); } }, []);
  useEffect(() => { studio.editWorkflowProject(synchronizeWorkflow, { history: false }); }, [s.project.id, s.project.cameraTakes, s.project.objects, s.project.environment, s.project.tracks, s.project.clips, s.project.duration, s.project.camera, s.project.cameras, s.project.sceneTheme, s.project.skybox]);
  useEffect(() => { let live = true; api.capabilities().then(value => { if (live) setCapabilities(value); }).catch(error => { if (live) setError(error.message); }); return () => { live = false; }; }, []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => { void saveCurrentProject().catch(error => { if (active) setError(`Autosave failed: ${error.message}`); }); }, 600);
    return () => { active = false; clearTimeout(timer); };
  }, [s.project]);
  useEffect(() => () => {
    void saveCurrentProject().catch(error => studio.patch({ status: `Autosave failed: ${error.message}` }));
  }, []);
  const node = graph?.nodes.find(node => node.id === selected);
  const locked = busy || s.phoneControl || s.exporting || !!s.preview || elapsed !== null;
  const pending = graph?.nodes.some(node => node.execution) ?? false;
  const editingLocked = locked || pending;
  const previewSignature = useMemo(() => sceneSignature(s.project), [s.project]);
  function change(operation: (graph: WorkflowGraph) => WorkflowGraph) {
    setError('');
    if (pending) { setError('Resume the saved generation before editing workflow settings.'); return false; }
    try { studio.editWorkflowProject(project => { const workflow = operation(project.workflow!); return workflow === project.workflow ? project : { ...project, workflow }; }); return true; }
    catch (error) { setError((error as Error).message); }
  }
  async function run(id: string, force = false) {
    if (locked) return;
    setBusy(true); setError('');
    try { await runWorkflowNode(id, { force }); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  async function create(id: string, action: CreationAction) {
    if (locked) return;
    setBusy(true); setError('');
    try { await createWorkflowMedia(id, action); if (action === 'generate' || action === 'resume') setSelected([...studio.get().project.workflow!.nodes].reverse().find(node => node.type === 'generated')?.id ?? id); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  async function download(id: string) {
    if (locked) return;
    setBusy(true); setError('');
    try { await downloadWorkflowOutput(id); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  async function createReferenceScene(assetId: string) {
    if (editingLocked || !node || node.type !== 'reference') return;
    const projectId = s.project.id;
    setBusy(true); setError('');
    try {
      const created = await sceneKnowledgeSession.createReferenceScene(assetId, node.id);
      if (studio.get().project.id !== projectId) return;
      if (created) (onReferenceCreated ?? onClose)();
      else setError(sceneKnowledgeSession.get().error || 'Finish the current scene operation and try again.');
    } catch (error) { if (studio.get().project.id === projectId) setError((error as Error).message); }
    finally { setBusy(false); }
  }
  function remove(id: string) {
    if (editingLocked) return;
    const value = graph?.nodes.find(node => node.id === id);
    if (!value) return;
    if (graph!.connections.some(edge => edge.fromNodeId === id) && !window.confirm('Delete this node and disconnect its branches? Saved media stays available.')) return;
    if ((value.type === 'take' || value.type === 'camera-take') && s.project.cameraTakes?.some(take => take.id === value.config.takeId)) studio.deleteCameraTake(value.config.takeId, true);
    else change(graph => deleteWorkflowNode(graph, id, true));
    setSelected(undefined);
  }
  function stopCapture() {
    const recording = capture.current;
    if (!recording) return;
    clearInterval(recording.timer); capture.current = null;
    const duration = Math.max(1 / 30, Math.round(Math.min(seconds, (performance.now() - recording.started) / 1000) * 30) / 30);
    studio.patch({ playing: false }); setElapsed(null);
    try {
      const id = studio.saveCurrentCameraTake(undefined, CAMERA_ID, { start: 0, duration, project: recording.project });
      studio.editWorkflowProject(synchronizeWorkflow);
      setSelected(studio.get().project.workflow!.nodes.find(node => node.type === 'take' && node.config.takeId === id)?.id);
    } catch (error) { setError((error as Error).message); }
  }
  function recordTake() {
    if (editingLocked) return;
    setError('');
    const project = compositionSnapshot(studio.get().project);
    project.duration = Math.max(project.duration, seconds);
    const started = performance.now();
    const timer = setInterval(() => {
      const time = (performance.now() - started) / 1000;
      setElapsed(Math.min(seconds, time));
      if (time >= seconds) stopCapture();
    }, 50);
    capture.current = { project, started, timer }; setElapsed(0); setMenu(undefined);
    studio.patch({ time: 0, playing: true, loop: false });
  }
  const actions: CreativeNodeActions = { project: s.project, disabled: editingLocked, busy: locked, capabilities, change, run: id => void run(id), create: (id, action) => void create(id, action), download: id => void download(id), report: setError };
  function add(type = addType) {
    if (editingLocked) return;
    const newNode = createWorkflowNode(type, type === 'character' ? { objectId: s.project.objects.find(object => object.kind === 'humanoid' && !object.hidden)?.id ?? 'humanoid' } : {}, { position: menu?.position ?? { x: 300 * ((graph?.nodes.length ?? 0) % 4), y: 240 * Math.floor((graph?.nodes.length ?? 0) / 4) } });
    if (change(graph => addWorkflowNode(graph, newNode))) { setSelected(newNode.id); setMenu(undefined); }
  }
  function branch(id: string) {
    let created = '';
    const success = change(graph => {
      let next = branchWorkflowNode(graph, id); created = next.nodes.at(-1)!.id;
      // Make generation variations immediately available in their existing comparison.
      for (const edge of graph.connections.filter(edge => edge.fromNodeId === id && graph.nodes.find(node => node.id === edge.toNodeId)?.type === 'output')) next = connectWorkflow(next, { ...edge, id: undefined, fromNodeId: created });
      return next;
    }); if (success && created) setSelected(created);
  }
  function referenceBranch(takeId: string) {
    try {
      studio.editWorkflowProject(project => addTakeBranch(project, takeId));
      setSelected([...studio.get().project.workflow!.nodes].reverse().find(node => node.type === 'reference-render')?.id);
    } catch (error) { setError((error as Error).message); }
  }
  const cameraBlocks = (s.project.clips ?? []).filter(clip => isSceneCamera(s.project, clip.objectId));
  function importBlocks() {
    if (editingLocked || !blockIds.length) return;
    try {
      const existing = new Set(graph?.nodes.map(node => node.id));
      studio.editWorkflowProject(project => importCameraBlocks(project, blockIds));
      setSelected(studio.get().project.workflow!.nodes.find(node => node.type === 'reference-render' && !existing.has(node.id))?.id);
      setImporting(false); setBlockIds([]); setError('');
    } catch (error) { setError((error as Error).message); }
  }
  const revision = node ? currentWorkflowRevision(node) : undefined;
  const inputConnections = node ? graph!.connections.filter(edge => edge.toNodeId === node.id) : [];
  const candidates = node ? node.inputs.flatMap(port => graph!.nodes.filter(source => source.id !== node.id).flatMap(source => source.outputs.filter(output => workflowPortsCompatible(output.type, port.type)).map(output => ({ key: `${source.id}/${output.id}/${port.id}`, label: `${source.label} → ${port.label}`, value: { fromNodeId: source.id, fromPortId: output.id, toNodeId: node.id, toPortId: port.id } })))) : [];
  return <section ref={panelRef} className={`workflow-panel ${node ? 'has-detail' : ''} ${advanced ? 'advanced-open' : ''}`} aria-label="Workflow editor">
    <div className="workflow-floating-actions"><button className="icon-button" aria-label="Close workflow" onClick={onClose}><X size={18} /></button></div>
    {elapsed !== null && <div className="workflow-recording-status" role="status"><span>Recording take</span><button className="button secondary" onClick={stopCapture}>Stop · {elapsed.toFixed(1)}s</button></div>}
    {menu && <div ref={menuRef} className="workflow-context-menu" role="dialog" aria-label="Add workflow node" tabIndex={-1} style={{ left: menu.x, top: menu.y }}>
      <header><strong>Add node</strong><button className="icon-button" aria-label="Close node menu" onClick={() => setMenu(undefined)}><X size={16} /></button></header>
      <div className="workflow-record-control"><input type="number" aria-label="Take recording seconds" min={1} max={60} step={1} value={seconds} disabled={editingLocked} onChange={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value)) setSeconds(Math.max(1, Math.min(60, value))); }} /><span>sec</span><button className={`button ${elapsed === null ? 'primary' : 'secondary'}`} disabled={elapsed === null && editingLocked} onClick={elapsed === null ? recordTake : stopCapture}>{elapsed === null ? 'Record take' : `Stop · ${elapsed.toFixed(1)}s`}</button></div>
      <div className="workflow-node-choices">{(['object', 'video-output', 'reference', 'character', 'text-to-motion', 'reference-render', 'ai-generation', 'output'] as WorkflowNodeType[]).map(type => <button key={type} className="button secondary" disabled={editingLocked} onClick={() => add(type)}><Plus size={14} />{labels[type]}</button>)}</div>
      <button className="text-link" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}>Workflow tools</button>
      <div className="workflow-tools"><div className="workflow-view-switch"><button className={`button secondary ${layout === 'cards' ? 'is-on' : ''}`} onClick={() => setLayout('cards')}>List</button><button className={`button secondary ${layout === 'canvas' ? 'is-on' : ''}`} onClick={() => setLayout('canvas')}>Canvas</button></div><div className="workflow-add"><CompositionDuration duration={s.project.duration} disabled={editingLocked} /><select aria-label="New workflow node" value={addType} disabled={editingLocked} onChange={event => setAddType(event.target.value as WorkflowNodeType)}>{WORKFLOW_NODE_TYPES.map(type => <option value={type} key={type}>{labels[type]}</option>)}</select><button className="button secondary" disabled={editingLocked} onClick={() => add()}><Plus size={15} />Add node</button><button className="button secondary" disabled={editingLocked} aria-expanded={importing} onClick={() => { setImporting(!importing); setBlockIds(s.selectedClip && cameraBlocks.some(clip => clip.id === s.selectedClip) ? [s.selectedClip] : []); }}><Import size={15} />Import camera blocks</button><button className="button secondary" disabled={editingLocked} onClick={() => { try { const id = studio.saveCurrentCameraTake(); studio.editWorkflowProject(synchronizeWorkflow); const node = studio.get().project.workflow!.nodes.find(node => node.type === 'camera-take' && node.config.takeId === id); setSelected(node?.id); } catch (error) { setError((error as Error).message); } }}><Camera size={15} />Save camera take</button></div></div>
    </div>}
    {importing && <section className="workflow-block-picker" aria-label="Import camera blocks"><header><div><h3>Import camera blocks</h3><p>Each block becomes a saved camera take and its own render branch. Trimmed timing, motion and lens settings are preserved.</p></div><button className="icon-button" aria-label="Close camera block import" onClick={() => setImporting(false)}><X size={18} /></button></header>{cameraBlocks.length ? <><div className="workflow-block-list">{cameraBlocks.map(clip => <label key={clip.id}><input type="checkbox" disabled={editingLocked} checked={blockIds.includes(clip.id)} onChange={event => setBlockIds(ids => event.target.checked ? [...ids, clip.id] : ids.filter(id => id !== clip.id))} /><span><strong>{clip.name}</strong><small>{sceneCameras(s.project).find(camera => camera.id === clip.objectId)?.name ?? 'Camera'} · {clip.duration.toFixed(2)}s · starts at {clip.start.toFixed(2)}s</small></span></label>)}</div><footer><button className="text-link" disabled={editingLocked} onClick={() => setBlockIds(cameraBlocks.map(clip => clip.id))}>Select all</button><button className="button primary" disabled={editingLocked || !blockIds.length} onClick={importBlocks}>Import {blockIds.length || 'selected'} block{blockIds.length === 1 ? '' : 's'}</button></footer></> : <p>No camera blocks yet. Record phone movement or add camera animation in the scene timeline first.</p>}</section>}
    {error && <p className="workflow-error inline-error" role="alert">{error}</p>}
    {s.phoneControl && <p className="workflow-error">Stop phone control to render the saved trajectory.</p>}
    <div className="workflow-body"><div className="workflow-main">
      {layout === 'canvas' && !graph?.nodes.some(node => node.type !== 'scene') && <div className="workflow-canvas-empty"><Workflow size={28} /><h3>Start with a take</h3><p>Right-click the canvas to add a node or record a take.</p></div>}
      {layout === 'canvas' && graph ? <Suspense fallback={<p>Loading canvas…</p>}><WorkflowCanvas onAddMenu={openMenu} graph={graph} takes={s.project.cameraTakes} selected={selected} disabled={editingLocked} actions={actions} onDelete={remove} onDisconnect={id => change(graph => disconnectWorkflow(graph, id))} onSelect={setSelected} onConnect={value => change(graph => connectWorkflow(graph, value))} onMove={(id, position) => change(graph => ({ ...graph, nodes: graph.nodes.map(node => node.id === id ? { ...node, position } : node) }))} /></Suspense> : <div className="workflow-cards" tabIndex={0} aria-label="Workflow list" onContextMenu={event => { if (!(event.target as HTMLElement).closest('input, textarea')) { event.preventDefault(); openMenu({ x: event.clientX, y: event.clientY, position: { x: 0, y: 0 } }); } }} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); openMenu({ x: bounds.x + 20, y: bounds.y + 20, position: { x: 0, y: 0 } }); } }}>
        {!s.project.cameraTakes?.length && <div className="workflow-empty"><Camera size={30} /><h3>Start with a camera take</h3><p>Record handheld or POV movement using Phone mapping, or save your current scene camera. Create a reference branch to reuse it for different video styles.</p><button className="button secondary" onClick={onClose}>Compose and record a shot</button></div>}
    {graph?.nodes.map(value => {
          const take = value.type === 'camera-take' ? s.project.cameraTakes?.find(take => take.id === value.config.takeId) : undefined;

          const count = take ? graph.nodes.filter(node => node.type === 'ai-generation' && node.revisions.some(revision => Object.values(revision.inputRevisionIds).flat().some(id => graph.nodes.some(render => render.type === 'reference-render' && render.revisions.some(revision => revision.id === id && revision.inputOutputs?.camera?.some(output => output.type === 'camera-trajectory' && output.takeId === take.id)))))).length : 0;
          return <article className={`workflow-card ${selected === value.id ? 'selected' : ''}`} key={value.id}>
            <button className="workflow-card-heading" aria-label={`Edit ${value.label}`} onClick={() => { setSelected(value.id); setConnection(''); }}><small>{labels[value.type]}</small><strong>{take?.name ?? value.label}</strong><span className={`workflow-status ${value.status}`}>{value.status === 'completed' ? 'Ready' : value.status === 'pending' ? 'Not run' : value.status}</span></button>
            {take && <><div className="workflow-take-image"><CameraTakeThumbnail take={take} project={s.project} signature={previewSignature} /></div><p className="workflow-card-meta">{take.duration.toFixed(1)}s · {take.recording.source} camera · {new Date(take.createdAt).toLocaleDateString()}<br />{take.referenceAssetIds?.length ?? 0} references · {count} generation branches</p><label className="sr-only" htmlFor={`take-name-${take.id}`}>Take name</label><input id={`take-name-${take.id}`} aria-label={`Rename ${take.name}`} defaultValue={take.name} key={take.name} disabled={editingLocked} onBlur={event => { if (event.target.value.trim()) studio.renameCameraTake(take.id, event.target.value); }} /><div className="workflow-card-actions"><button disabled={editingLocked} onClick={() => { studio.previewCameraTake(take.id); onClose(); }}><Play size={14} />Preview</button><button disabled={editingLocked} onClick={() => studio.selectCameraTake(take.id)}>{s.project.selectedCameraTakeId === take.id ? 'Selected' : 'Select'}</button><button aria-label={`Duplicate ${take.name}`} disabled={editingLocked} onClick={() => studio.duplicateCameraTake(take.id)}><Copy size={14} /></button><button disabled={editingLocked} onClick={() => referenceBranch(take.id)}><GitBranch size={14} />Reference branch</button></div></>}
            <WorkflowCreativeNode node={value} actions={actions} />
            <div className="workflow-card-links">{graph.connections.filter(edge => edge.toNodeId === value.id).map(edge => <button key={edge.id} onClick={() => setSelected(edge.fromNodeId)}>← {graph.nodes.find(node => node.id === edge.fromNodeId)?.label}</button>)}</div>
            {value.error && <p className="inline-error">{value.error.message}</p>}
          </article>;
        })}
      </div>}
    </div>
    {node && !['take', 'generated', 'object', 'video-output'].includes(node.type) && <aside className="workflow-detail" aria-label="Node settings"><header><h3>{node.label}</h3><button className="icon-button" aria-label="Close node settings" onClick={() => setSelected(undefined)}><X size={16} /></button></header><label className="field-label">Node name<input aria-label="Node name" defaultValue={node.label} key={node.id} disabled={editingLocked} onBlur={event => { if (event.target.value.trim()) change(graph => renameWorkflowNode(graph, node.id, event.target.value)); }} /></label><WorkflowNodeSettings key={node.id} node={node} project={s.project} disabled={editingLocked} change={change} onCreateReferenceScene={createReferenceScene} />
      <WorkflowNodeMedia node={node} takes={s.project.cameraTakes} />
      {node.type === 'camera-take' && <button className="button secondary" disabled={editingLocked || !s.project.cameraTakes?.some(take => take.id === node.config.takeId)} onClick={() => referenceBranch(node.config.takeId)}><GitBranch size={14} />Reference branch</button>}
      <section className="workflow-connections"><h4>Inputs</h4>{inputConnections.map(edge => <div key={edge.id}><span>{graph!.nodes.find(node => node.id === edge.fromNodeId)?.label} → {node.inputs.find(port => port.id === edge.toPortId)?.label}</span><button aria-label="Disconnect input" className="text-link" disabled={editingLocked} onClick={() => change(graph => disconnectWorkflow(graph, edge.id))}>Disconnect</button></div>)}{node.inputs.length > 0 && <><select aria-label="Connect workflow input" value={connection} disabled={editingLocked} onChange={event => setConnection(event.target.value)}><option value="">Choose a compatible node</option>{candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{candidate.label}</option>)}</select><button className="button secondary" disabled={editingLocked || !connection} onClick={() => { const candidate = candidates.find(candidate => candidate.key === connection); if (candidate) change(graph => connectWorkflow(graph, candidate.value)); setConnection(''); }}>Connect input</button></>}</section>
      <div className="workflow-run"><button className="button primary" disabled={locked || node.type === 'ai-generation' && !capabilities?.fal || node.type === 'text-to-motion' && node.config.model === 'fal-ai/hunyuan-motion' && !capabilities?.hunyuanMotion} onClick={() => void run(node.id, node.status === 'completed')}>{busy || node.status === 'running' ? 'Resume saved run' : node.type === 'reference-render' ? 'Render reference' : node.type === 'ai-generation' ? node.revisions.length ? 'Regenerate video' : 'Generate video' : node.type === 'text-to-motion' ? 'Prepare motion' : node.type === 'video-output' ? 'Join videos' : node.type === 'output' ? 'Compare branches' : 'Preview node'}</button><button className="button secondary" disabled={editingLocked} onClick={() => branch(node.id)}><GitBranch size={14} />Branch</button><button className="button secondary" disabled={editingLocked} onClick={() => { const referenced = graph!.connections.some(edge => edge.fromNodeId === node.id); if (!referenced || window.confirm('Delete this node and disconnect its dependent branches? Saved media files remain available.')) { if (node.type === 'camera-take' && s.project.cameraTakes?.some(take => take.id === node.config.takeId)) studio.deleteCameraTake(node.config.takeId, true); else change(graph => deleteWorkflowNode(graph, node.id, true)); setSelected(undefined); } }}><Trash2 size={14} />Delete node</button></div>
      {pending && <p className="workflow-error">A saved generation is awaiting recovery. Resume its run to keep the same provider request.</p>}
      {node.type === 'text-to-motion' && revision?.outputs.some(output => output.type === 'motion') && <button className="button secondary" disabled={editingLocked} onClick={() => { try { const preview = previewWorkflowMotion(studio.get().project, node.id); studio.patch({ preview, time: 0, playing: true, loop: true }); onClose(); } catch (error) { setError((error as Error).message); } }}>Preview on humanoid</button>}
      {node.type === 'ai-generation' && capabilities && !capabilities.fal && <p className="inline-error">Configure fal on the server to generate video.</p>}
      {node.type === 'text-to-motion' && node.config.model === 'fal-ai/hunyuan-motion' && capabilities && !capabilities.hunyuanMotion && <p className="inline-error">Choose an existing clip or configure Hunyuan Motion on the server.</p>}
      {node.error && <p role="alert" className="inline-error">{node.error.message} {node.error.remediation}</p>}
      {revision?.outputs.map(output => output.type === 'comparison' ? <div className="workflow-comparison" key={output.portId}>{output.referenceAssetId && <figure><figcaption>Reference</figcaption><WorkflowVideo src={assetUrl(output.referenceAssetId)} /></figure>}{output.outputAssetIds.map(id => <figure key={id}><figcaption>Generated result</figcaption><WorkflowVideo src={assetUrl(id)} /><button className="button secondary" disabled={editingLocked} onClick={() => { if (change(graph => updateWorkflowNode(graph, node.id, { selectedAssetId: id }))) void run(node.id); }}>{output.selectedAssetId === id ? 'Selected result' : 'Select result'}</button></figure>)}</div> : null)}
      {node.revisions.length > 0 && <details className="workflow-history"><summary>{node.revisions.length} saved revision{node.revisions.length === 1 ? '' : 's'}</summary>{[...node.revisions].reverse().map(revision => <article key={revision.id}><p>{new Date(revision.createdAt).toLocaleString()}</p>{'prompt' in revision.config && <p>{revision.config.prompt}</p>}{revision.outputs.map(output => output.type === 'reference-video' || output.type === 'generated-video' ? <div key={output.portId}><WorkflowVideo preload="none" src={assetUrl(output.assetId)} /><a className="text-link" href={assetUrl(output.assetId, true)} download>Download MP4</a></div> : output.type === 'generation-metadata' ? <p key={output.portId}>{String(output.metadata.model)} · {output.metadata.costUsd !== null ? `$${output.metadata.costUsd}` : 'Cost unavailable'}</p> : null)}</article>)}</details>}
    </aside>}
    </div>
  </section>;
}
