import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Clock3, LoaderCircle, PanelRightOpen, X } from 'lucide-react';
import { api } from '../core/api';
import type { EnvironmentJob } from '../core/environment';
import { formatDuration } from '../core/videoTiming';
import { useSceneKnowledge } from '../core/sceneKnowledgeSession';
import './output.css';
import './sceneGenerationProgress.css';

const stages = ['Submitting', 'Generating world', 'Downloading assets', 'Scene ready'];
export default function SceneGenerationProgress({ job, floating = false, onOpen }: { job: EnvironmentJob; floating?: boolean; onOpen?: () => void }) {
  const [observed, setObserved] = useState(job), [now, setNow] = useState(Date.now), [minimized, setMinimized] = useState(false), [delayed, setDelayed] = useState(false), [dismissed, setDismissed] = useState(false);
  useEffect(() => { setObserved(job); }, [job]);
  useEffect(() => {
    if (job.status === 'completed' || job.terminalFailure) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const value = await api.environmentJobStatus(job.id, controller.signal);
        if (controller.signal.aborted) return;
        setObserved(value); setDelayed(false);
        if (value.status === 'completed' || value.terminalFailure) return;
      } catch { if (controller.signal.aborted) return; setDelayed(true); }
      timer = setTimeout(check, 3000);
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [job.id, job.status, job.terminalFailure]);
  const pending = !['completed', 'failed'].includes(observed.status);
  useEffect(() => { if (pending) { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); } }, [pending]);
  const timing = observed.monitor;
  const stage = observed.status === 'completed' ? 3 : timing?.stage === 'downloading' ? 2 : observed.status === 'submitting' ? 0 : 1;
  const elapsed = Math.max(0, (timing?.finishedAt ? Date.parse(timing.finishedAt) : now) - Date.parse(observed.createdAt));
  const generationElapsed = timing?.submittedAt ? Math.max(0, now - Date.parse(timing.submittedAt)) : 0;
  const stageStart = stage === 0 ? observed.createdAt : stage === 1 ? timing?.submittedAt : timing?.providerCompletedAt;
  const estimate = stage === 1 && timing?.estimateMinMs && timing.estimateMaxMs
    ? generationElapsed >= timing.estimateMaxMs ? 'Taking longer than estimated' : `Estimated ${formatDuration(Math.max(0, timing.estimateMinMs - generationElapsed))}–${formatDuration(timing.estimateMaxMs - generationElapsed)} remaining`
    : stage === 2 ? 'Finishing asset downloads' : 'ETA unavailable until enough comparable generations finish';
  const stale = delayed || !!timing?.lastCheckedAt && pending && stage === 1 && now - Date.parse(timing.lastCheckedAt) > 30000;
  if (floating && dismissed) return null;
  return <section className={`output-monitor scene-generation-monitor${floating ? ' output-floating-monitor scene-floating-monitor' : ''}${minimized ? ' is-minimized' : ''}`} aria-label="Scene generation progress">
    <div className="output-monitor-top">
      {observed.status === 'completed' ? <Check size={16} /> : pending ? <LoaderCircle className="output-status-spinner" size={16} /> : <Clock3 size={16} />}
      <strong role="status">{observed.status === 'failed' ? 'Scene generation needs attention' : stages[stage]}</strong>
      <span className="output-monitor-total">{Number.isFinite(elapsed) ? `${formatDuration(elapsed)} elapsed` : 'Time not recorded'}</span>
      {floating && <button className="output-monitor-icon" aria-label={minimized ? 'Expand scene progress' : 'Minimize scene progress'} onClick={() => setMinimized(value => !value)}>{minimized ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>}
      {floating && !pending && <button className="output-monitor-icon" aria-label="Dismiss scene progress" onClick={() => setDismissed(true)}><X size={15} /></button>}
    </div>
    {!minimized && <>
      <p className="output-monitor-project">{observed.name} · World Labs</p>
      {pending && <div className="output-monitor-detail"><span>{estimate}</span>{stageStart && Number.isFinite(Date.parse(stageStart)) && <span className="output-stage-time">{formatDuration(now - Date.parse(stageStart))} in this stage</span>}</div>}
      {pending && stage === 1 && timing?.progressPercent !== undefined && <div className="scene-provider-progress"><progress aria-label="World Labs reported progress" value={timing.progressPercent} max={100} /><span>{timing.progressPercent}% reported</span></div>}
      <div className="scene-generation-stages">{stages.map((label, index) => <span key={label} className={index === stage ? 'is-current' : index < stage ? 'is-done' : ''}>{index < stage ? <Check size={11} /> : <i />}{label}</span>)}</div>
      {(stale || timing?.lastCheckedAt) && <p className="output-monitor-check">{stale ? 'Status checks delayed. Your saved request is retained.' : `Last provider check: ${new Date(timing!.lastCheckedAt!).toLocaleTimeString()}`}</p>}
      {observed.error && <p className="inline-error" role="alert">{observed.error}</p>}
      <details className="output-timing-details"><summary>Timing details</summary><p>ETA uses observed generation times from recent completed jobs of the same model and quality. It excludes asset downloads and is an estimate.</p>{observed.operationId && <p>World Labs operation: {observed.operationId}</p>}</details>
      {floating && <div className="output-monitor-actions"><button className="button secondary" onClick={onOpen}><PanelRightOpen size={14} />Open Scene Knowledge</button></div>}
    </>}
  </section>;
}

export function SceneGenerationMonitor({ onOpen }: { onOpen: () => void }) {
  const { knowledge } = useSceneKnowledge();
  const job = knowledge.run?.job;
  return job && <SceneGenerationProgress key={job.id} job={job} floating onOpen={onOpen} />;
}
