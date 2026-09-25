import { DEFAULT_VIDEO_MODEL, DEFAULT_VIDEO_RESOLUTION, VIDEO_MODELS, estimateVideoCost, formatVideoCost, videoDurationValid, videoModel, type VideoModelId, type VideoResolution } from '../core/videoModels';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Circle, Download, Play, RotateCw, Shapes, Triangle, X } from 'lucide-react';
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
const steps = ['Direction', 'Generate'];
const stepIcons = [Circle, Triangle];
export default function OutputPage({ onBack }: { onBack: () => void }) {
  const s = useStudio(), generation = s.project.generation;
  const [prompt, setPrompt] = useState(generation?.instructions ?? ''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false), [job, setJob] = useState<Job | null>(null);
  const [guideDuration, setGuideDuration] = useState<number | null>(null);
  const [missingJob, setMissingJob] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [step, setStep] = useState(generation?.jobId || generation?.outputAssetId ? 2 : 1);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null), [connectionError, setConnectionError] = useState('');
  const [connectionVersion, setConnectionVersion] = useState(0);
  const [imageBusy, setImageBusy] = useState(!!generation?.imageRequest);
  const [promptBusy, setPromptBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState<'baseline' | 'motion'>('baseline');
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true), capturing = useRef(false), submitting = useRef(false), attemptedGuide = useRef('');
  const latestPrompt = useRef(prompt); latestPrompt.current = prompt;
  const jobId = generation?.jobId;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setReady(false); setGuideDuration(null); }, [generation?.guideAssetId]);
  useEffect(() => { heading.current?.focus(); }, [step]);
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
      const { jobId: _jobId, outputAssetId: _output, baselineAssetId, ...retained } = previous ?? {};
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
    setJob(null);
    studio.generation({ ...project.generation, jobId: id, instructions: prompt, videoModel: selectedModel.id, videoResolution: resolution });
    await submit(studio.get().project, id, prompt);
  }
  const output = job?.outputAssetId ?? generation?.outputAssetId;
  const baseline = generation?.baselineAssetId;
  const staleBaseline = !!baseline && generation?.imageSources?.[baseline] !== generation?.guideAssetId;
  const showBaseline = !!baseline && previewMode === 'baseline' && !(step === 2 && output);
  const currentGuide = !!generation && !stale && ready;
  const selectedModel = videoModel(job?.videoModel ?? generation?.videoModel);
  const retiredModel = !!job?.videoModel && !VIDEO_MODELS.some(model => model.id === job.videoModel);
  const resolution = job?.resolution ?? generation?.videoResolution ?? '720p';
  const videoConfigured = capabilities?.fal;
  const validDuration = videoDurationValid(selectedModel.id, s.project.duration);
  const canReviewGeneration = currentGuide && !!prompt.trim() && references.length <= 9 && !imageBusy && !promptBusy && !staleBaseline;
  const canGenerate = canReviewGeneration && !s.project.demo && validDuration && references.length <= selectedModel.maxReferences && videoConfigured;
  const hasRequest = !!(jobId || output);
  const nextEstimate = estimateVideoCost(selectedModel.id, resolution, s.project.duration, guideDuration ?? s.project.duration);
  const estimate = hasRequest ? job?.costEstimate ?? null : nextEstimate;
  let costLabel = 'Unavailable', costDescription = 'Choose a supported clip length to see an estimate.';
  if (hasRequest) {
    costLabel = jobId && !job && !missingJob ? 'Checking…' : 'Not recorded';
    costDescription = 'Estimates are saved with new requests.';
  }
  if (estimate) {
    costLabel = `~${formatVideoCost(estimate)}`;
    costDescription = `$${estimate.outputUsd.toFixed(2)} output + $${estimate.guideUsd.toFixed(2)} motion guide.`;
  }
  function modelOptionLabel(model: typeof VIDEO_MODELS[number]) {
    const label = `${model.name} — ${model.label}`;
    if (hasRequest) return label;
    const quote = estimateVideoCost(model.id, resolution, s.project.duration, guideDuration ?? s.project.duration);
    return `${label} · ${quote ? `~${formatVideoCost(quote)}` : `${model.minDuration}–${model.maxDuration}s only`}`;
  }
  const resultDuration = job?.duration ?? guideDuration;
  const previewDuration = step === 2 && output ? resultDuration : generation ? guideDuration : s.project.duration;
  function restart() {
    if (generation) { const { jobId: _jobId, outputAssetId: _output, ...retained } = generation; studio.generation(retained); }
    setJob(null); setStep(1); setError('');
  }
  function updateDirection(value: string) {
    setPrompt(value);
    const current = studio.get().project.generation;
    if (current) studio.generation({ ...current, instructions: value, imagePrompt: value });
  }
  return <div className="output-shell">
    <header className="output-header"><div className="brand"><Shapes size={19} /><span>composition</span><span className="output-divider">/</span><span className="output-header-label">Output</span></div><button className="button secondary" disabled={busy || s.exporting} onClick={onBack}><ArrowLeft size={15} />Back to editor</button></header>
    <main className="output-main" aria-label="Output workflow">
      <div className="output-title"><div><h1>Output</h1><p>{s.project.name}</p></div><div className="output-services"><span className="service-label"><ServiceIcon service="gemini" />Gemini <small>Images</small></span><span className="service-label"><ServiceIcon service="fal" />fal <small>Video</small></span></div></div>
      <nav aria-label="Output steps"><ol className="output-steps">{steps.map((label, index) => { const StepIcon = stepIcons[index]; return <li key={label}><button aria-current={step === index + 1 ? 'step' : undefined} disabled={busy || index === 1 && !jobId && !output && !canReviewGeneration} onClick={() => setStep(index + 1)}><span className="step-icon" aria-hidden="true"><StepIcon size={13} /></span><span>{label}</span></button></li>; })}</ol></nav>
      <div className="output-layout">
        <div className="output-preview-column"><section className="output-preview" aria-label="Composition preview">
          <div className="output-preview-heading"><span>{step === 2 && output ? pending ? 'Your previous video' : 'Your generated video' : showBaseline ? 'Your visual baseline' : 'Your composition'}</span><span>{showBaseline ? '16:9' : `${previewDuration === null ? '—' : Math.round(previewDuration * 100) / 100}s · ${step === 2 && output ? job?.resolution ?? resolution : '720p'} · 16:9`}</span></div>
          {baseline && !(step === 2 && output) && <div className="output-preview-tabs" aria-label="Compare baseline and motion"><button aria-pressed={previewMode === 'baseline'} onClick={() => setPreviewMode('baseline')}>Visual baseline</button><button aria-pressed={previewMode === 'motion'} onClick={() => setPreviewMode('motion')}>Motion guide</button></div>}
          {showBaseline && <img className="output-baseline-preview" src={assetUrl(baseline!)} alt="Selected video baseline" />}
          {generation ? <video hidden={showBaseline || step === 2 && !!output} key={generation.guideAssetId} aria-label="Guide preview" src={assetUrl(generation.guideAssetId)} controls playsInline preload="auto" onLoadedData={e => { setReady(true); setGuideDuration(e.currentTarget.duration); }} onError={() => { setReady(false); setError('Motion guide unavailable. Check the connection and retry preparation.'); }} /> : <div className="output-preview-empty"><span className="output-preview-icon"><Play size={26} strokeWidth={1.3} /></span><strong>Composition preview</strong><p>Your motion guide is prepared automatically.</p></div>}
          {step === 2 && output && <video key={output} aria-label="Generated video" src={assetUrl(output)} controls playsInline />}
        </section>
        </div>
        <section className="output-step-content" aria-labelledby="output-step-title">
          <h2 id="output-step-title" tabIndex={-1} ref={heading}>{step === 1 ? 'Create the look' : pending ? 'Generating video' : output ? 'Video ready' : 'Generate video'}</h2>
          {step === 1 && <>
            <p className="output-copy">Set the look while your motion guide prepares.</p>
            {s.phoneControl && <div className="output-attention"><p>Finish phone control to use your saved camera motion.</p><button className="button secondary" onClick={phoneCamera.stop}>Stop phone control</button></div>}
            {!s.project.objects.some(o => !o.hidden) && <p className="inline-error">Add a visible object in the editor to prepare your motion guide.</p>}
            {capabilities && !capabilities.videoExport && <p className="inline-error">Video export is unavailable on the server. Install the video encoder and restart the server.</p>}
            {busy && !pending && <div className="output-progress" role="status"><progress max={s.project.duration} value={s.exporting ? s.time : s.project.duration} /><p>{s.exporting ? `Preparing motion guide: ${s.time.toFixed(1)} / ${s.project.duration} seconds. Keep this tab visible.` : 'Preparing your motion guide…'}</p></div>}
            {currentGuide && <p className="output-note" role="status">Motion guide ready. Reused until your scene changes.</p>}
            {!busy && error && !pending && !output && <button className="button secondary" onClick={() => void capture()}>Retry preparation</button>}
            <OutputPromptField target="video" title={<span className="field-label">Direction</span>} value={prompt} onChange={updateDirection} configured={!!capabilities?.gemini} disabled={pending} optimizeDisabled={!currentGuide || busy} onBusyChange={setPromptBusy} />
          </>}
          {generation && <OutputImages hidden={step !== 1} configured={!!capabilities?.gemini} disabled={busy || pending || !!stale || promptBusy} prompt={prompt} continueDisabled={!canReviewGeneration} onContinue={() => setStep(2)} onBusyChange={setImageBusy} />}
          {step === 1 && <>
            <div className="output-references"><h3>Video references <span>{references.length} / 9</span></h3>{references.length > 0 && <div className="reference-strip">{references.map((id, i) => <div key={id}><img src={assetUrl(id)} alt={`Video reference ${i + 1}`} /><button aria-label={`Remove video reference ${i + 1}`} disabled={busy || pending || imageBusy} onClick={() => { const next = excludeVideoReference(studio.get().project, id); if (next) { studio.generation(next); void api.saveProject(studio.get().project).catch(cause => setError(cause.message)); } }}><X size={13} /></button></div>)}</div>}</div>
            {references.length > 9 && <p className="inline-error">Remove reference images to use nine or fewer.</p>}
            {staleBaseline && <p className="inline-error">Choose a baseline from the current preview before continuing.</p>}
          </>}
          {step === 2 && <>
            <label className="field-label">Video model<select aria-label="Video model" value={selectedModel.id} disabled={busy || hasRequest} onChange={e => { if (generation) studio.generation({ ...generation, videoModel: e.target.value as VideoModelId }); }}>{VIDEO_MODELS.map(model => <option key={model.id} value={model.id}>{modelOptionLabel(model)}</option>)}</select></label>
            <p className="output-note">{selectedModel.description} All models use your motion guide.</p>
            {retiredModel && <p className="output-note">This saved request used a removed model. New requests will use {selectedModel.name}.</p>}
            <label className="field-label">Resolution<select aria-label="Video resolution" value={resolution} disabled={busy || !!jobId || !!output} onChange={e => { if (generation) studio.generation({ ...generation, videoResolution: e.target.value as VideoResolution }); }}><option value="480p">480p · Faster drafts</option><option value="720p">720p · More detail</option></select></label>
            <p className="output-note">480p and shorter clips reduce generation time. Queue times vary.</p>
            <section className="output-cost" aria-label="Estimated video cost" aria-live="polite">
              <div><span>{hasRequest ? 'Estimate at submission' : 'Estimated cost'}</span><strong>{costLabel}</strong></div>
              <p>{costDescription}</p>
              {estimate && <p>Approximate video charge; image generation is separate. Final fal billing may vary. {retiredModel ? 'Pricing' : <a href={`https://fal.ai/models/${selectedModel.model}`} target="_blank" rel="noreferrer">Pricing</a>} checked {estimate.pricingCheckedAt}.</p>}
            </section>
            {stale && (jobId || output) && <p className="output-copy output-attention">This request uses an earlier version of your composition. Your request and any finished video stay available here.</p>}
            <dl className="output-summary"><div><dt>Video</dt><dd>{jobId || output ? resultDuration ?? '—' : s.project.duration}s · {job?.resolution ?? resolution} · 16:9</dd></div><div><dt>Audio</dt><dd>Off</dd></div><div><dt>References</dt><dd>{jobId ? job ? `${job.referenceAssetIds.length} images` : 'Checking…' : `${references.length} images`}</dd></div></dl>
            <OutputPromptField target="video" title={<span className="field-label">Direction</span>} value={prompt} onChange={updateDirection} configured={!!capabilities?.gemini} disabled={pending} optimizeDisabled={!currentGuide || busy} onBusyChange={setPromptBusy} />
            {!jobId && !output && <>
              {!currentGuide && <p className="output-note">Waiting for the current motion guide.</p>}
              {s.project.demo && <div className="output-attention"><p>Turn off Demo mode to generate. Your animation stays intact.</p><button className="button secondary" onClick={studio.disableDemo}>Turn off Demo mode</button></div>}
              {!validDuration && <p className="inline-error">{selectedModel.name} needs a whole duration of {selectedModel.minDuration}–{selectedModel.maxDuration} seconds. Adjust the timeline or choose another model.</p>}
              {references.length > selectedModel.maxReferences && <p className="inline-error">{selectedModel.name} accepts up to {selectedModel.maxReferences} images. Remove extra video references in Direction or choose another model.</p>}
              {capabilities && !videoConfigured && <p className="inline-error">Set FAL_KEY on the server, then restart it.</p>}
              <button className="button primary wide" disabled={busy || !canGenerate} onClick={generate}><ServiceIcon service="fal" />Generate with {selectedModel.name}</button>
              <p className="output-note">Uses fal credits. Sends your motion guide{baseline ? ', chosen baseline' : ''} and references.</p>
            </>}
    {pending && !job && <section className="job-status" aria-live="polite"><strong>{missingJob ? 'Submission not confirmed' : 'Checking saved request…'}</strong>{missingJob && <><p className="panel-copy">The server has no record of this request yet. Retry with the saved ID to avoid creating a duplicate.</p><button className="button secondary" disabled={busy || !!stale || !generation?.instructions} onClick={() => submit(s.project, jobId!, generation!.instructions!)}>Retry same request</button>{stale && <p className="panel-copy">Undo scene changes to retry this guide. Status checks will continue.</p>}</>}</section>}
    {job && <section className="job-status" aria-label="Generation status" aria-live="polite"><strong>{labels[job.status]}</strong><small>Request {job.id.slice(0, 8)}</small>{job.error && <p className="inline-error">{job.error}</p>}{job.status === 'failed' && !output && <button className="button secondary" onClick={restart}>Start another request</button>}</section>}
    {output && <>
      <a className="button primary wide download-link" href={assetUrl(output, true)} download><Download size={15} />Download video</a>
      <button className="button secondary wide" disabled={busy || pending || !canGenerate} onClick={() => void generate()}><RotateCw size={15} />Regenerate video{nextEstimate && ` · ~${formatVideoCost(nextEstimate)}`}</button>
      <p className="output-note">Edit the direction above or open Direction to change the visual references. Regenerate uses your latest edits. Your previous video stays available until the new one is ready.</p>
      {!pending && !canGenerate && <p className="output-note">{stale ? 'The scene changed. Edit settings to prepare a new motion guide.' : !ready ? 'Waiting for the motion guide to load.' : !videoConfigured ? 'Connect fal to regenerate.' : imageBusy ? 'Reference images are still being prepared. Open Direction to check progress.' : promptBusy ? 'Waiting for direction optimization.' : !prompt.trim() ? 'Enter a direction before regenerating.' : 'Open Direction to review the video requirements.'}</p>}
      <button className="text-link" disabled={busy || pending} onClick={restart}>Edit settings</button>
    </>}
    {pending && <p className="output-note">You can return to the editor. Your saved request will still be here when you come back.</p>}
          </>}
          {error && <p role="alert" className="inline-error">{error}</p>}
          {connectionError ? <div className="output-attention" role="alert"><p>{connectionError}</p><button className="button secondary" onClick={() => setConnectionVersion(value => value + 1)}>Retry connection</button></div> : !capabilities && <p className="output-note" role="status">Checking output connection…</p>}
        </section>
      </div>
    </main>
  </div>;
}
