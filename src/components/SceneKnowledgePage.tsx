import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConnectionLineType, Background, BackgroundVariant, Controls, Handle, MiniMap, Panel, Position, ReactFlow, applyNodeChanges, applyEdgeChanges, type Edge, type EdgeChange, type Node, type NodeProps, type NodeChange, type ReactFlowInstance } from '@xyflow/react';
import { ArrowRight, Box, Check, Film, Image as ImageIcon, Layers3, Lightbulb, Plus, RefreshCw, Save, Sparkles, Trash2, Type, WandSparkles } from 'lucide-react';
import { PerspectiveCamera } from 'three';
import { assetUrl } from '../core/api';
import { environmentCost, environmentSourceIds, type EnvironmentRequest } from '../core/environment';
import { directorSession, useDirector } from '../core/directorSession';
import { canConditionScene, canConnectSceneInput, sceneNodeKinds, sceneGraph, sceneInputs, compileScenePrompt, sceneAnalysisSignature, sceneConditioningIds, sceneEnvironmentRequest, sceneGenerationPending, sceneKnowledgeSignature, type SceneKnowledge, type SceneSource, type SceneNodeKind } from '../core/sceneKnowledge';
import { sceneKnowledgeSession, useSceneKnowledge } from '../core/sceneKnowledgeSession';
import SceneGenerationProgress from './SceneGenerationProgress';
import { saveCurrentProject } from '../core/projectSession';
import { makeCamera } from '../core/project';
import { projectPreview } from '../core/projectPreview';
import { sceneSignature } from '../core/proposals';
import { studio, useStudioFields } from '../core/store';
import { worldRequestPreview } from '../core/worldRequest';
import { applyCameraLens } from '../scene/cameraOptics';
import { registerDirectorWorkspaceCapture, renderDirectorSnapshot, type DirectorCaptureScene, type DirectorFrame } from '../scene/directorCapture';
import { SHOT_ASPECT, SHOT_FOV } from '../scene/shotCamera';
import DirectorPanel from './DirectorPanel';
import '@xyflow/react/dist/style.css';
import './scene-knowledge.css';

type NodeKind = 'source' | SceneNodeKind;
type KnowledgeNode = Node<{ kind: NodeKind; sourceId?: string }, 'knowledge'>;
type ActiveDirectorRequest = { request: EnvironmentRequest; status: 'pending' | 'running' | 'ready' };
type KnowledgeContextValue = ReturnType<typeof useSceneKnowledge> & { name: string; environment: ReturnType<typeof useStudioFields<'project'>>['project']['environment']; onEditor: () => void; directorRequest: ActiveDirectorRequest | null };
const KnowledgeContext = createContext<KnowledgeContextValue | null>(null);
const nodeTypes = { knowledge: KnowledgeFlowNode };
const positions = { brief: { x: 0, y: 370 }, understanding: { x: 400, y: 20 }, look: { x: 400, y: 600 }, request: { x: 870, y: 80 }, world: { x: 1350, y: 80 } };
const nodeCommands: { kind: SceneNodeKind; label: string; description: string; icon: ReactNode }[] = [
  { kind: 'brief', label: 'Scene description', description: 'Write the scene you want', icon: <Type size={16} /> },
  { kind: 'understanding', label: 'Scene understanding', description: 'Analyze and preserve reference details', icon: <Sparkles size={16} /> },
  { kind: 'look', label: 'Appearance direction', description: 'Theme, lighting and palette', icon: <Lightbulb size={16} /> },
  { kind: 'request', label: 'World Labs request', description: 'Preview the prompt and generate a world', icon: <WandSparkles size={16} /> },
  { kind: 'world', label: 'Generated scene', description: 'Explore the result in Scene Editor', icon: <Box size={16} /> },
];
const roleLabels = { composition: 'Composition view', product: 'Product identity', style: 'Style reference' };

