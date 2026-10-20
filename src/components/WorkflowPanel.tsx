import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowUpLeft, Camera, Copy, Download, GitBranch, MoreHorizontal, Play, Trash2, Unplug, Workflow, X } from 'lucide-react';
import { api, assetUrl, type Capabilities } from '../core/api';
import { studio, useStudioFields, type MotionApplyScope } from '../core/store';
import { sceneSignature } from '../core/proposals';
import { saveCurrentProject } from '../core/projectSession';
import { addTakeBranch, applyWorkflowTextMotion, previewWorkflowMotion, resolveMotionApplicationTarget, runWorkflowNode, synchronizeWorkflow, workflowTextMotionHasExistingMotion, workflowTextMotionTargets } from '../core/workflowSession';
import { addWorkflowNode, branchWorkflowNode, connectWorkflow, createWorkflowNode, currentWorkflowRevision, deleteWorkflowNode, disconnectWorkflow, renameWorkflowNode, updateWorkflowNode, workflowPortsCompatible, type WorkflowGraph, type WorkflowNodeType } from '../core/workflow';
import WorkflowAdvancedNode from './WorkflowAdvancedNode';
import WorkflowNodeIdentity from './WorkflowNodeIdentity';
import WorkflowNodeCategories from './WorkflowNodeCategories';
import WorkflowVideo from './WorkflowVideo';
import MotionReplacementDialog from './MotionReplacementDialog';
import { createWorkflowMedia, downloadWorkflowOutput, type CreationAction } from '../core/workflowCreation';
import WorkflowCreativeNode, { type CreativeNodeActions } from './WorkflowCreativeNode';
import { sceneKnowledgeSession } from '../core/sceneKnowledgeSession';
import './workflow.css';

