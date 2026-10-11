import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, RotateCw, Trash2, Upload, X } from 'lucide-react';
import { DEFAULT_VIDEO_MODEL, DEFAULT_VIDEO_RESOLUTION, VIDEO_MODELS, estimateVideoCost, formatVideoCost, videoDurationValid, videoModel, type VideoModelId, type VideoResolution } from '../core/videoModels';
import { api, assetUrl, type Capabilities } from '../core/api';
import { studio, useStudio } from '../core/store';
import type { Generation, Project } from '../core/project';
import { sceneSignature, videoReferences } from '../core/proposals';
import { guideViewSignature } from '../scene/guideExport';
import { phoneMappings } from '../scene/phoneCamera';
import { canRetryOutput, initializeOutputSession, outputPending, retryOutputSubmission, startOutput, useOutputSession, watchOutputProject } from '../core/outputSession';
import { excludeVideoReference } from '../core/outputImages';
import OutputImages from './OutputImages';
import OutputPromptField from './OutputPromptField';
import OutputProgress from './OutputProgress';
import ProgressStatus from './ProgressStatus';
import './output.css';

interface Draft { prompt: string; model: VideoModelId; resolution: VideoResolution; uploaded: string[]; references: string[]; excluded: string[] }
const draftKey = (id: string) => `immersift-output-draft-${id}`;
function readDraft(project: Project): Draft {
  let saved: Partial<Draft> = {};
  try { saved = JSON.parse(localStorage.getItem(draftKey(project.id)) ?? '{}'); } catch { /* Use the saved project defaults. */ }
  const generation = project.generation;
  return { prompt: generation?.instructions ?? saved.prompt ?? '', model: generation?.videoModel ?? saved.model ?? DEFAULT_VIDEO_MODEL,
    resolution: generation?.videoResolution ?? saved.resolution ?? DEFAULT_VIDEO_RESOLUTION,
    uploaded: generation?.uploadedImageAssetIds ?? saved.uploaded ?? [], references: generation?.referenceAssetIds ?? saved.references ?? [], excluded: generation?.excludedReferenceAssetIds ?? saved.excluded ?? [] };
}
function saveDraft(id: string, draft: Draft) { try { localStorage.setItem(draftKey(id), JSON.stringify(draft)); } catch { /* Settings remain available in this editor session. */ } }