function useKnowledgeContext() {
  const value = useContext(KnowledgeContext);
  if (!value) throw new Error('Scene knowledge nodes need their workspace.');
  return value;
}
function makeNodes(knowledge: SceneKnowledge): KnowledgeNode[] {
  const graph = sceneGraph(knowledge);
  const nodes: KnowledgeNode[] = knowledge.sources.filter(source => graph.nodes.includes(`source-${source.id}`)).map((source, index) => ({ id: `source-${source.id}`, type: 'knowledge', data: { kind: 'source', sourceId: source.id }, position: knowledge.layout[`source-${source.id}`] ?? { x: 0, y: index * 530 }, dragHandle: '.knowledge-node-heading' }));
  for (const kind of sceneNodeKinds) if (graph.nodes.includes(kind)) nodes.push({ id: kind, type: 'knowledge', data: { kind }, position: knowledge.layout[kind] ?? positions[kind], dragHandle: '.knowledge-node-heading' });
  return nodes;
}
function makeEdges(knowledge: SceneKnowledge): Edge[] {
  return sceneGraph(knowledge).edges.map(({ source, target }) => {
    const reference = knowledge.sources.find(value => `source-${value.id}` === source);
    const conditioning = target === 'request' && !!reference && canConditionScene(reference);
    const label = reference ? target === 'request' ? reference.id === knowledge.anchorSourceId ? 'Composition anchor' : 'World view' : roleLabels[reference.role] : source === 'brief' ? 'Description' : source === 'look' ? 'Appearance' : source === 'understanding' ? 'Scene knowledge' : 'Saved generation';
    return { id: `${source}-${target}`, source, target, label, type: 'smoothstep', style: { stroke: conditioning ? 'var(--accent)' : 'var(--faint)', ...(conditioning ? {} : { strokeDasharray: '4 4' }) }, ariaLabel: `${label} connector`, reconnectable: false };
  });
}
function NodeFrame({ title, icon, kind, children, input = true, output = true, count, action, disabled = false }: { title: string; icon: ReactNode; kind: NodeKind; children: ReactNode; input?: boolean; output?: boolean; count?: string; action?: ReactNode; disabled?: boolean }) {
  return <section className={`knowledge-node ${kind}${disabled ? ' disabled' : ''}`} aria-label={title}>
    {input && <Handle type="target" position={Position.Left} aria-label={`${title} input`} />}
    <header className="knowledge-node-heading">{icon}<h2>{title}</h2>{count && <span className="knowledge-node-count">{count}</span>}{action ?? <button className="icon-button nodrag" aria-label={`Remove ${title}`} title="Remove node" onClick={() => sceneKnowledgeSession.removeNode(kind)}><Trash2 size={13} /></button>}</header>
    <div className="knowledge-node-content nodrag nowheel">{children}</div>
    {output && <Handle type="source" position={Position.Right} aria-label={`${title} output`} />}
  </section>;
}
function AddMedia({ position, onAdded }: { position?: { x: number; y: number }; onAdded?: () => void }) {
  const { busy } = useKnowledgeContext();
  return <label className="knowledge-add"><ImageIcon size={16} />Photos or video<input type="file" aria-label="Add scene photos or video" accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm" multiple disabled={busy !== null} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) { void sceneKnowledgeSession.addSources(files, position); onAdded?.(); } }} /></label>;
}
function SourceNode({ source }: { source: SceneSource }) {
  const { knowledge, busy } = useKnowledgeContext();
  const [label, setLabel] = useState(source.label);
  useEffect(() => { setLabel(source.label); }, [source.label]);
  const anchor = source.id === knowledge.anchorSourceId;
  return <NodeFrame title={source.kind === 'video' ? 'Video reference' : 'Image reference'} icon={source.kind === 'video' ? <Film size={15} /> : <ImageIcon size={15} />} kind="source" input={false} disabled={!source.enabled} action={<button className="icon-button nodrag" aria-label={`Remove ${source.label}`} title="Remove reference" disabled={busy === 'upload'} onClick={() => sceneKnowledgeSession.removeSource(source.id)}><Trash2 size={13} /></button>}>
    {source.kind === 'video' ? <video className="knowledge-media" aria-label={source.label} src={assetUrl(source.assetId)} controls preload="metadata" playsInline /> : <img className="knowledge-media" src={assetUrl(source.assetId)} alt={source.label} draggable={false} />}
    <label className="knowledge-label">Reference name<input aria-label={`Reference name for ${source.label}`} value={label} maxLength={255} onChange={event => setLabel(event.target.value)} onBlur={() => { const name = label.trim(); if (name) sceneKnowledgeSession.updateSource(source.id, { label: name }); setLabel(name || source.label); }} /></label>
    <label className="knowledge-label">Use this reference for<select aria-label={`Reference purpose for ${source.label}`} value={source.role} onChange={event => sceneKnowledgeSession.updateSource(source.id, { role: event.target.value as SceneSource['role'] })}>{Object.entries(roleLabels).map(([role, label]) => <option key={role} value={role}>{label}</option>)}</select></label>
    <label className="knowledge-check"><input type="checkbox" checked={source.enabled} onChange={event => sceneKnowledgeSession.updateSource(source.id, { enabled: event.target.checked })} />Include this reference</label>
    {source.role === 'composition' ? <><label className="knowledge-check"><input type="radio" name="composition-anchor" aria-label={`Use ${source.label} as composition anchor`} checked={anchor} disabled={!canConditionScene(source)} onChange={() => sceneKnowledgeSession.update({ anchorSourceId: source.id })} /><span>Composition anchor<small>First image submitted to World Labs.</small></span></label><p className="knowledge-help">Composition views must show the same physical scene. These images condition the generated world.</p></> : <p className="knowledge-help">Used by Director to describe {source.role === 'product' ? 'the product’s identity' : 'the desired appearance'}. This image is not submitted as a view of the physical scene.</p>}
    {source.kind === 'video' && <><p className="knowledge-help">Choose sampled frames. World Labs receives the selected images; the original video stays here as a reference.</p><div className="knowledge-frame-list">{source.frames?.map((frame, index) => <div className="knowledge-frame" key={`${frame.assetId}-${index}`}><img src={assetUrl(frame.assetId)} alt={`${source.label}, ${frame.time.toFixed(1)} seconds`} draggable={false} /><label className="knowledge-check"><input type="checkbox" aria-label={`Include frame ${frame.time.toFixed(1)} seconds from ${source.label}`} checked={frame.enabled} onChange={event => sceneKnowledgeSession.updateSource(source.id, { frames: source.frames?.map((value, frameIndex) => frameIndex === index ? { ...value, enabled: event.target.checked } : value) })} />{frame.time.toFixed(1)}s</label></div>)}</div></>}
  </NodeFrame>;
}
function DescriptionNode() {
  const { knowledge, busy, error } = useKnowledgeContext();
  return <NodeFrame title="Scene description" icon={<Type size={15} />} kind="brief" input={false}>
    <label className="knowledge-label">Describe the scene you want<textarea aria-label="Scene description" value={knowledge.brief} maxLength={2000} rows={5} placeholder="Describe the product, setting and details to preserve…" onChange={event => sceneKnowledgeSession.update({ brief: event.target.value })} /></label>
    <button className="button secondary" disabled={busy !== null || !knowledge.brief.trim()} onClick={() => void sceneKnowledgeSession.optimizeDescription()}><Sparkles size={14} />{busy === 'optimize' ? 'Optimizing prompt…' : 'Optimize prompt'}</button>
    {knowledge.promptOverride.trim() && <p className="knowledge-help">A final prompt override is active. Choose Use compiled prompt in World Labs request to use this description.</p>}
    {error && <p className="knowledge-error">{error}</p>}
  </NodeFrame>;
}
function UnderstandingNode() {
  const { knowledge, busy } = useKnowledgeContext();
  const stale = !!knowledge.analysisSignature && knowledge.analysisSignature !== sceneAnalysisSignature(knowledge);
  return <NodeFrame title="Scene understanding" icon={<Sparkles size={15} />} kind="understanding" count={`${knowledge.facts.length} facts`}>
    <p className="knowledge-help">Connect references and a description to analyze them. Correct the interpretation and lock the details to preserve.</p>
    {stale && <p className="knowledge-help accent">Scene inputs changed. Analyze again to update the understanding.</p>}
    <button className="button secondary" disabled={busy !== null || !sceneInputs(knowledge, 'understanding').sources.some(source => source.enabled && (source.kind === 'image' || source.frames?.some(frame => frame.enabled)))} onClick={() => void sceneKnowledgeSession.analyze()}><Sparkles size={14} />{busy === 'analyze' ? 'Analyzing references…' : knowledge.facts.length ? 'Analyze again' : 'Analyze references'}</button>
    <div className="knowledge-facts">{knowledge.facts.map((fact, index) => <div key={fact.id} className="knowledge-fact"><label className="knowledge-label">Detail {index + 1}<textarea aria-label={`Scene detail ${index + 1}`} value={fact.text} maxLength={500} rows={2} onChange={event => sceneKnowledgeSession.updateFact(fact.id, { text: event.target.value })} /></label><div className="knowledge-fact-actions"><select aria-label={`Certainty for scene detail ${index + 1}`} value={fact.certainty} onChange={event => sceneKnowledgeSession.updateFact(fact.id, { certainty: event.target.value as typeof fact.certainty })}><option value="observed">Observed</option><option value="inferred">Inferred</option><option value="unknown">Uncertain</option></select><label className="knowledge-check"><input type="checkbox" checked={fact.locked} onChange={event => sceneKnowledgeSession.updateFact(fact.id, { locked: event.target.checked })} />Preserve</label><button className="icon-button" aria-label={`Remove scene detail ${index + 1}`} onClick={() => sceneKnowledgeSession.removeFact(fact.id)}><Trash2 size={13} /></button></div><details className="knowledge-evidence"><summary>{fact.sourceIds.length ? `${fact.sourceIds.length} supporting reference${fact.sourceIds.length === 1 ? '' : 's'}` : 'Link supporting references'}</summary><div>{knowledge.sources.map(source => <label key={source.id} className="knowledge-check"><input type="checkbox" checked={fact.sourceIds.includes(source.id)} onChange={event => sceneKnowledgeSession.updateFact(fact.id, { sourceIds: event.target.checked ? [...fact.sourceIds, source.id] : fact.sourceIds.filter(id => id !== source.id) })} />{source.label}</label>)}</div></details></div>)}</div>
    {!knowledge.facts.length && <p className="knowledge-help">Your products, materials and object relationships will appear here with their supporting references.</p>}
    <button className="button secondary" disabled={knowledge.facts.length >= 32} onClick={() => sceneKnowledgeSession.addFact()}><Plus size={14} />Add a detail</button>
  </NodeFrame>;
}
function DirectorRequestPreview({ value }: { value: ActiveDirectorRequest }) {
  const images = environmentSourceIds(value.request), cost = environmentCost(value.request.quality, images.length);
  return <div className="knowledge-director-request" role="region" aria-label="Active Director World Labs request">
    <p className="knowledge-status" role="status"><Sparkles size={14} /><strong>Director is preparing this scene</strong></p>
    <p className="knowledge-help">{value.status === 'ready' ? 'Generation is ready to apply.' : value.status === 'pending' ? 'Director has planned this request.' : 'This saved request is being generated.'} Edits to your draft below are used for the next generation.</p>
    <label className="knowledge-label">Director prompt<textarea aria-label="Director World Labs prompt" value={value.request.prompt} rows={5} readOnly /></label>
    {!value.request.prompt.trim() && <p className="knowledge-help">No text prompt. The submitted reference images guide this generation.</p>}
    <div className="knowledge-label"><span>{images.length} Director conditioning image{images.length === 1 ? '' : 's'} · in submission order</span><div className="knowledge-request-images">{images.map((id, index) => <img key={id} src={assetUrl(id)} alt={`Director generation image ${index + 1}`} draggable={false} />)}</div>{!images.length && <p className="knowledge-help">Text-only Director generation.</p>}</div>
    <div className="knowledge-model"><span>{cost.model}</span><strong>${cost.usd.toFixed(2)} / generation</strong></div>
    <details className="knowledge-disclosure"><summary>Inspect Director provider request</summary><div><p className="knowledge-help">Asset IDs represent the image bytes submitted for this request.</p><pre>{JSON.stringify(worldRequestPreview(value.request), null, 2)}</pre></div></details>
  </div>;
}
function RequestNode() {
  const { knowledge, busy, error, status, name, directorRequest } = useKnowledgeContext();
  const conditioning = sceneConditioningIds(knowledge), cost = environmentCost(knowledge.quality, conditioning.length);
  const connectedKnowledge = sceneInputs(knowledge, 'request');
  const unusedSemantic = connectedKnowledge.sources.filter(source => source.enabled && source.role !== 'composition' && !connectedKnowledge.facts.some(fact => fact.text.trim() && fact.sourceIds.includes(source.id)));
  let request: ReturnType<typeof sceneEnvironmentRequest> | undefined, validationError = '';
  try {
    if (conditioning.length > 8) throw new Error('Choose up to eight conditioning images. Disable some composition references or sampled frames.');
    if (compileScenePrompt(knowledge).length > 4000) throw new Error('The compiled prompt exceeds 4,000 characters. Shorten the description or scene details.');
    request = sceneEnvironmentRequest(knowledge, name);
  } catch (value) { validationError = value instanceof Error ? value.message : 'Check the scene inputs.'; }
  const run = knowledge.run;
  const pendingApply = run?.job?.status === 'completed' && !run.applied;
  const recovery = run?.job?.status === 'failed' && sceneGenerationPending(run);
  const resume = run && (sceneGenerationPending(run) || pendingApply);
  return <NodeFrame title="World Labs request" icon={<WandSparkles size={15} />} kind="request">
    {directorRequest && <DirectorRequestPreview value={directorRequest} />}
    <label className="knowledge-label">{directorRequest ? 'Draft prompt for the next generation' : 'Final prompt'}<textarea className="knowledge-prompt" aria-label="World Labs final prompt" value={compileScenePrompt(knowledge)} rows={9} maxLength={4000} onChange={event => sceneKnowledgeSession.update({ promptOverride: event.target.value })} /></label>
    {knowledge.promptOverride.trim() ? <><p className="knowledge-help">This edited prompt is the text that will be submitted. Upstream text changes apply when you return to the compiled prompt.</p><button className="button secondary" onClick={() => sceneKnowledgeSession.update({ promptOverride: '' })}><RefreshCw size={13} />Use compiled prompt</button></> : <p className="knowledge-help">Compiled from your description, scene details and appearance direction. Edit here to override it.</p>}
    <div className="knowledge-label"><span>{conditioning.length} conditioning image{conditioning.length === 1 ? '' : 's'} · in submission order</span><div className="knowledge-request-images">{conditioning.map((id, index) => <img key={id} src={assetUrl(id)} alt={`World Labs conditioning image ${index + 1}`} title={`Image ${index + 1}${index === 0 ? ' · composition anchor' : ''}`} draggable={false} />)}</div>{!conditioning.length && <p className="knowledge-help">Text-only generation. Add a composition reference to preserve the pictured layout.</p>}</div>
    <label className="knowledge-label">Quality<select aria-label="World Labs quality" value={knowledge.quality} onChange={event => sceneKnowledgeSession.update({ quality: event.target.value as SceneKnowledge['quality'] })}><option value="standard">Standard</option><option value="draft">Draft</option></select></label>
    <div className="knowledge-model"><span>{cost.model}</span><strong>${cost.usd.toFixed(2)} / generation</strong></div>
    {!knowledge.promptOverride.trim() && unusedSemantic.length > 0 && <p className="knowledge-help" role="status">{unusedSemantic.map(source => source.label).join(', ')}: no scene details have been extracted yet. Analyze these references or describe their features in the final prompt. Their images are not submitted to World Labs.</p>}
    <details className="knowledge-disclosure"><summary>Inspect provider request</summary><div><p className="knowledge-help">This is the provider payload. Asset IDs represent the uploaded image bytes.</p><pre>{request ? JSON.stringify(worldRequestPreview(request), null, 2) : 'Fix the input issues below to preview the request.'}</pre></div></details>
    {validationError && <p className={knowledge.sources.length || knowledge.brief.trim() || knowledge.promptOverride.trim() ? 'knowledge-error' : 'knowledge-help'} role={knowledge.sources.length || knowledge.brief.trim() || knowledge.promptOverride.trim() ? 'alert' : 'status'}>{validationError}</p>}
    {error && <p className="knowledge-error" role="alert">{error}</p>}
    {run?.job ? <SceneGenerationProgress key={run.id} job={run.job} /> : status && <p className="knowledge-status" role="status">{busy ? <RefreshCw size={14} /> : <Check size={14} />}{status}</p>}
    {resume ? <button className="button secondary" disabled={busy !== null} onClick={() => void sceneKnowledgeSession.refresh()}><RefreshCw size={14} />{busy === 'generate' ? 'Checking generation…' : pendingApply ? 'Apply generated scene' : recovery ? 'Check saved generation' : 'Check generation progress'}</button> : <button className="button primary" disabled={busy !== null || !request || !!directorRequest} onClick={() => void sceneKnowledgeSession.generate()}><WandSparkles size={14} />Generate scene</button>}
    <p className="knowledge-help">Generate saves these inputs. Later edits are used for the next generation.</p>
  </NodeFrame>;
}
function WorldNode() {
  const { knowledge, environment, onEditor, directorRequest } = useKnowledgeContext();
  const connected = !knowledge.graph || knowledge.graph.edges.some(edge => edge.source === 'request' && edge.target === 'world');
  const run = connected ? knowledge.run : undefined, result = connected ? run ? run.job?.environment : environment : undefined;
  const changed = !!run && run.signature !== sceneKnowledgeSignature(knowledge);
  return <NodeFrame title="Generated scene" icon={<Box size={15} />} kind="world" output={false}>
    {!connected && <p className="knowledge-help">Connect World Labs request to view its saved result.</p>}
    {directorRequest && <p className="knowledge-help" role="status">{result ? 'Previous result · Director preparing replacement' : 'Director is preparing the generated scene.'}</p>}
    {result?.thumbnailAssetId ? <img className="knowledge-media" src={assetUrl(result.thumbnailAssetId)} alt={result.name} draggable={false} /> : <div className="knowledge-result-placeholder"><Box size={27} /><p className="knowledge-help">{run?.job?.status === 'failed' ? 'Scene generation failed. Your references and request are saved.' : run ? 'Your generated world will appear here.' : 'Generate one world, then explore and record in the editor.'}</p></div>}
    {result && <p className="knowledge-help"><strong>{result.name}</strong></p>}
    {changed && <p className="knowledge-help accent">Draft changed. This result belongs to the saved generation request.</p>}
    {run?.job?.error && <p className="knowledge-error" role="alert">{run.job.error}</p>}
    <button className="button primary" disabled={!result || run?.job?.status === 'completed' && !run.applied} onClick={onEditor}>Open in Scene Editor<ArrowRight size={14} /></button>
    {run && <details className="knowledge-disclosure"><summary>Saved generation inputs</summary><div><p className="knowledge-help">{run.job?.status ?? 'Request saved'}{run.job?.createdAt ? ` · ${new Date(run.job.createdAt).toLocaleString()}` : ''}</p><pre>{run.request.prompt}</pre><div className="knowledge-request-images">{environmentSourceIds(run.request).map((id, index) => <img key={id} src={assetUrl(id)} alt={`Saved generation image ${index + 1}`} draggable={false} />)}</div><pre>{JSON.stringify(worldRequestPreview(run.request), null, 2)}</pre></div></details>}
  </NodeFrame>;
}
function KnowledgeFlowNode({ data }: NodeProps<KnowledgeNode>) {
  const { knowledge } = useKnowledgeContext();
  if (data.kind === 'source') { const source = knowledge.sources.find(source => source.id === data.sourceId); return source ? <SourceNode source={source} /> : null; }
  if (data.kind === 'brief') return <DescriptionNode />;
  if (data.kind === 'understanding') return <UnderstandingNode />;
  if (data.kind === 'look') return <NodeFrame title="Appearance direction" icon={<Lightbulb size={15} />} kind="look" input={false}>{(['theme', 'lighting', 'palette'] as const).map(key => <label key={key} className="knowledge-label">{key[0].toUpperCase()}{key.slice(1)}<textarea aria-label={`Scene ${key}`} value={knowledge.look[key]} maxLength={500} rows={2} placeholder={key === 'theme' ? 'Warm, familiar café…' : key === 'lighting' ? 'Soft window light from the left…' : 'Natural wood, warm cream…'} onChange={event => sceneKnowledgeSession.update({ look: { ...knowledge.look, [key]: event.target.value } })} /></label>)}<label className="knowledge-check"><input type="checkbox" checked={knowledge.preserve.product} onChange={event => sceneKnowledgeSession.update({ preserve: { ...knowledge.preserve, product: event.target.checked } })} />Preserve product identity</label><label className="knowledge-check"><input type="checkbox" checked={knowledge.preserve.composition} onChange={event => sceneKnowledgeSession.update({ preserve: { ...knowledge.preserve, composition: event.target.checked } })} />Preserve scene composition</label><p className="knowledge-help">Theme and lighting guide the world’s appearance. Camera framing and movement are edited in Scene Editor.</p></NodeFrame>;
  if (data.kind === 'request') return <RequestNode />;
  return <WorldNode />;
}