const WorkflowCanvas = lazy(() => import('./WorkflowCanvas'));
const SceneKnowledgePage = lazy(() => import('./SceneKnowledgePage'));
export default function WorkflowPanel({ onClose, onReferenceCreated }: { onClose: () => void; onReferenceCreated?: () => void }) {
  const s = useStudioFields('project', 'phoneControl', 'exporting', 'preview', 'selectedClip'), graph = s.project.workflow;
  const [splatEditor, setSplatEditor] = useState<'never' | 'open' | 'closed'>('never');
  const [selected, setSelected] = useState<string>(), [layout] = useState<'cards' | 'canvas'>('canvas');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [capabilities, setCapabilities] = useState<Capabilities>();
  const [connection, setConnection] = useState('');
  const [detailsId, setDetailsId] = useState<string>();
  const [replacementScope, setReplacementScope] = useState<MotionApplyScope>();
  const replacementDecision = useRef<((replace: boolean) => void) | null>(null);
  const replacementFocus = useRef<HTMLElement | null>(null);
  const mounted = useRef(true);
  const [menu, setMenu] = useState<{ x: number; y: number; position: { x: number; y: number }; maxHeight?: number }>();
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; replacementDecision.current?.(false); replacementDecision.current = null; };
  }, []);
  function decideReplacement(replace: boolean) {
    const resolve = replacementDecision.current;
    replacementDecision.current = null; resolve?.(replace);
  }
  function confirmReplacement(scope: MotionApplyScope) {
    if (!mounted.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => { replacementDecision.current = resolve; setReplacementScope(scope); });
  }
  function openMenu(value: NonNullable<typeof menu>) {
    const bounds = panelRef.current?.getBoundingClientRect();
    if (bounds) {
      const y = Math.max(8, Math.min(value.y - bounds.y, bounds.height - 280));
      setMenu({ ...value, x: Math.max(8, Math.min(value.x - bounds.x, bounds.width - 308)), y, maxHeight: Math.min(552, bounds.height - y - 8) });
    }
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
  useEffect(() => { studio.editWorkflowProject(synchronizeWorkflow, { history: false }); }, [s.project.id, s.project.cameraTakes, s.project.objects, s.project.environment, s.project.tracks, s.project.clips, s.project.velocities, s.project.duration, s.project.camera, s.project.cameras, s.project.shots, s.project.sceneTheme, s.project.characterLighting, s.project.skybox]);
  useEffect(() => { let live = true; api.capabilities().then(value => { if (live) setCapabilities(value); }).catch(error => { if (live) setError(error.message); }); return () => { live = false; }; }, []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => { void saveCurrentProject().catch(error => { if (active) setError(`Autosave failed: ${error.message}`); }); }, 600);
    return () => { active = false; clearTimeout(timer); };
  }, [s.project]);
  useEffect(() => () => {
    void saveCurrentProject().catch(error => studio.patch({ status: `Autosave failed: ${error.message}` }));
  }, []);
  const node = graph?.nodes.find(node => node.id === detailsId);
  const locked = busy || s.phoneControl || s.exporting || !!s.preview;
  const pending = graph?.nodes.some(node => node.execution || node.status === 'running') ?? false;
  const editingLocked = locked || pending;
  const previewSignature = useMemo(() => graph?.nodes.some(value => value.type === 'camera-take') ? sceneSignature(s.project) : s.project.id, [s.project, graph?.nodes]);
  function change(operation: (graph: WorkflowGraph) => WorkflowGraph) {
    setError('');
    if (pending) { setError('Resume the saved generation before editing workflow settings.'); return false; }
    try { studio.editWorkflowProject(project => { const workflow = operation(project.workflow!); return workflow === project.workflow ? project : { ...project, workflow }; }); return true; }
    catch (error) { setError((error as Error).message); }
  }
  async function run(id: string, force = false) {
    if (locked) return;
    replacementFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const started = studio.get(), source = started.project.workflow?.nodes.find(node => node.id === id);
    const application = resolveMotionApplicationTarget(started);
    if (source?.type === 'text-to-motion') studio.patch({ playing: false });
    setBusy(true); setError('');
    let confirmedReplacement = false;
    try {
      if (source?.type === 'text-to-motion') workflowTextMotionTargets(started.project, id, application);
      if (source?.type !== 'text-to-motion' || source.status !== 'completed') await runWorkflowNode(id, { force });
      if (!mounted.current) return;
      if (source?.type === 'text-to-motion') {
        function currentApplicationState() {
          const latest = studio.get();
          if (latest.project.id !== started.project.id || latest.project.workflow?.id !== started.project.workflow?.id || latest.editingShotId !== started.editingShotId
            || latest.project.workflow?.nodes.find(node => node.id === id)?.configRevision !== source!.configRevision) throw new Error('The scene or motion settings changed. Prepare the current motion before applying it.');
          const currentApplication = resolveMotionApplicationTarget(latest);
          if (currentApplication.scope !== application.scope || application.scope === 'shot' && currentApplication.shotId !== application.shotId) throw new Error('The motion target changed. Apply the prepared motion to the intended shot.');
          return latest;
        }
        const latest = currentApplicationState();
        if (workflowTextMotionHasExistingMotion(latest.project, id, application)) {
          const signature = sceneSignature(studio.projectDocument());
          const revisionId = currentWorkflowRevision(latest.project.workflow!.nodes.find(node => node.id === id)!)?.id;
          if (!await confirmReplacement(application.scope)) return;
          confirmedReplacement = true;
          const current = currentApplicationState();
          if (sceneSignature(studio.projectDocument()) !== signature || currentWorkflowRevision(current.project.workflow!.nodes.find(node => node.id === id)!)?.id !== revisionId) throw new Error('The scene or prepared motion changed. Review it before replacing motion.');
        }
        applyWorkflowTextMotion(id, application);
        setReplacementScope(undefined);
        await saveCurrentProject();
      }
    }
    catch (error) { if (mounted.current) setError((error as Error).message); }
    finally {
      if (mounted.current) {
        setBusy(false); setReplacementScope(undefined);
        if (confirmedReplacement) requestAnimationFrame(() => {
          if (document.activeElement === document.body && replacementFocus.current?.isConnected) replacementFocus.current.focus();
        });
      }
    }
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
  async function createReferenceScene(assetId: string, sourceNodeId: string) {
    const source = studio.get().project.workflow?.nodes.find(value => value.id === sourceNodeId);
    if (editingLocked || !source || source.type !== 'reference') return;
    const projectId = s.project.id;
    setBusy(true); setError('');
    try {
      const created = await sceneKnowledgeSession.createReferenceScene(assetId, source.id);
      if (studio.get().project.id !== projectId) return;
      if (created) (onReferenceCreated ?? onClose)();
      else throw new Error(sceneKnowledgeSession.get().error || 'Finish the current scene operation and try again.');
    }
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
    if (detailsId === id) setDetailsId(undefined);
  }
  const actions: CreativeNodeActions = { project: s.project, disabled: editingLocked, busy: locked, capabilities, change, openScene: onClose, run: (id, force) => void run(id, force), create: (id, action) => void create(id, action), download: id => void download(id), report: setError, onConfigure: id => { setSelected(id); setDetailsId(id); setConnection(''); }, renderAdvanced: value => <WorkflowAdvancedNode node={value} project={s.project} disabled={editingLocked} busy={locked} capabilities={capabilities} previewSignature={previewSignature} change={change} onRun={(id, force) => void run(id, force)} onCreateReferenceScene={createReferenceScene} onEditSplatReference={() => { setDetailsId(undefined); setSplatEditor('open'); }} onOpenScene={onClose} /> };
  function add(type: WorkflowNodeType) {
    if (editingLocked) return;
    const position = menu?.position ?? { x: 480 * ((graph?.nodes.length ?? 0) % 4), y: 860 * Math.floor((graph?.nodes.length ?? 0) / 4) };
    const scene = type === 'scene' ? graph?.nodes.find(node => node.type === 'scene') : undefined;
    if (scene) {
      if (change(graph => ({ ...graph, nodes: graph.nodes.map(node => node.id === scene.id ? { ...node, position } : node) }))) { setSelected(scene.id); setMenu(undefined); }
      return;
    }
    const newNode = createWorkflowNode(type, type === 'reference-render' ? { duration: s.project.duration } : (type === 'character' || type === 'text-to-motion' || type === 'video-to-motion') ? { objectId: s.project.objects.find(object => object.kind === 'humanoid' && !object.hidden)?.id ?? 'humanoid' } : {}, { position });
    if (change(graph => {
      const next = addWorkflowNode(graph, newNode);
      const scene = next.nodes.find(node => node.type === 'scene');
      return type === 'reference-render' && scene ? connectWorkflow(next, { fromNodeId: scene.id, fromPortId: 'scene', toNodeId: newNode.id, toPortId: 'scene' }) : next;
    })) { setSelected(newNode.id); setMenu(undefined); }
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
  const revision = node ? currentWorkflowRevision(node) : undefined;
  const selectedTake = node && (node.type === 'camera-take' || node.type === 'take') ? s.project.cameraTakes?.find(take => take.id === node.config.takeId) : undefined;
  const inputConnections = node ? graph!.connections.filter(edge => edge.toNodeId === node.id) : [];
  const candidates = node ? node.inputs.flatMap(port => graph!.nodes.filter(source => source.id !== node.id).flatMap(source => source.outputs.filter(output => workflowPortsCompatible(output.type, port.type)).map(output => ({ key: `${source.id}/${output.id}/${port.id}`, label: `${source.label} → ${port.label}`, value: { fromNodeId: source.id, fromPortId: output.id, toNodeId: node.id, toPortId: port.id } })))) : [];
  return <section ref={panelRef} className={`workflow-panel ${node ? 'has-detail' : ''}`} aria-label="Workflow editor">
    {replacementScope && <MotionReplacementDialog scope={replacementScope} returnFocus={replacementFocus.current} onDecision={decideReplacement} />}
    {splatEditor !== 'never' && <section className="workflow-splat-workspace" aria-label="Splat Reference editor" hidden={splatEditor !== 'open'}><Suspense fallback={<p role="status">Opening Splat Reference…</p>}><SceneKnowledgePage title="Splat Reference" active={splatEditor === 'open'} onBack={() => setSplatEditor('closed')} onHome={() => setSplatEditor('closed')} onEditor={onClose} /></Suspense></section>}
    {menu && <div ref={menuRef} className="workflow-context-menu" role="dialog" aria-label="Add workflow node" tabIndex={-1} style={{ left: menu.x, top: menu.y, '--workflow-menu-height': `${menu.maxHeight}px` } as CSSProperties}>
      <div className="workflow-menu-content">
      <header><strong>Add node</strong><button className="icon-button" aria-label="Close node menu" onClick={() => setMenu(undefined)}><X size={16} /></button></header>
      <WorkflowNodeCategories disabled={editingLocked} onAdd={add} />
      </div>
    </div>}
    {error && <p className="workflow-error inline-error" role="alert">{error}</p>}
    {s.phoneControl && <p className="workflow-error">Stop phone control to render the scene.</p>}
    <div className="workflow-body"><div className="workflow-main">
      {layout === 'canvas' && !graph?.nodes.length && <div className="workflow-canvas-empty"><Workflow size={28} /><h3>Start with a take</h3><p>Right-click the canvas to add a node.</p></div>}
      {layout === 'canvas' && graph ? <Suspense fallback={<p>Loading canvas…</p>}><WorkflowCanvas onAddMenu={openMenu} graph={graph} takes={s.project.cameraTakes} selected={selected} disabled={editingLocked} actions={actions} onDelete={remove} onDisconnect={id => change(graph => disconnectWorkflow(graph, id))} onSelect={setSelected} onConnect={value => change(graph => connectWorkflow(graph, value))} onMove={(id, position) => change(graph => ({ ...graph, nodes: graph.nodes.map(node => node.id === id ? { ...node, position } : node) }))} /></Suspense> : <div className="workflow-cards" tabIndex={0} aria-label="Workflow list" onContextMenu={event => { if (!(event.target as HTMLElement).closest('input, textarea')) { event.preventDefault(); openMenu({ x: event.clientX, y: event.clientY, position: { x: 0, y: 0 } }); } }} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); openMenu({ x: bounds.x + 20, y: bounds.y + 20, position: { x: 0, y: 0 } }); } }}>
        {!s.project.cameraTakes?.length && <div className="workflow-empty"><Camera size={30} /><h3>Render your scene</h3><p>Add a Reference Render to capture your scene’s cameras, shots and animation. A separate camera take is optional.</p><button className="button secondary" onClick={onClose}>Compose your scene</button></div>}
    {graph?.nodes.map(value => {
          return <article className={`workflow-card workflow-type-${value.type} ${selected === value.id ? 'selected' : ''}`} key={value.id}>
            <header className="workflow-card-heading-row"><button className="workflow-card-heading" aria-label={`Edit ${value.label}`} onClick={() => setSelected(value.id)}><WorkflowNodeIdentity node={value} /></button><button className="icon-button" aria-label={`More ${value.label} options`} onClick={() => { setSelected(value.id); setDetailsId(value.id); setConnection(''); }}><MoreHorizontal size={16} /></button><button className="icon-button" aria-label={`Delete ${value.label}`} disabled={editingLocked} onClick={() => remove(value.id)}><Trash2 size={16} /></button></header>
            <WorkflowCreativeNode node={value} actions={actions} />
            <div className="workflow-card-links">{graph.connections.filter(edge => edge.toNodeId === value.id).map(edge => <button key={edge.id} onClick={() => setSelected(edge.fromNodeId)}><ArrowUpLeft size={14} aria-hidden="true" />{graph.nodes.find(node => node.id === edge.fromNodeId)?.label}</button>)}</div>
            {value.error && <p className="inline-error">{value.error.message}</p>}
          </article>;
        })}
      </div>}
    </div>
    {node && <aside className="workflow-detail" aria-label="Node settings"><header><h3>{node.label}</h3><button className="icon-button" aria-label="Close node settings" onClick={() => setDetailsId(undefined)}><X size={16} /></button></header><label className="field-label">Node name<input aria-label="Node name" defaultValue={node.label} key={node.id} disabled={editingLocked} onBlur={event => { if (event.target.value.trim()) change(graph => renameWorkflowNode(graph, node.id, event.target.value)); }} /></label>
      {selectedTake && <label className="field-label">Take name<input aria-label={`Rename ${selectedTake.name}`} defaultValue={selectedTake.name} key={selectedTake.id} disabled={editingLocked} onBlur={event => { if (event.target.value.trim()) studio.renameCameraTake(selectedTake.id, event.target.value); }} /></label>}
      {selectedTake && <div className="workflow-card-actions"><button disabled={editingLocked} onClick={() => { studio.previewCameraTake(selectedTake.id); onClose(); }}><Play size={16} />Preview</button><button disabled={editingLocked} onClick={() => studio.selectCameraTake(selectedTake.id)}>{s.project.selectedCameraTakeId === selectedTake.id ? 'Selected' : 'Select'}</button><button aria-label={`Duplicate ${node.label}`} disabled={editingLocked} onClick={() => studio.duplicateCameraTake(selectedTake.id)}><Copy size={16} /></button><button disabled={editingLocked} onClick={() => referenceBranch(selectedTake.id)}><GitBranch size={16} />Reference branch</button></div>}
      <section className="workflow-connections"><h4>Inputs</h4>{inputConnections.map(edge => <div key={edge.id}><span>{graph!.nodes.find(node => node.id === edge.fromNodeId)?.label} → {node.inputs.find(port => port.id === edge.toPortId)?.label}</span><button aria-label="Disconnect input" title="Disconnect input" className="icon-button workflow-utility-action" disabled={editingLocked} onClick={() => change(graph => disconnectWorkflow(graph, edge.id))}><Unplug size={16} aria-hidden="true" /></button></div>)}{node.inputs.length > 0 && <><select aria-label="Connect workflow input" value={connection} disabled={editingLocked} onChange={event => setConnection(event.target.value)}><option value="">Choose a compatible node</option>{candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{candidate.label}</option>)}</select><button className="button secondary" disabled={editingLocked || !connection} onClick={() => { const candidate = candidates.find(candidate => candidate.key === connection); if (candidate) change(graph => connectWorkflow(graph, candidate.value)); setConnection(''); }}>Connect input</button></>}</section>
      <div className="workflow-run"><button className="button secondary" disabled={editingLocked} onClick={() => branch(node.id)}><GitBranch size={16} />Branch</button><button className="button secondary" disabled={editingLocked} onClick={() => remove(node.id)}><Trash2 size={16} />Delete node</button></div>
      {pending && <p className="workflow-error">A saved generation is awaiting recovery. Resume its run to keep the same provider request.</p>}
      {node.type === 'text-to-motion' && node.status === 'completed' && revision?.outputs.some(output => output.type === 'motion') && <button className="button secondary" disabled={editingLocked} onClick={() => { try { const preview = previewWorkflowMotion(studio.get().project, node.id); studio.patch({ preview, time: 0, playing: true, loop: true }); onClose(); } catch (error) { setError((error as Error).message); } }}>Preview on humanoid</button>}
      {node.type === 'ai-generation' && capabilities && !capabilities.fal && <p className="inline-error">Configure fal on the server to generate video.</p>}
      {node.type === 'text-to-motion' && node.status !== 'completed' && node.config.model === 'fal-ai/hunyuan-motion' && capabilities && !capabilities.hunyuanMotion && <p className="inline-error">Choose an existing clip or configure Hunyuan Motion on the server.</p>}
      {node.error && <p role="alert" className="inline-error">{node.error.message} {node.error.remediation}</p>}
      {revision?.outputs.map(output => output.type === 'comparison' ? <div className="workflow-comparison" key={output.portId}>{output.referenceAssetId && <figure><figcaption>Reference</figcaption><WorkflowVideo src={assetUrl(output.referenceAssetId)} /></figure>}{output.outputAssetIds.map(id => <figure key={id}><figcaption>Generated result</figcaption><WorkflowVideo src={assetUrl(id)} /><button className="button secondary" disabled={editingLocked} onClick={() => { if (change(graph => updateWorkflowNode(graph, node.id, { selectedAssetId: id }))) void run(node.id); }}>{output.selectedAssetId === id ? 'Selected result' : 'Select result'}</button></figure>)}</div> : null)}
      {node.revisions.length > 0 && <details className="workflow-history"><summary>{node.revisions.length} saved revision{node.revisions.length === 1 ? '' : 's'}</summary>{[...node.revisions].reverse().map(revision => <article key={revision.id}><p>{new Date(revision.createdAt).toLocaleString()}</p>{'prompt' in revision.config && <p>{revision.config.prompt}</p>}{revision.outputs.map(output => output.type === 'reference-video' || output.type === 'generated-video' ? <div className="workflow-history-media" key={output.portId}><WorkflowVideo preload="none" src={assetUrl(output.assetId)} /><a className="icon-button workflow-media-download" href={assetUrl(output.assetId, true)} download aria-label="Download MP4" title="Download MP4"><Download size={16} aria-hidden="true" /></a></div> : output.type === 'generation-metadata' ? <p key={output.portId}>{String(output.metadata.model)} · {output.metadata.costUsd !== null ? `$${output.metadata.costUsd}` : 'Cost unavailable'}</p> : null)}</article>)}</details>}
    </aside>}
    </div>
  </section>;
}
