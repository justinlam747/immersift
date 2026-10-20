import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Box } from 'lucide-react';
import { api, assetUrl, ApiError, type Capabilities } from '../core/api';
import { objectFromSpec } from '../core/proposals';
import { saveCurrentProject } from '../core/projectSession';
import { studio, useStudioFields } from '../core/store';
import { uid, type Vec3 } from '../core/project';
import { objectDimensions, objectJobInputSchema, type ObjectJob, type ObjectJobInput } from '../core/objectGeneration';
import ObjectModelPreview from './ObjectModelPreview';
import ProgressStatus from './ProgressStatus';

export default function ObjectGenerationPanel({ previewTarget }: { previewTarget: HTMLDivElement | null }) {
  const { project, exporting, phoneControl } = useStudioFields('project', 'exporting', 'phoneControl');
  const [mode, setMode] = useState<'image' | 'text'>('image'), [prompt, setPrompt] = useState('');
  const [jobs, setJobs] = useState<ObjectJob[]>([]), [selected, setSelected] = useState('');
  const [capabilities, setCapabilities] = useState<Capabilities>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [name, setName] = useState('Generated object'), [height, setHeight] = useState('1'), [size, setSize] = useState<Vec3 | null>(null);
  const mounted = useRef(true), submitting = useRef(false), upload = useRef<HTMLInputElement>(null);
  const projectId = project.id, pendingKey = `composition-object-request:${projectId}`;
  const [pending, setPending] = useState<ObjectJobInput | null>(() => {
    try { const raw = localStorage.getItem(pendingKey); return raw ? objectJobInputSchema.parse(JSON.parse(raw)) : null; } catch { return null; }
  });
  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>; mounted.current = true;
    void api.capabilities().then(value => { if (active) setCapabilities(value); }).catch(reason => { if (active) setError(reason.message); });
    async function refresh() {
      try {
        const items = await api.objectJobs(projectId);
        if (!active) return;
        setJobs(items); setSelected(value => value || items[0]?.id || '');
      } catch (reason) { if (active) setError((reason as Error).message); }
      if (active) timer = setTimeout(refresh, 2000);
    }
    void refresh();
    return () => { active = false; mounted.current = false; clearTimeout(timer); };
  }, [projectId]);
  const job = jobs.find(item => item.id === selected);
  useEffect(() => { if (job?.stage === 'concept') setPrompt(job.prompt); setName(job?.name ?? 'Generated object'); setHeight('1'); setSize(null); }, [job?.id, job?.name]);
  const blocked = busy || exporting || phoneControl || !!pending;
  async function submit(input: ObjectJobInput) {
    // Persist the exact request before sending so an uncertain response can be
    // retried with the same ID, without another provider submission.
    localStorage.setItem(pendingKey, JSON.stringify(input));
    if (mounted.current) setPending(input);
    let saved: ObjectJob;
    try { saved = await api.createObjectJob(input); } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500) { localStorage.removeItem(pendingKey); if (mounted.current) setPending(null); }
      throw reason;
    }
    localStorage.removeItem(pendingKey);
    if (mounted.current) setPending(null);
    if (!mounted.current || studio.get().project.id !== projectId) return;
    setJobs(items => [saved, ...items.filter(item => item.id !== saved.id)]); setSelected(saved.id);
  }
  async function act(action: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      if (pending) { await submit(pending); return; }
      await saveCurrentProject();
      if (mounted.current && studio.get().project.id === projectId) await action();
    } catch (reason) { if (mounted.current) setError((reason as Error).message); }
    finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }
  function concept() {
    void act(() => submit({ id: uid(), projectId, stage: 'concept', name: prompt.trim().slice(0, 120), prompt: prompt.trim() }));
  }
  function mesh() {
    if (!job?.sourceAssetId) return;
    void act(() => submit({ id: uid(), projectId, stage: 'mesh', name: name.trim() || job.name, sourceAssetId: job.sourceAssetId! }));
  }
  async function importImage(file: File) {
    await act(async () => {
      if (file.size > 30_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP under 30 MB.');
      const image = await createImageBitmap(file);
      const valid = image.width >= 64 && image.height >= 64 && image.width * image.height <= 4_194_304; image.close();
      if (!valid) throw new Error('Use at least 64 pixels per side and at most 4,194,304 pixels total.');
      const asset = await api.upload(file, 'reference');
      // Record the result for its originating project even if the panel closed.
      await submit({ id: uid(), projectId, stage: 'image', name: file.name.replace(/\.[^.]+$/, '').slice(0, 120) || 'Uploaded object', sourceAssetId: asset.id });
    });
  }
  let dimensions: Vec3 | undefined, dimensionError = '';
  if (size) { try { dimensions = objectDimensions(size, Number(height)); } catch (reason) { dimensionError = (reason as Error).message; } }
  function add() {
    if (!job?.modelAssetId || !dimensions || !name.trim()) return;
    try {
      const current = studio.get(); if (current.project.id !== projectId) return;
      const object = objectFromSpec({ kind: 'box', name: name.trim(), dimensions, modelAssetId: job.modelAssetId, referenceAssetIds: [job.sourceAssetId!] }, current.project);
      studio.spawn({ ...object, ...(current.directorPlacement ? { position: [...current.directorPlacement] as Vec3 } : {}) });
      studio.notifySceneApplied(current.project);
    } catch (reason) { setError((reason as Error).message); }
  }
  return <section className="panel-section object-generation" aria-label="Generate object">
    {previewTarget && createPortal(job?.modelAssetId ? <ObjectModelPreview key={job.id} model={{ kind: 'box', modelAssetId: job.modelAssetId }} onSize={setSize} /> : job?.sourceAssetId ? <img className="concept-image" src={assetUrl(job.sourceAssetId)} alt="Object source image" /> : <div className="objects-preview-empty"><Box size={28} /><span>Your object preview appears here</span></div>, previewTarget)}
    <label className="field-label">Start with<select aria-label="Object source" value={mode} onChange={event => setMode(event.target.value as 'image' | 'text')}><option value="image">Upload image</option><option value="text">Describe object</option></select></label>
    {mode === 'image' ? <><p className="panel-copy">PNG, JPG or WebP · one isolated object.</p><input ref={upload} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="Object image" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importImage(file); }} /><button className="button secondary" disabled={blocked} onClick={() => upload.current?.click()}>Choose image</button></> : <><label className="field-label">Object description<textarea aria-label="Object description" value={prompt} maxLength={4000} onChange={event => setPrompt(event.target.value)} placeholder="A worn leather armchair with wooden legs" /></label><button className="button secondary" disabled={blocked || !prompt.trim() || !capabilities?.gemini} onClick={concept}>Generate concept</button>{capabilities && !capabilities.gemini && <p className="panel-copy">Connect Gemini on the server to generate concepts.</p>}</>}
    {jobs.length > 0 && <label className="field-label">Recent generations<select aria-label="Recent object generations" value={selected} onChange={event => setSelected(event.target.value)}>{jobs.map(item => <option value={item.id} key={item.id}>{item.name} · {item.stage === 'mesh' ? '3D' : 'Image'} · {item.status}</option>)}</select></label>}
    {job?.status === 'running' && <ProgressStatus key={job.id} label={job.stage === 'concept' ? 'Generating concept image...' : 'Generating 3D object...'} startedAt={job.createdAt} />}
    {job?.status === 'failed' && <p role="alert" className="inline-error">{job.error}</p>}
    {job?.sourceAssetId && job.status !== 'running' && <button className="button secondary" disabled={blocked || !capabilities?.stableFast3d} onClick={mesh}>{job.stage === 'mesh' ? 'Regenerate 3D' : 'Generate 3D'}</button>}
    {capabilities && !capabilities.stableFast3d && <p className="panel-copy">Connect Stability on the server to generate 3D objects.</p>}
    {job?.modelAssetId && <><label className="field-label">Object name<input aria-label="Generated object name" value={name} maxLength={120} onChange={event => setName(event.target.value)} /></label><label className="field-label">Height (m)<input aria-label="Generated object height" type="number" min="0.05" max="20" step="0.05" value={height} onChange={event => setHeight(event.target.value)} /></label>{dimensions && <p className="panel-copy">{dimensions.map(value => value.toFixed(2)).join(' × ')} m · proportions preserved</p>}{dimensionError && <p role="alert" className="inline-error">{dimensionError}</p>}<button className="button primary" disabled={blocked || !dimensions || !name.trim() || project.objects.length >= 32} onClick={add}>Add to scene</button>{project.objects.length >= 32 && <p className="panel-copy">Remove an object to make room in this scene.</p>}</>}
    {pending && !busy && <p className="panel-copy">A saved request needs recovery.<button className="button secondary" disabled={exporting || phoneControl} onClick={() => void act(async () => {})}>Recover request</button></p>}
    {busy && job?.status !== 'running' && <ProgressStatus label="Saving request..." />}{error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
