import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Clock3, Download, ExternalLink, LoaderCircle, PanelRightOpen, X } from 'lucide-react';
import { assetUrl } from '../core/api';
import { formatDuration, videoTimings } from '../core/videoTiming';
import { type OutputSession, type OutputStage, outputPending, setOutputMonitorPreferences } from '../core/outputSession';

const names: Record<OutputStage, string> = {
  loading: 'Loading composition', rendering: 'Rendering motion guide', encoding: 'Encoding motion guide',
  uploading: 'Uploading motion guide', submitting: 'Submitting saved composition', queued: 'Queued with provider',
  processing: 'Generating your video', downloading: 'Downloading and saving your video', ready: 'Video ready', failed: 'Generation failed',
};
export function outputStageLabel(session: OutputSession) {
  if (session.missing) return 'Submission not confirmed';
  if (session.stage === 'ready' && session.mode === 'prepare') return 'Motion guide ready';
  if (session.stage === 'failed' && (session.mode === 'prepare' || !session.submitted)) return 'Preparation failed';
  return names[session.stage];
}
function stageStartedAt(session: OutputSession) {
  const job = session.job;
  return session.stage === 'queued' ? job?.submittedAt ?? session.stageStartedAt
    : session.stage === 'processing' ? job?.runningAt ?? session.stageStartedAt
      : session.stage === 'downloading' ? job?.providerCompletedAt ?? session.stageStartedAt : session.stageStartedAt;
}
export default function OutputProgress({ session, floating = false, onOpen }: { session: OutputSession; floating?: boolean; onOpen?: () => void }) {
  const pending = outputPending(session), [now, setNow] = useState(Date.now);
  const minimized = floating && !!session.monitor?.minimized, dismissed = !!session.monitor?.dismissed;
  useEffect(() => {
    setNow(Date.now());
  }, [session.id]);
  useEffect(() => { if (pending) { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); } }, [pending]);
  const end = pending ? now : Date.parse(session.job?.finishedAt ?? session.finishedAt ?? session.stageStartedAt);
  const total = !pending && session.job && !session.job.finishedAt && !session.stages.loading ? null : formatDuration(end - Date.parse(session.startedAt));
  const elapsed = formatDuration(end - Date.parse(stageStartedAt(session)));
  const queue = session.job?.queuePosition, output = session.job?.outputAssetId ?? (session.mode === 'generate' ? session.project.generation?.outputAssetId : undefined);
  const checkAt = session.job?.lastCheckedAt ?? session.lastSuccessfulCheck;
  const delayed = !!checkAt && pending && now - Date.parse(checkAt) > 30_000;
  const icon = pending ? delayed ? <Clock3 size={16} /> : <LoaderCircle className="output-status-spinner" size={16} /> : session.stage === 'ready' ? <Check size={16} /> : <Clock3 size={16} />;
  const timing = session.job ? videoTimings(session.job, now) : null;
  const frameProgress = session.stage === 'rendering' && session.total !== undefined;
  const lastStage = session.stage === 'failed' ? session.stages.downloading ? 'downloading' : session.stages.processing ? 'processing' : session.stages.queued ? 'queued' : 'loading' : session.stage;
  const stageOrder = session.mode === 'prepare' ? session.stage === 'ready' ? 1 : 0 : lastStage === 'ready' ? 3 : ['processing', 'downloading'].includes(lastStage) ? 2 : lastStage === 'queued' ? 1 : 0;
  if (floating && dismissed) return null;
  return <section className={`output-monitor${floating ? ' output-floating-monitor' : ''}${minimized ? ' is-minimized' : ''}`} aria-label={floating ? 'Generation progress' : 'Generation status'}>
    <div className="output-monitor-top">
      {icon}<strong role="status">{outputStageLabel(session)}</strong>
      <span className="output-monitor-total" aria-label="Total elapsed time">{total ? `${total} elapsed` : 'Time not recorded'}</span>
      {floating && <button className="output-monitor-icon" aria-label={minimized ? 'Expand generation progress' : 'Minimize generation progress'} title={minimized ? 'Expand progress' : 'Minimize progress'} onClick={() => setOutputMonitorPreferences({ minimized: !minimized })}>{minimized ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>}
      {floating && !pending && !minimized && <button className="output-monitor-icon" aria-label="Dismiss generation progress" onClick={() => setOutputMonitorPreferences({ dismissed: true })}><X size={15} /></button>}
    </div>
    {!minimized && <>
      {floating && <p className="output-monitor-project">{session.project.name}</p>}
      <div className="output-monitor-detail">
        {frameProgress ? <span>{session.completed ?? 0} / {session.total} frames</span> : session.stage === 'queued' && queue !== undefined ? <span>Provider queue position: {queue + 1}</span> : <span>{session.stage === 'ready' ? session.mode === 'prepare' ? 'Saved composition prepared' : 'Saved to your project' : 'Saved composition'}</span>}
        {pending && <span className="output-stage-time">{elapsed} in this stage</span>}
      </div>
      {frameProgress && <progress aria-label="Motion guide frames rendered" max={session.total} value={session.completed ?? 0} />}
      {pending && ['loading', 'rendering', 'encoding', 'uploading'].includes(session.stage) && <p className="output-monitor-check">Keep this browser session open. Editing and closing Output are available.</p>}
      <div className="output-stage-path" aria-label="Generation stages">
        {(session.mode === 'prepare' ? ['Prepare', 'Ready'] : ['Prepare', 'Queue', 'Generate', 'Ready']).map((label, index) => {
          return <span key={label} className={index < stageOrder || session.stage === 'ready' ? 'is-complete' : index === stageOrder && pending ? 'is-current' : ''}>{index < stageOrder || session.stage === 'ready' ? <Check size={11} /> : <i />}{label}</span>;
        })}
      </div>
      {checkAt && pending && <p className="output-monitor-check">{delayed ? 'Status checks delayed. Your saved request is still being checked.' : <>Last successful check <time dateTime={checkAt}>{new Date(checkAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time></>}</p>}
      {!floating && <details className="output-timing-details"><summary>Timing details</summary>{Object.entries(session.stages).filter(([name]) => ['loading', 'rendering', 'encoding', 'uploading'].includes(name)).map(([name, value]) => <p key={name}>{names[name as OutputStage]}: {formatDuration(Date.parse(value.finishedAt ?? (pending ? new Date(now).toISOString() : session.finishedAt ?? session.stageStartedAt)) - Date.parse(value.startedAt))}</p>)}{timing && <><p>Upload & submission: {timing.upload ?? 'Not recorded'} · Queue: {timing.queue ?? 'Not recorded'} · Generation: {timing.generation ?? 'Not recorded'} · Download & save: {timing.download ?? 'Not recorded'}</p><p>Provider stage boundaries are observed during status checks.</p>{session.job?.requestId && <p>Provider request: {session.job.requestId}</p>}<small>Saved request {session.id.slice(0, 8)}</small></>}</details>}
      {session.error && <p className="inline-error" role={session.stage === 'failed' ? 'alert' : undefined}>{session.error}</p>}
    </>}
    {floating && !minimized && <div className="output-monitor-actions"><button className="button secondary" onClick={onOpen}><PanelRightOpen size={14} />Open Output</button>{output && session.stage === 'ready' && <><a href={assetUrl(output)} target="_blank" rel="noreferrer" aria-label="Open generated video"><ExternalLink size={14} />Open</a><a href={assetUrl(output, true)} download aria-label="Download generated video"><Download size={14} /></a></>}</div>}
  </section>;
}
