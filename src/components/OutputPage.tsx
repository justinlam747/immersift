import { DEFAULT_VIDEO_MODEL, DEFAULT_VIDEO_RESOLUTION, VIDEO_MODELS, estimateVideoCost, formatVideoCost, videoDurationValid, videoModel, type VideoModelId, type VideoResolution } from '../core/videoModels';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, Play, RotateCw, Shapes, X } from 'lucide-react';
import { api, ApiError, assetUrl, type Capabilities, type Job } from '../core/api';
import { studio, useStudio } from '../core/store';
import { uid, type Project } from '../core/project';
import { sceneSignature, videoReferences } from '../core/proposals';
import { exportGuide, guideViewSignature } from '../scene/guideExport';
import { phoneCamera } from '../scene/phoneCamera';
import OutputImages from './OutputImages';
import ServiceIcon from './ServiceIcon';
import OutputPromptField from './OutputPromptField';
import { excludeVideoReference } from '../core/outputImages';
import './output.css';

const labels: Record<Job['status'], string> = { preparing: 'Uploading guide and references…', queued: 'Queued with provider…', running: 'Generating your video…', completed: 'Video ready', failed: 'Generation failed' };
export default function OutputPage({ onBack }: { onBack: () => void }) {
  const s = useStudio(), generation = s.project.generation;
  const [prompt, setPrompt] = useState(generation?.instructions ?? ''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false), [job, setJob] = useState<Job | null>(null);
  const [guideDuration, setGuideDuration] = useState<number | null>(null);
  const [missingJob, setMissingJob] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null), [connectionError, setConnectionError] = useState('');
  const [connectionVersion, setConnectionVersion] = useState(0);
  const [imageBusy, setImageBusy] = useState(!!generation?.imageRequest);
  const [promptBusy, setPromptBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState<'video' | 'baseline' | 'motion'>('video');
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true), capturing = useRef(false), submitting = useRef(false), attemptedGuide = useRef('');
  const latestPrompt = useRef(prompt); latestPrompt.current = prompt;
  const jobId = generation?.jobId;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setReady(false); setGuideDuration(null); }, [generation?.guideAssetId]);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    setCapabilities(null); setConnectionError('');
    api.capabilities().then(value => { if (active) setCapabilities(value); }).catch(cause => { if (active) setConnectionError((cause as Error).message); });
    return () => { active = false; };
  }, [connectionVersion]);
  useEffect(() => {
    setJob(null); setMissingJob(false); if (!jobId) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api.job(jobId!); if (!active) return; setJob(result); setMissingJob(false);
        if (result.status === 'completed' && result.outputAssetId) {
          setError('');
          const current = studio.get();
          if (current.project.generation?.jobId === result.id && current.project.generation.outputAssetId !== result.outputAssetId) {
            studio.generation({ ...current.project.generation, outputAssetId: result.outputAssetId });
            await api.saveProject(studio.get().project).catch(e => { if (active) setError(`Video is saved, but the project could not be updated: ${e.message}`); });
          }
        }
        if (!['completed', 'failed'].includes(result.status)) timer = setTimeout(poll, 3000);
      } catch (err) { if (active) { setMissingJob(err instanceof ApiError && err.status === 404); if (!(err instanceof ApiError && err.status === 404)) setError((err as Error).message); timer = setTimeout(poll, 5000); } }
    }
    void poll(); return () => { active = false; clearTimeout(timer); };
  }, [jobId, refreshVersion]);
  const signature = useMemo(() => sceneSignature(s.project), [s.project]);
  const viewSignature = guideViewSignature(), captureSignature = `${signature}/${viewSignature ?? ''}`;
  const stale = generation && (generation.sourceSignature !== signature || viewSignature !== undefined && generation.guideViewSignature !== viewSignature);
  const pending = !!jobId && (!job || !['completed', 'failed'].includes(job.status));
  const references = videoReferences(s.project);
  async function capture() {
    if (capturing.current) return;
    capturing.current = true; setBusy(true); setError(''); setReady(false);
    const projectId = studio.get().project.id, previousJob = studio.get().project.generation?.jobId;
    try {
      const { blob, project, viewSignature } = await exportGuide();
      if (!mounted.current || studio.get().project.id !== projectId || studio.get().project.generation?.jobId !== previousJob) return;
      if (sceneSignature(studio.get().project) !== sceneSignature(project)) throw new Error('The scene changed during export. Return to Output to prepare a new guide.');
      const asset = await api.upload(blob, 'guide', project.duration);
      if (!mounted.current || studio.get().project.id !== projectId || studio.get().project.generation?.jobId !== previousJob) return;
      if (sceneSignature(studio.get().project) !== sceneSignature(project)) throw new Error('The scene changed during export. Export a new guide.');
      const previous = studio.get().project.generation;
      const { baselineAssetId, ...retained } = previous ?? {};
      studio.generation({ ...retained, ...(baselineAssetId && previous?.imageSources?.[baselineAssetId] === asset.id ? { baselineAssetId } : {}), guideAssetId: asset.id, sourceSignature: sceneSignature(project), guideViewSignature: viewSignature, instructions: latestPrompt.current, videoModel: previous?.videoModel ?? DEFAULT_VIDEO_MODEL, videoResolution: previous?.videoResolution ?? DEFAULT_VIDEO_RESOLUTION });
      await api.saveProject(studio.get().project);
    } catch (err) { if (mounted.current) setError((err as Error).message); }
    finally { capturing.current = false; if (mounted.current) setBusy(false); }
  }
  useEffect(() => {
    if (generation && !stale || jobId || generation?.outputAssetId || s.phoneControl || !capabilities?.videoExport || !s.project.objects.some(object => !object.hidden) || attemptedGuide.current === captureSignature) return;
    attemptedGuide.current = captureSignature;
    void capture();
  }, [captureSignature, generation?.guideAssetId, jobId, generation?.outputAssetId, s.phoneControl, capabilities?.videoExport]);
  async function submit(project: Project, id: string, instructions: string) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError('');
    try {
      // Keep the request reachable from Saved projects even if this panel closes or
      // another project becomes current before the provider responds.
      await api.saveProject(project);
      const result = await api.generate(project, instructions, id);
      if (studio.get().project.id === project.id && studio.get().project.generation?.jobId === result.id) {
        if (mounted.current) { setMissingJob(false); setRefreshVersion(version => version + 1); }
      }
    } catch (err) {
      // A structured rejection before job creation is definitive. Network loss is ambiguous:
      // keep the persisted ID so reload/status checks and explicit retries cannot duplicate it.
      if (err instanceof ApiError && (err.status >= 400 && err.status < 500 && err.status !== 409 || ['FAL_NOT_CONFIGURED', 'GEMINI_NOT_CONFIGURED'].includes(err.code))) {
        const current = studio.get().project;
        if (current.generation?.jobId === id) { const { jobId: _jobId, ...retained } = current.generation; studio.generation(retained); }
      }
      if (mounted.current) setError((err as Error).message);
    }
    finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }
  async function generate() {
    if (submitting.current || pending || !canGenerate) return;
    const project = studio.get().project;
    if (!project.generation || !ready || project.generation.sourceSignature !== sceneSignature(project)) { setError('Wait for the current motion guide to finish preparing.'); return; }
    const id = uid();
    setJob(null); setPreviewMode('video');
    studio.generation({ ...project.generation, jobId: id, instructions: prompt, videoModel: selectedModel.id, videoResolution: resolution });
    await submit(studio.get().project, id, prompt);
  }
  const output = job?.outputAssetId ?? generation?.outputAssetId;
  const baseline = generation?.baselineAssetId;
  const staleBaseline = !!baseline && generation?.imageSources?.[baseline] !== generation?.guideAssetId;
  const showOutput = !!output && previewMode === 'video';
  const showBaseline = !!baseline && (previewMode === 'baseline' || !output && previewMode === 'video');
  const currentGuide = !!generation && !stale && ready;
  const selectedModel = videoModel(pending ? job?.videoModel ?? generation?.videoModel : generation?.videoModel ?? job?.videoModel);
  const retiredModel = !!job?.videoModel && !VIDEO_MODELS.some(model => model.id === job.videoModel);
  const resolution = (pending ? job?.resolution ?? generation?.videoResolution : generation?.videoResolution ?? job?.resolution) ?? '720p';
  const videoConfigured = capabilities?.fal;
  const validDuration = videoDurationValid(selectedModel.id, s.project.duration);
  const canGenerate = currentGuide && !!prompt.trim() && !imageBusy && !promptBusy && !staleBaseline && !s.project.demo && validDuration && references.length <= selectedModel.maxReferences && videoConfigured;
  const hasRequest = !!(jobId || output);
  const nextEstimate = estimateVideoCost(selectedModel.id, resolution, s.project.duration, guideDuration ?? s.project.duration);
  const estimate = pending ? job?.costEstimate ?? null : nextEstimate;
  const costLabel = estimate ? `~${formatVideoCost(estimate)}` : pending ? 'Checking…' : 'Unavailable';
  function modelOptionLabel(model: typeof VIDEO_MODELS[number]) {
    const label = `${model.name} — ${model.label}`;
    const quote = estimateVideoCost(model.id, resolution, s.project.duration, guideDuration ?? s.project.duration);
    return `${label} · ${quote ? `~${formatVideoCost(quote)}` : `${model.minDuration}–${model.maxDuration}s only`}`;
  }
  const previewDuration = generation ? guideDuration : s.project.duration;
  const previewMetadata = showBaseline ? '16:9' : showOutput ? job?.status === 'completed' && job.outputAssetId === output ? `${job.duration}s · ${job.resolution} · 16:9` : 'Saved video · 16:9' : `${previewDuration === null ? '—' : Math.round(previewDuration * 100) / 100}s · 720p · 16:9`;
  function updateDirection(value: string) {
    setPrompt(value);
    const current = studio.get().project.generation;
    if (current) studio.generation({ ...current, instructions: value, imagePrompt: value });
  }
  return <div className="output-shell">
    <header className="output-header"><div className="brand"><Shapes size={19} /><span>composition</span><span className="output-divider">/</span><span className="output-header-label">Output</span></div><button className="button secondary" disabled={busy || s.exporting} onClick={onBack}><ArrowLeft size={15} />Back to editor</button></header>
    <main className="output-main" aria-label="Output workflow">
      <div className="output-title"><div><h1 tabIndex={-1} ref={heading}>Output</h1><p>{s.project.name}</p></div><div className="output-services"><span className="service-label"><ServiceIcon service="gemini" />Gemini <small>Images</small></span><span className="service-label"><ServiceIcon service="fal" />fal <small>Video</small></span></div></div>
      <div className="output-layout">
        <div className="output-video-column">
          <section className="output-preview" aria-label="Composition preview">
            <div className="output-preview-heading"><span>{showOutput ? pending ? 'Your previous video' : 'Your generated video' : showBaseline ? 'Your visual baseline' : 'Your composition'}</span><span>{previewMetadata}</span></div>
            {(output || baseline) && <div className="output-preview-tabs" aria-label="Preview source">
              {output && <button aria-pressed={showOutput} onClick={() => setPreviewMode('video')}>Generated video</button>}
              <button aria-pressed={!showOutput && !showBaseline} onClick={() => setPreviewMode('motion')}>Motion guide</button>
              {baseline && <button aria-pressed={showBaseline} onClick={() => setPreviewMode('baseline')}>Visual baseline</button>}
            </div>}
            {showBaseline && <img className="output-baseline-preview" src={assetUrl(baseline!)} alt="Selected video baseline" />}
            {generation ? <video hidden={showBaseline || showOutput} key={generation.guideAssetId} aria-label="Guide preview" src={assetUrl(generation.guideAssetId)} controls playsInline preload="auto" onLoadedData={e => { setReady(true); setGuideDuration(e.currentTarget.duration); }} onError={() => { setReady(false); setError('Motion guide unavailable. Check the connection and retry preparation.'); }} /> : <div className="output-preview-empty"><span className="output-preview-icon"><Play size={26} strokeWidth={1.3} /></span><strong>Composition preview</strong><p>Your motion guide is prepared automatically.</p></div>}
            {showOutput && <video key={output} aria-label="Generated video" src={assetUrl(output)} controls playsInline />}
          </section>
          <section className="output-generation" aria-label="Video generation">
            <div className="output-section-title"><h2>{pending ? 'Generating video' : output ? 'Make another version' : 'Generate video'}</h2><p className="output-summary">{s.project.duration}s · {resolution} · 16:9 · Audio off · {references.length} images</p></div>
            <div className="output-model-fields">
              <label className="field-label">Video model<select aria-label="Video model" value={selectedModel.id} disabled={busy || pending || !generation} onChange={e => { if (generation) studio.generation({ ...generation, videoModel: e.target.value as VideoModelId }); }}>{VIDEO_MODELS.map(model => <option key={model.id} value={model.id}>{modelOptionLabel(model)}</option>)}</select></label>
              <label className="field-label">Resolution<select aria-label="Video resolution" value={resolution} disabled={busy || pending || !generation} onChange={e => { if (generation) studio.generation({ ...generation, videoResolution: e.target.value as VideoResolution }); }}><option value="480p">480p · Faster drafts</option><option value="720p">720p · More detail</option></select></label>
            </div>
            <section className="output-cost" aria-label="Estimated video cost">
              <div aria-live="polite"><span>{pending ? 'Estimate at submission' : 'Next video estimate'}</span><strong>{costLabel}</strong></div>
              <details><summary>Cost details{hasRequest ? ' & previous request' : ''}</summary>
                <p>{selectedModel.description} Queue times vary.</p>
                {estimate && <p>${estimate.outputUsd.toFixed(2)} output + ${estimate.guideUsd.toFixed(2)} motion guide. {pending && retiredModel ? 'Pricing' : <a href={`https://fal.ai/models/${selectedModel.model}`} target="_blank" rel="noreferrer">Pricing</a>} checked {estimate.pricingCheckedAt}.</p>}
                <p>Approximate video charge; image generation is separate. Final fal billing may vary.</p>
                {hasRequest && <p>Previous request estimate: {job?.costEstimate ? `~${formatVideoCost(job.costEstimate)} · checked ${job.costEstimate.pricingCheckedAt}` : jobId && !job && !missingJob ? 'Checking…' : 'Not recorded'}.</p>}
                {retiredModel && <p>This saved request used a removed model. New requests will use {selectedModel.name}.</p>}
              </details>
            </section>
            <div className="output-video-actions">
              <button className="button primary" disabled={busy || pending || !canGenerate} onClick={() => void generate()}>{output ? <RotateCw size={15} /> : <ServiceIcon service="fal" />}{output ? 'Regenerate video' : `Generate with ${selectedModel.name}`}{!pending && nextEstimate && ` · ~${formatVideoCost(nextEstimate)}`}</button>
              {output && <a className="button secondary download-link" href={assetUrl(output, true)} download><Download size={15} />Download video</a>}
            </div>
            {output && <p className="output-note">Uses your latest direction and references. Your previous video stays available until the new one is ready.</p>}
            {currentGuide && !output && <p className="output-note" role="status">Motion guide ready. Reused until your scene changes.</p>}
            {busy && !pending && <div className="output-progress" role="status"><progress max={s.project.duration} value={s.exporting ? s.time : s.project.duration} /><p>{s.exporting ? `Preparing motion guide: ${s.time.toFixed(1)} / ${s.project.duration} seconds. Keep this tab visible.` : 'Preparing your motion guide…'}</p></div>}
            {stale && hasRequest && <div className="output-attention"><p>This request uses an earlier version of your composition. Update the motion guide to use your scene changes; your finished video stays available.</p><button className="button secondary" disabled={busy || pending || imageBusy || promptBusy || s.phoneControl} onClick={() => void capture()}><RotateCw size={14} />Update motion guide</button></div>}
            {!busy && error && !pending && (!stale || !hasRequest) && <button className="text-link" onClick={() => void capture()}>Retry preparation</button>}
            {!pending && !canGenerate && <p className="output-note">{stale ? 'Update the motion guide before generating.' : !ready ? 'Waiting for the motion guide to load.' : imageBusy ? 'Reference images are still being prepared.' : promptBusy ? 'Waiting for direction optimization.' : !prompt.trim() ? 'Enter a direction to generate.' : null}</p>}
            {!validDuration && <p className="inline-error">{selectedModel.name} needs a whole duration of {selectedModel.minDuration}–{selectedModel.maxDuration} seconds. Adjust the timeline or choose another model.</p>}
            {s.project.demo && <div className="output-attention"><p>Turn off Demo mode to generate. Your animation stays intact.</p><button className="button secondary" onClick={studio.disableDemo}>Turn off Demo mode</button></div>}
            {s.phoneControl && <div className="output-attention"><p>Finish phone control to use your saved camera motion.</p><button className="button secondary" onClick={phoneCamera.stop}>Stop phone control</button></div>}
            {!s.project.objects.some(o => !o.hidden) && <p className="inline-error">Add a visible object in the editor to prepare your motion guide.</p>}
            {capabilities && !capabilities.videoExport && <p className="inline-error">Video export is unavailable on the server. Install the video encoder and restart the server.</p>}
            {capabilities && !videoConfigured && <p className="inline-error">Set FAL_KEY on the server, then restart it.</p>}
            {pending && !job && <section className="job-status" aria-live="polite"><strong>{missingJob ? 'Submission not confirmed' : 'Checking saved request…'}</strong>{missingJob && <><p>The server has no record of this request yet. Retry with the saved ID to avoid creating a duplicate.</p><button className="button secondary" disabled={busy || !!stale || !generation?.instructions} onClick={() => submit(s.project, jobId!, generation!.instructions!)}>Retry same request</button>{stale && <p>Undo scene changes to retry this guide. Status checks will continue.</p>}</>}</section>}
            {job && <section className="job-status" aria-label="Generation status" aria-live="polite"><strong>{labels[job.status]}</strong><small>Request {job.id.slice(0, 8)}</small>{job.error && <p className="inline-error">{job.error}</p>}</section>}
            {pending && <p className="output-note">You can return to the editor. Your saved request will still be here when you come back.</p>}
            {error && <p role="alert" className="inline-error">{error}</p>}
            {connectionError ? <div className="output-attention" role="alert"><p>{connectionError}</p><button className="button secondary" onClick={() => setConnectionVersion(value => value + 1)}>Retry connection</button></div> : !capabilities && <p className="output-note" role="status">Checking output connection…</p>}
          </section>
        </div>
        <section className="output-direction-panel" aria-label="Direction and references">
          <OutputPromptField target="video" title={<h2>Direction</h2>} value={prompt} onChange={updateDirection} configured={!!capabilities?.gemini} disabled={pending} optimizeDisabled={!currentGuide || busy} onBusyChange={setPromptBusy} />
          {generation && <OutputImages configured={!!capabilities?.gemini} disabled={busy || pending || !!stale || promptBusy} prompt={prompt} onBusyChange={setImageBusy} />}
          <div className="output-references"><h3>Video references <span>{references.length} / 9</span></h3>{references.length > 0 ? <div className="reference-strip">{references.map((id, i) => <div key={id}><img src={assetUrl(id)} alt={`Video reference ${i + 1}`} /><button aria-label={`Remove video reference ${i + 1}`} disabled={busy || pending || imageBusy} onClick={() => { const next = excludeVideoReference(studio.get().project, id); if (next) { studio.generation(next); void api.saveProject(studio.get().project).catch(cause => setError(cause.message)); } }}><X size={13} /></button></div>)}</div> : <p className="output-note">Optional. Choose a frame pair or upload appearance references.</p>}</div>
          {references.length > selectedModel.maxReferences && <p className="inline-error">Remove reference images to use {selectedModel.maxReferences} or fewer.</p>}
          {staleBaseline && <p className="inline-error">Choose a baseline from the current preview before generating.</p>}
        </section>
      </div>
    </main>
  </div>;
}
