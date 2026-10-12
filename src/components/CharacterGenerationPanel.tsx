import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UserRound } from 'lucide-react';
import { api, ApiError, assetUrl, type Capabilities } from '../core/api';
import { CHARACTER_FACE_LIMIT, CHARACTER_STAGES, characterJobInputSchema, type CharacterJob, type CharacterJobInput } from '../core/characterGeneration';
import { HUMANOID_DIMENSIONS, HUMANOID_ID, makeObject, uid, type Vec3 } from '../core/project';
import { saveCurrentProject } from '../core/projectSession';
import { studio, useStudioFields } from '../core/store';
import ObjectModelPreview from './ObjectModelPreview';
import ProgressStatus from './ProgressStatus';

export default function CharacterGenerationPanel({ previewTarget }: { previewTarget: HTMLDivElement | null }) {
  const state = useStudioFields('project', 'exporting', 'phoneControl', 'preview', 'objectId'), projectId = state.project.id, pendingKey = `composition-character-request:${projectId}`;
  const [prompt, setPrompt] = useState('A realistic adult human wearing a plain blue shirt, dark trousers and sneakers');
  const [name, setName] = useState('Tripo character'), [jobs, setJobs] = useState<CharacterJob[]>([]), [selected, setSelected] = useState('');
  const [capabilities, setCapabilities] = useState<Capabilities>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [size, setSize] = useState<Vec3 | null>(null), mounted = useRef(true), submitting = useRef(false);
  const [pending, setPending] = useState<CharacterJobInput | null>(() => {
    try { const raw = localStorage.getItem(pendingKey); return raw ? characterJobInputSchema.parse(JSON.parse(raw)) : null; } catch { return null; }
  });
  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>; mounted.current = true;
    void api.capabilities().then(value => { if (active) setCapabilities(value); }).catch(reason => { if (active) setError(reason.message); });
    async function refresh() {
      try {
        const items = await api.characterJobs(projectId);
        if (active) { setJobs(items); setSelected(value => value || items[0]?.id || ''); }
      } catch (reason) { if (active) setError((reason as Error).message); }
      if (active) timer = setTimeout(refresh, 2000);
    }
    void refresh();
    return () => { active = false; mounted.current = false; clearTimeout(timer); };
  }, [projectId]);
  const job = jobs.find(item => item.id === selected), blocked = busy || state.exporting || state.phoneControl || !!state.preview;
  const character = state.project.objects.find(object => object.id === state.objectId && object.kind === 'humanoid' && !object.hidden);
  useEffect(() => setSize(null), [job?.modelAssetId]);
  async function generate() {
    if (submitting.current || blocked) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      const input = pending ?? characterJobInputSchema.parse({ id: uid(), projectId, name, prompt });
      if (!pending) await saveCurrentProject();
      if (!mounted.current || studio.get().project.id !== projectId) return;
      localStorage.setItem(pendingKey, JSON.stringify(input)); setPending(input);
      const saved = await api.createCharacterJob(input);
      localStorage.removeItem(pendingKey);
      if (!mounted.current || studio.get().project.id !== projectId) return;
      setPending(null); setJobs(items => [saved, ...items.filter(item => item.id !== saved.id)]); setSelected(saved.id);
    } catch (reason) {
      if (reason instanceof ApiError && (reason.status < 500 || ['FAL_NOT_CONFIGURED', 'TRIPO_NOT_CONFIGURED'].includes(reason.code))) { localStorage.removeItem(pendingKey); if (mounted.current) setPending(null); }
      if (mounted.current) setError((reason as Error).message);
    } finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }
  async function resume() {
    if (submitting.current || blocked || !job?.recoverable) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      const saved = await api.resumeCharacterJob(job.id);
      if (mounted.current && studio.get().project.id === projectId) setJobs(items => items.map(item => item.id === saved.id ? saved : item));
    } catch (reason) { if (mounted.current) setError((reason as Error).message); }
    finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }
  function useCharacter(replace: boolean) {
    if (blocked || !size || !job?.modelAssetId) return;
    try {
      const current = studio.get();
      if (current.project.id !== projectId || current.exporting || current.phoneControl || current.preview) return;
      if (replace) {
        if (!current.project.objects.some(object => object.id === current.objectId && object.kind === 'humanoid' && !object.hidden)) return;
        studio.object({ modelAssetId: job.modelAssetId, name: job.name, appearance: undefined });
      } else {
        const object = makeObject('humanoid');
        studio.spawn({ ...object, id: current.project.objects.some(item => item.id === HUMANOID_ID) ? uid() : HUMANOID_ID, name: job.name, modelAssetId: job.modelAssetId,
          dimensions: [...HUMANOID_DIMENSIONS], position: current.directorPlacement ? [...current.directorPlacement] as Vec3 : [current.project.objects.filter(item => item.kind === 'humanoid').length * 1.2, 0, 0] });
      }
    } catch (reason) { setError((reason as Error).message); }
  }
  return <section className="panel-section object-generation" aria-label="Generate character">
    {previewTarget && createPortal(job?.modelAssetId ? <ObjectModelPreview key={job.modelAssetId} model={{ kind: 'humanoid', modelAssetId: job.modelAssetId }} onSize={setSize} /> : <div className="objects-preview-empty"><UserRound size={28} /><span>Your character preview appears here</span></div>, previewTarget)}
    <p className="panel-copy">Generate → Optimize → Rig · targets {CHARACTER_FACE_LIMIT.toLocaleString()} triangles, with textures preserved.</p>
    <label className="field-label">Character name<input aria-label="Character name" maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
    <label className="field-label">Character description<textarea aria-label="Character description" maxLength={800} value={prompt} onChange={event => setPrompt(event.target.value)} /></label>
    <button className="button secondary" disabled={blocked || !!pending || !capabilities?.characters || !name.trim() || !prompt.trim() || jobs.some(item => item.status === 'running')} onClick={() => void generate()}>Generate rigged character</button>
    {capabilities && !capabilities.characters && <p className="panel-copy">Connect fal and Tripo to generate optimized characters. Add FAL_KEY and TRIPO_API_KEY on the server.</p>}
    {pending && <button className="button secondary" disabled={blocked} onClick={() => void generate()}>Recover character request</button>}
    {jobs.length > 0 && <label className="field-label">Recent characters<select aria-label="Recent characters" value={selected} onChange={event => setSelected(event.target.value)}>{jobs.map(item => <option value={item.id} key={item.id}>{item.name} · {item.status}</option>)}</select></label>}
    {job?.status === 'running' && <ProgressStatus key={job.id} label={`${CHARACTER_STAGES[job.stage]}…`} startedAt={job.createdAt} />}
    {job?.status === 'failed' && <><p role="alert" className="inline-error">{job.error}</p>{job.recoverable && <><button className="button secondary" disabled={blocked || !capabilities?.fal} onClick={() => void resume()}>Resume character request</button><p className="panel-copy">Continue the saved task without repeating completed generation steps.</p></>}{Object.keys(job.taskIds).length > 0 && <details><summary>Provider request IDs</summary>{Object.entries(job.taskIds).map(([stage, id]) => <p className="panel-copy" key={stage}>{stage}: {id}</p>)}</details>}</>}
    {job?.modelAssetId && <><button className="button primary" disabled={blocked || !size || state.project.objects.length >= 32} onClick={() => useCharacter(false)}>Add character to scene</button>{character && <button className="button secondary" disabled={blocked || !size} onClick={() => useCharacter(true)}>Use for {character.name}</button>}<p className="panel-copy">Replacing a character keeps its animation.</p><a className="button secondary" href={assetUrl(job.modelAssetId, true)} download>Download rigged GLB</a></>}
    {busy && job?.status !== 'running' && <ProgressStatus label="Saving character request…" />}{error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