export default function OutputPage({ open, onClose, onOpen, floatingHost }: { open: boolean; onClose: () => void; onOpen: () => void; floatingHost: HTMLElement | null }) {
  const s = useStudio(), generation = s.project.generation, session = useOutputSession();
  const [draft, setDraft] = useState(() => readDraft(s.project));
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null), [connectionError, setConnectionError] = useState(''), [connectionVersion, setConnectionVersion] = useState(0);
  const [imageBusy, setImageBusy] = useState(!!generation?.imageRequest), [promptBusy, setPromptBusy] = useState(false), [uploading, setUploading] = useState(false), [error, setError] = useState('');
  const [baselineOpen, setBaselineOpen] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const draftProject = useRef(s.project.id); draftProject.current = s.project.id;
  useEffect(() => { initializeOutputSession(); }, []);
  useEffect(() => { setDraft(readDraft(s.project)); setError(''); setImageBusy(!!s.project.generation?.imageRequest); setPromptBusy(false); setBaselineOpen(false); watchOutputProject(s.project); }, [s.project.id]);
  useEffect(() => { watchOutputProject(s.project); }, [s.project.generation?.jobId]);
  useEffect(() => { if (open) heading.current?.focus(); }, [open]);
  useEffect(() => {
    let active = true; setCapabilities(null); setConnectionError('');
    api.capabilities().then(value => { if (active) setCapabilities(value); }).catch(cause => { if (active) setConnectionError((cause as Error).message); });
    return () => { active = false; };
  }, [connectionVersion]);
  const signature = useMemo(() => sceneSignature(s.project), [s.project]), viewSignature = guideViewSignature();
  const stale = !!generation && (generation.sourceSignature !== signature || viewSignature !== undefined && generation.guideViewSignature !== viewSignature);
  const currentGuide = !!generation && !stale;
  const active = outputPending(session), sameProject = session?.project.id === s.project.id;
  const locked = active || uploading || imageBusy || promptBusy;
  const selectedModel = videoModel(active && sameProject ? session?.job?.videoModel ?? session?.project.generation?.videoModel ?? draft.model : draft.model);
  const resolution = active && sameProject ? session?.job?.resolution ?? session?.project.generation?.videoResolution ?? draft.resolution : draft.resolution;
  const references = generation ? videoReferences(s.project) : [...new Set([...s.project.objects.filter(object => !object.hidden).flatMap(object => object.referenceAssetIds).filter(id => !draft.excluded.includes(id)), ...draft.references])];
  const validDuration = videoDurationValid(selectedModel.id, s.project.duration), visibleObjects = s.project.objects.some(object => !object.hidden);
  const canGenerate = !locked && !!draft.prompt.trim() && validDuration && references.length <= selectedModel.maxReferences && !!capabilities?.fal && !!capabilities.videoExport && visibleObjects && !s.phoneControl;
  const output = sameProject && session?.job?.outputAssetId || generation?.outputAssetId;
  const previousOutput = sameProject && session?.project.generation?.outputAssetId || output;
  const resultGeneration = sameProject && session?.project.generation?.outputAssetId === previousOutput ? session.project.generation : generation;
  const resultGuide = resultGeneration?.outputGuideAssetId ?? resultGeneration?.guideAssetId;
  const earlierResult = stale || !!resultGuide && resultGuide !== generation?.guideAssetId || sameProject && session?.project.generation?.sourceSignature !== signature;
  const nextEstimate = estimateVideoCost(selectedModel.id, resolution, s.project.duration, s.project.duration);
  const activeEstimate = sameProject && active ? session?.job?.costEstimate ?? estimateVideoCost(selectedModel.id, resolution, session!.project.duration, session!.project.duration) : undefined;
  const estimate = activeEstimate ?? nextEstimate, hasRequest = !!(generation?.jobId || previousOutput);
  const historicalJob = [session?.job, session?.previousJob].find(job => !!job && (job.id === generation?.jobId || !!previousOutput && job.outputAssetId === previousOutput));
  const previousEstimate = historicalJob?.costEstimate;
  const retiredModel = sameProject && !!historicalJob?.videoModel && !VIDEO_MODELS.some(model => model.id === historicalJob.videoModel);

  function updateDraft(value: Partial<Draft>) {
    const next = { ...draft, ...value }; setDraft(next); saveDraft(s.project.id, next);
    const current = studio.get().project.generation;
    if (current) studio.generation({ ...current, instructions: next.prompt, imagePrompt: next.prompt, videoModel: next.model, videoResolution: next.resolution });
  }
  function settings(): Partial<Generation> {
    return { instructions: draft.prompt, imagePrompt: draft.prompt, videoModel: selectedModel.id, videoResolution: resolution,
      ...(!generation ? { imageAssetIds: draft.uploaded, uploadedImageAssetIds: draft.uploaded, referenceAssetIds: draft.references, excludedReferenceAssetIds: draft.excluded } : {}) };
  }
  async function prepare() { setError(''); await startOutput(studio.get().project, 'prepare', settings()); }
  async function generate() { if (!canGenerate) return; setError(''); await startOutput(studio.get().project, 'generate', settings()); }
  async function upload(files: FileList | null) {
    if (!files?.length || locked) return;
    const projectId = s.project.id; let next = draft; setUploading(true); setError('');
    try {
      for (const file of Array.from(files)) {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 30_000_000) throw new Error('Use PNG, JPEG or WebP images under 30 MB.');
        const asset = await api.upload(file, 'reference'), slots = references.length + next.references.filter(id => !draft.references.includes(id)).length;
        next = { ...next, uploaded: [...new Set([...next.uploaded, asset.id])], references: slots < 9 ? [...new Set([...next.references, asset.id])] : next.references };
        saveDraft(projectId, next); if (draftProject.current === projectId) setDraft(next);
      }
    } catch (cause) { if (draftProject.current === projectId) setError((cause as Error).message); } finally { setUploading(false); }
  }
  function removeReference(id: string) {
    if (generation) {
      const next = excludeVideoReference(studio.get().project, id);
      if (next) { studio.generation(next); void api.saveProject(studio.get().project).catch(cause => setError(cause.message)); }
    } else updateDraft({ references: draft.references.filter(value => value !== id), excluded: [...new Set([...draft.excluded, id])] });
  }
  function toggleDraftReference(id: string) {
    if (references.includes(id)) removeReference(id);
    else if (references.length < 9) updateDraft({ references: [...new Set([...draft.references, id])], excluded: draft.excluded.filter(value => value !== id) });
  }
  function removeDraftUpload(id: string) {
    updateDraft({ uploaded: draft.uploaded.filter(value => value !== id), references: draft.references.filter(value => value !== id), excluded: [...new Set([...draft.excluded, id])] });
  }
  const baselineDisabled = active || uploading || promptBusy;
  const baselineControls = <><p className="output-note">Prepare the saved composition to optimize direction or create reference images.</p><button className="button secondary" disabled={locked || !visibleObjects || !capabilities?.videoExport || s.phoneControl} onClick={() => void prepare()}><RotateCw size={14} />{stale ? 'Update motion guide' : 'Prepare motion guide'}</button>{currentGuide && <p className="output-note" role="status">Motion guide ready. Reused until your scene changes.</p>}{sameProject && session?.stage === 'failed' && session.mode === 'prepare' && <button className="text-link" disabled={locked} onClick={() => void prepare()}>Retry preparation</button>}</>;
  const promptField = <OutputPromptField target="video" title={<h3>Direction</h3>} value={draft.prompt} onChange={value => updateDraft({ prompt: value })} configured={!!capabilities?.gemini} disabled={active || uploading} optimizeDisabled={!currentGuide} onBusyChange={setPromptBusy} />;
  const panel = open && <aside className="output-sidebar" aria-label="Output workflow">
    <header className="output-sidebar-heading"><h2 ref={heading} tabIndex={-1}>Output</h2><button className="icon-button" aria-label="Close Output" title="Close Output" onClick={onClose}><X size={18} /></button></header>
    <div className="output-sidebar-scroll">
      <section className="output-direction-panel" aria-label="Direction and references">
        {generation ? <OutputImages configured={!!capabilities?.gemini} disabled={baselineDisabled} guideStale={stale} prompt={draft.prompt} onBusyChange={setImageBusy} baselineControls={baselineControls} baselineOpen={baselineOpen} onBaselineToggle={setBaselineOpen}>{promptField}</OutputImages> : <>
          <section className="output-uploads" aria-label="Uploaded references"><div className="output-section-title"><h3>Reference images</h3></div><div className="output-upload-actions"><input ref={uploadInput} className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" multiple aria-label="Upload reference images" disabled={locked} onChange={event => { void upload(event.target.files); event.target.value = ''; }} /><button className="button secondary" disabled={locked} onClick={() => uploadInput.current?.click()}><Upload size={14} />Upload images</button></div>{draft.uploaded.length > 0 && <div className="output-draft-uploads">{draft.uploaded.map((id, index) => <figure key={id}><a href={assetUrl(id)} target="_blank" rel="noreferrer"><img src={assetUrl(id)} alt={`Uploaded reference ${index + 1}`} /></a><figcaption><label><input type="checkbox" aria-label={`Use uploaded reference ${index + 1} for video`} checked={references.includes(id)} disabled={locked || !references.includes(id) && references.length >= 9} onChange={() => toggleDraftReference(id)} />Use for video</label><button aria-label={`Remove uploaded reference ${index + 1}`} title="Remove reference" disabled={locked} onClick={() => removeDraftUpload(id)}><Trash2 size={14} /></button></figcaption></figure>)}</div>}{uploading && <ProgressStatus label="Uploading reference images…" />}</section>
          {promptField}
        </>}
        <div className="output-references"><h3>Video references <span>{references.length} / 9</span></h3>{references.length > 0 ? <div className="reference-strip">{references.map((id, index) => <div key={id}><img src={assetUrl(id)} alt={`Video reference ${index + 1}`} /><button aria-label={`Remove video reference ${index + 1}`} disabled={locked} onClick={() => removeReference(id)}><X size={13} /></button></div>)}</div> : <p className="output-note">Optional appearance references or a matched frame pair.</p>}</div>
        {!generation && <details className="output-baseline-disclosure" open={baselineOpen} onToggle={event => setBaselineOpen(event.currentTarget.open)}><summary>Visual baseline <span>Optional</span></summary>{baselineControls}</details>}
      </section>
      <section className="output-generation" aria-label="Video generation">
        <div className="output-section-title"><h3>Generate video</h3><p className="output-summary">{s.project.duration}s · 16:9 · Audio off</p></div>
        <div className="output-model-fields"><label className="field-label">Video model<select aria-label="Video model" value={selectedModel.id} disabled={locked} onChange={event => updateDraft({ model: event.target.value as VideoModelId })}>{VIDEO_MODELS.map(model => { const quote = estimateVideoCost(model.id, resolution, s.project.duration, s.project.duration); return <option key={model.id} value={model.id}>{model.name} · {model.label} · {quote ? `~${formatVideoCost(quote)}` : `${model.minDuration}–${model.maxDuration}s`}</option>; })}</select></label><label className="field-label">Resolution<select aria-label="Video resolution" value={resolution} disabled={locked} onChange={event => updateDraft({ resolution: event.target.value as VideoResolution })}><option value="480p">480p · Faster drafts</option><option value="720p">720p · More detail</option></select></label></div>
        <section className="output-cost" aria-label="Estimated video cost"><div><span>{sameProject && active ? 'Estimate at submission' : 'Next video estimate'}</span><strong>{estimate ? `~${formatVideoCost(estimate)}` : 'Unavailable'}</strong></div><details><summary>Cost details{hasRequest ? ' & previous request' : ''}</summary><p>{selectedModel.description} Queue times vary.</p>{estimate && <p>${estimate.outputUsd.toFixed(2)} output + ${estimate.guideUsd.toFixed(2)} motion guide. {active && retiredModel ? 'Pricing' : <a href={`https://fal.ai/models/${selectedModel.model}`} target="_blank" rel="noreferrer">Pricing</a>} checked {estimate.pricingCheckedAt}.</p>}<p>Approximate USD video charge; image generation is separate.</p>{hasRequest && <p>Previous request estimate: {previousEstimate ? `~${formatVideoCost(previousEstimate)} · checked ${previousEstimate.pricingCheckedAt}` : 'Not recorded'}.</p>}{retiredModel && <p>This saved request used a removed model. New requests will use {videoModel(draft.model).name}.</p>}</details></section>
        <div className="output-video-actions"><button className="button primary" disabled={!canGenerate} onClick={() => void generate()}>{previousOutput && <RotateCw size={14} />}{previousOutput ? 'Regenerate video' : 'Generate video'}{nextEstimate && ` · ~${formatVideoCost(nextEstimate)}`}</button></div>
        <p className="output-note">Uses the composition saved when you click Generate. Keep editing while it renders.</p>
        {session && <>{!sameProject && <p className="output-note">{session.project.name}</p>}<OutputProgress session={session} /></>}
        {sameProject && canRetryOutput(session) && <button className="button secondary" onClick={() => void retryOutputSubmission()}>Retry same request</button>}
        {sameProject && session?.missing && !canRetryOutput(session) && <p className="output-note">The saved request is being checked. Its original composition is unavailable, so a changed scene cannot be submitted under this ID.</p>}
        {active && !sameProject && <p className="output-note">A saved composition is still generating. Its progress remains available in the editor.</p>}
        {!validDuration && <p className="inline-error">{selectedModel.name} needs a whole duration of {selectedModel.minDuration}–{selectedModel.maxDuration} seconds. Adjust the timeline or choose another model.</p>}
        {references.length > selectedModel.maxReferences && <p className="inline-error">Choose {selectedModel.maxReferences} or fewer video references.</p>}
        {!visibleObjects && <p className="output-note">Add a visible object to your scene before generating.</p>}
        {s.phoneControl && <div className="output-attention"><p>Finish phone control to use your saved camera motion.</p><button className="button secondary" onClick={phoneMappings.stopAll}>Stop phone control</button></div>}
        {capabilities && !capabilities.videoExport && <p className="inline-error">Video export is unavailable on the server.</p>}
        {capabilities && !capabilities.fal && <p className="inline-error">Connect fal on the server to generate video.</p>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        {connectionError ? <div className="output-attention" role="alert"><p>{connectionError}</p><button className="button secondary" onClick={() => setConnectionVersion(value => value + 1)}>Retry connection</button></div> : !capabilities && <ProgressStatus label="Checking output connection…" />}
      </section>
      {previousOutput && <section className="output-results" aria-label="Recent results"><div className="output-section-title"><h3>{active && sameProject ? 'Previous video' : 'Recent result'}</h3><span className="output-note">Ready</span></div><p className="output-note">{earlierResult ? 'Generated from an earlier composition.' : 'Generated from your saved composition.'}</p><div><a className="button secondary" href={assetUrl(previousOutput)} target="_blank" rel="noreferrer"><ExternalLink size={14} />Open</a><a className="button secondary" href={assetUrl(previousOutput, true)} download><Download size={14} />Download video</a></div></section>}
    </div>
  </aside>;
  return <>{panel}{!open && session && floatingHost && createPortal(<OutputProgress session={session} floating onOpen={onOpen} />, floatingHost)}</>;
}