export default function SceneKnowledgePage({ onEditor, onHome, active = true, title = 'Scene Knowledge', onBack }: { onEditor: () => void; onHome: () => void; active?: boolean; title?: string; onBack?: () => void }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => { if (!active) root.current?.querySelectorAll('video').forEach(video => video.pause()); }, [active]);
  const { project } = useStudioFields('project'), state = useSceneKnowledge();
  const director = useDirector(useMemo(() => directorSession(project.id), [project.id]));
  const directorRequest = useMemo<ActiveDirectorRequest | null>(() => {
    const execution = director.execution;
    const activeExecution = execution && (execution.status === 'running' || execution.status === 'ready') ? execution : null;
    const pending = director.proposal?.status === 'pending' && execution?.proposal.id !== director.proposal.id ? director.proposal : null;
    const proposal = activeExecution?.proposal ?? pending;
    const action = proposal?.actions.find(action => action.kind === 'generate_environment');
    if (!action || action.kind !== 'generate_environment') return null;
    const { kind: _kind, ...request } = action;
    const status: ActiveDirectorRequest['status'] = activeExecution ? activeExecution.status === 'ready' ? 'ready' : 'running' : 'pending';
    return { request, status };
  }, [director.execution, director.proposal]);
  const [directorOpen, setDirectorOpen] = useState(false), [nodes, setNodes] = useState<KnowledgeNode[]>(() => makeNodes(state.knowledge));
  const [flow, setFlow] = useState<ReactFlowInstance<KnowledgeNode> | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false), [search, setSearch] = useState('');
  const graph = sceneGraph(state.knowledge);
  const commands = nodeCommands.filter(command => `${command.label} ${command.description}`.toLowerCase().includes(search.toLowerCase()));
  const insertionPoint = () => {
    const canvas = root.current?.querySelector('.knowledge-canvas')?.getBoundingClientRect();
    const point = canvas && flow ? flow.screenToFlowPosition({ x: canvas.left + canvas.width / 2 - 150, y: canvas.top + canvas.height / 2 - 150 }) : { x: 0, y: 0 };
    while (nodes.some(node => Math.abs(node.position.x - point.x) < 360 && Math.abs(node.position.y - point.y) < 400)) point.x += 400;
    return point;
  };
  function addNode(kind: SceneNodeKind) {
    if (graph.nodes.includes(kind)) {
      const node = nodes.find(node => node.id === kind);
      if (node) void flow?.fitView({ nodes: [node], padding: .3, maxZoom: 1 });
    } else {
      const point = insertionPoint();
      sceneKnowledgeSession.addNode(kind, point);
      void flow?.setCenter(point.x + 150, point.y + 150, { zoom: .85 });
    }
    setCommandsOpen(false); setSearch('');
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!root.current?.contains(event.target as globalThis.Node) && (event.target !== document.body || document.querySelectorAll('.workflow-splat-workspace:not([hidden])').length > 1)) return;
      const typing = event.target instanceof HTMLElement && !!event.target.closest('input, textarea, select, [contenteditable="true"]');
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' || !typing && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault(); setSearch(''); setCommandsOpen(open => !open);
      }
      if (event.key === 'Escape') setCommandsOpen(false);
    };
    if (active) window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [active]);
  const [saving, setSaving] = useState(false), [saveError, setSaveError] = useState(''), [savedProject, setSavedProject] = useState<typeof project | null>(null);
  useEffect(() => {
    if (!active) return;
    let disposed = false, cached: { key: string; frame: DirectorFrame } | undefined;
    const key = (scene: DirectorCaptureScene) => `${sceneSignature(scene.project)}:${scene.time}`;
    const view = () => {
      const current = studio.get(), shot = projectPreview(current.project, current.time).camera ?? makeCamera();
      const camera = new PerspectiveCamera(SHOT_FOV, SHOT_ASPECT);
      applyCameraLens(camera, shot.lens, SHOT_FOV);
      return { view: { position: shot.position, rotation: shot.rotation, fov: camera.fov }, lens: shot.lens };
    };
    const unregister = registerDirectorWorkspaceCapture({
      view,
      prepare: async () => {
        const current = studio.get(), snapshot = { project: structuredClone(current.project), time: current.time }, signature = key(snapshot);
        if (cached?.key === signature) return;
        const frame = await renderDirectorSnapshot(snapshot, view());
        if (disposed || key(studio.get()) !== signature) throw new Error('The scene changed while preparing the Director view. Try again.');
        cached = { key: signature, frame };
      },
      capture: scene => {
        if (!cached || cached.key !== key(scene ?? studio.get())) throw new Error('Prepare the current scene before capturing the Director view.');
        return cached.frame;
      },
    });
    return () => { disposed = true; unregister(); };
  }, [active]);
  async function save(goHome = false) {
    if (saving) return;
    setSaving(true); setSaveError('');
    try { await saveCurrentProject(); setSavedProject(studio.get().project); if (goHome) onHome(); }
    catch (error) { setSaveError(`Could not save. ${(error as Error).message}`); }
    finally { setSaving(false); }
  }
  useEffect(() => { setNodes(makeNodes(state.knowledge)); }, [state.knowledge, project.id]);
  const [edges, setEdges] = useState<Edge[]>(() => makeEdges(state.knowledge));
  useEffect(() => { setEdges(current => makeEdges(state.knowledge).map(edge => ({ ...edge, selected: current.find(value => value.id === edge.id)?.selected }))); }, [state.knowledge, project.id]);
  const changeEdges = (changes: EdgeChange[]) => setEdges(current => applyEdgeChanges(changes, current));
  const context = useMemo(() => ({ ...state, name: project.name, environment: project.environment, onEditor, directorRequest }), [state, project.name, project.environment, onEditor, directorRequest]);
  const changeNodes = (changes: NodeChange<KnowledgeNode>[]) => setNodes(current => applyNodeChanges(changes, current));
  return <main ref={root} tabIndex={-1} className="knowledge-page" aria-label={`${title} workspace`} onPointerDownCapture={event => { if (!(event.target as HTMLElement).closest('input, textarea, select, button, [contenteditable="true"]')) root.current?.focus({ preventScroll: true }); }} onKeyDown={event => {
    if (!active || !['Delete', 'Backspace'].includes(event.key) || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    void flow?.deleteElements({ nodes: nodes.filter(node => node.selected), edges: edges.filter(edge => edge.selected) });
  }}>
    <header className="knowledge-header"><button className="brand" disabled={saving} onClick={() => void save(true)} aria-label={onBack ? 'Save and return to workflows' : 'Save and return to projects'}>Immersive</button><nav className="knowledge-workspaces" aria-label="Scene workspace"><button aria-current="page"><Layers3 size={14} />{title}</button>{onBack && <button onClick={onBack}>Back to Workflows</button>}<button onClick={onEditor}><Box size={14} />Scene Editor</button></nav><div className="knowledge-project"><strong>{project.name}</strong><span role={saveError ? 'alert' : 'status'} className={saveError ? 'knowledge-error' : undefined}>{saveError || (saving ? 'Saving…' : savedProject === project ? 'Saved' : 'Browser draft')}</span></div><button className="icon-button knowledge-save" aria-label="Save project" title="Save project" disabled={saving} onClick={() => void save()}>{savedProject === project ? <Check size={16} /> : <Save size={16} />}</button><button className="button secondary" aria-pressed={directorOpen} onClick={() => setDirectorOpen(open => !open)}><Sparkles size={14} />Director</button></header>
    <div className={`knowledge-body${directorOpen ? ' has-director' : ''}`}><KnowledgeContext.Provider value={context}><div className="knowledge-canvas"><ReactFlow<KnowledgeNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={setFlow} onNodesChange={changeNodes} onEdgesChange={changeEdges} onNodeDragStop={(_event, node) => sceneKnowledgeSession.moveNode(node.id, node.position)} onNodesDelete={deleted => deleted.forEach(node => sceneKnowledgeSession.removeNode(node.id))} onEdgesDelete={deleted => deleted.forEach(edge => sceneKnowledgeSession.disconnect(edge.source, edge.target))} onEdgeDoubleClick={(_event, edge) => sceneKnowledgeSession.disconnect(edge.source, edge.target)} onConnect={connection => sceneKnowledgeSession.connect(connection.source, connection.target)} connectionLineType={ConnectionLineType.Straight} isValidConnection={connection => canConnectSceneInput(state.knowledge, connection.source, connection.target)} onPaneClick={() => setCommandsOpen(false)} edgesReconnectable={false} deleteKeyCode={null} fitView fitViewOptions={{ padding: .12, minZoom: .5, maxZoom: .85 }} minZoom={.2} maxZoom={1.5} proOptions={{ hideAttribution: false }}><Background variant={BackgroundVariant.Dots} color="var(--line)" gap={22} size={1} /><Controls showInteractive={false} />{nodes.length > 0 && <MiniMap nodeColor="var(--line)" maskColor="color-mix(in oklch, var(--bg) 65%, transparent)" pannable zoomable />}<Panel position="top-left"><button className="button secondary knowledge-add-command" aria-expanded={commandsOpen} aria-keyshortcuts="Control+k Meta+k Shift+a" onClick={() => { setSearch(''); setCommandsOpen(open => !open); }}><Plus size={16} />Add node<kbd>⌘ / Ctrl K</kbd></button>{commandsOpen && <div className="knowledge-commands" role="region" aria-label="Add a scene node"><input autoFocus aria-label="Search nodes" placeholder="Search nodes…" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && commands[0]) { event.preventDefault(); addNode(commands[0].kind); } }} />{(!search || /photo|video|image|reference|media/.test(search.toLowerCase())) && <AddMedia position={insertionPoint()} onAdded={() => setCommandsOpen(false)} />}{commands.map(command => <button key={command.kind} onClick={() => addNode(command.kind)}>{command.icon}<span><strong>{command.label}</strong><small>{command.description}</small></span>{graph.nodes.includes(command.kind) && <small>Find</small>}</button>)}{commands.length === 0 && search && !/photo|video|image|reference|media/.test(search.toLowerCase()) && <p className="knowledge-help">No matching nodes.</p>}</div>}</Panel>{nodes.length === 0 && !commandsOpen && <div className="knowledge-empty"><Plus size={22} /><p>Add your first node</p><span>Use Add node or press ⌘ / Ctrl K</span></div>}<Panel position="bottom-center"><div className="knowledge-canvas-hint">{!graph.nodes.includes('request') && state.error ? <span role="alert" className="knowledge-error">{state.error}</span> : !graph.nodes.includes('request') && state.status ? <span role="status">{state.status}</span> : 'Drag between connectors to link inputs · Select and Delete to remove · Double-click a connection to unlink'}</div></Panel></ReactFlow></div></KnowledgeContext.Provider><DirectorPanel open={directorOpen} active={active} onOpen={() => setDirectorOpen(true)} onClose={() => setDirectorOpen(false)} /></div>
  </main>;
}
