import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronLeft, ChevronRight, Clock3, LoaderCircle, PanelLeftClose, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { api } from '../core/api';
import type { EnvironmentJob } from '../core/environment';
import { formatDuration } from '../core/videoTiming';
import { useSceneKnowledge } from '../core/sceneKnowledgeSession';
import './output.css';
import './sceneGenerationProgress.css';

const stages = ['Submitting', 'Generating world', 'Downloading assets', 'Scene ready'];
export default function SceneGenerationProgress({ job, floating = false, onOpen }: { job: EnvironmentJob; floating?: boolean; onOpen?: () => void }) {
  const [observed, setObserved] = useState(job), [now, setNow] = useState(Date.now), [minimized, setMinimized] = useState(false), [delayed, setDelayed] = useState(false), [dismissed, setDismissed] = useState(false);
  const card = useRef<HTMLElement>(null);
  const header = useRef<HTMLDivElement>(null), tab = useRef<HTMLButtonElement>(null), wasDocked = useRef(false);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [dock, setDock] = useState({ edge: 'left', y: 16, shift: -400 });
  function moveTo(x: number, y: number) {
    const node = card.current, parent = node?.offsetParent as HTMLElement | null;
    if (!node || !parent) return;
    setPosition({ x: Math.max(8, Math.min(x, parent.clientWidth - node.offsetWidth - 8)), y: Math.max(8, Math.min(y, parent.clientHeight - node.offsetHeight - 8)) });
  }
  function collapse() {
    const node = card.current, parent = node?.offsetParent as HTMLElement | null;
    if (!node || !parent) return;
    const left = node.offsetLeft, top = node.offsetTop, right = left + node.offsetWidth;
    const edge = left + node.offsetWidth / 2 < parent.clientWidth / 2 ? 'left' : 'right';
    setDock({ edge, y: Math.max(8, Math.min(top + 16, parent.clientHeight - 128)), shift: edge === 'left' ? -right - 16 : parent.clientWidth - left + 16 });
    setMinimized(true);
  }
  useEffect(() => {
    if (!floating || !position) return;
    const parent = card.current?.offsetParent as HTMLElement | null;
    if (!parent) return;
    const observer = new ResizeObserver(() => moveTo(position.x, position.y));
    observer.observe(parent);
    if (card.current) observer.observe(card.current);
    return () => observer.disconnect();
  }, [floating, position?.x, position?.y]);
  useEffect(() => {
    if (minimized) tab.current?.focus({ preventScroll: true });
    else if (wasDocked.current) header.current?.focus({ preventScroll: true });
    wasDocked.current = minimized;
  }, [minimized]);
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
  return <div className={floating ? 'scene-monitor-layer' : undefined}>
    {floating && minimized && <button ref={tab} className={`scene-monitor-tab is-${dock.edge}`} style={{ top: `clamp(8px, ${dock.y}px, calc(100% - 128px))` }} aria-label="Expand scene progress" title="Show scene generation progress" onClick={() => setMinimized(false)}><span>Scene progress</span>{dock.edge === 'left' ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>}
    <section ref={card} className={`output-monitor scene-generation-monitor${floating ? ' output-floating-monitor scene-floating-monitor' : ''}${minimized ? ' is-docked' : ''}`} aria-label="Scene generation progress" aria-hidden={floating && minimized || undefined} inert={floating && minimized}
      style={floating ? { ...(position ? { left: position.x, top: position.y, bottom: 'auto' } : {}), '--scene-dock-shift': `${dock.shift}px` } as CSSProperties : undefined}>
    <div ref={header} className={`output-monitor-top${floating ? ' scene-monitor-drag' : ''}`} role={floating ? 'group' : undefined} tabIndex={floating ? 0 : undefined} aria-label={floating ? 'Move scene progress' : undefined} title={floating ? 'Drag to move; arrow keys move when focused' : undefined}
      onPointerDown={event => {
        if (!floating || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
        event.preventDefault(); event.stopPropagation();
        drag.current = { x: event.clientX, y: event.clientY, left: card.current!.offsetLeft, top: card.current!.offsetTop };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => { if (drag.current) { event.stopPropagation(); const start = drag.current; moveTo(start.left + event.clientX - start.x, start.top + event.clientY - start.y); } }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        if (!floating || event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const step = event.shiftKey ? 40 : 10;
        moveTo(card.current!.offsetLeft + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0), card.current!.offsetTop + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0));
      }}>
      {observed.status === 'completed' ? <Check size={16} /> : pending ? <LoaderCircle className="output-status-spinner" size={16} /> : <Clock3 size={16} />}
      <strong role="status">{observed.status === 'failed' ? 'Scene generation needs attention' : stages[stage]}</strong>
      <span className="output-monitor-total">{Number.isFinite(elapsed) ? `${formatDuration(elapsed)} elapsed` : 'Time not recorded'}</span>
      {floating && <button className="output-monitor-icon" aria-label="Minimize scene progress" title="Collapse to scene edge" onClick={collapse}>{dock.edge === 'left' ? <PanelLeftClose size={15} /> : <PanelRightClose size={15} />}</button>}
      {floating && !pending && <button className="output-monitor-icon" aria-label="Dismiss scene progress" onClick={() => setDismissed(true)}><X size={15} /></button>}
    </div>
      <p className="output-monitor-project">{observed.name} · World Labs</p>
      {pending && <div className="output-monitor-detail"><span>{estimate}</span>{stageStart && Number.isFinite(Date.parse(stageStart)) && <span className="output-stage-time">{formatDuration(now - Date.parse(stageStart))} in this stage</span>}</div>}
      {pending && stage === 1 && timing?.progressPercent !== undefined && <div className="scene-provider-progress"><progress aria-label="World Labs reported progress" value={timing.progressPercent} max={100} /><span>{timing.progressPercent}% reported</span></div>}
      <div className="scene-generation-stages">{stages.map((label, index) => <span key={label} className={index === stage ? 'is-current' : index < stage ? 'is-done' : ''}>{index < stage ? <Check size={11} /> : <i />}{label}</span>)}</div>
      {(stale || timing?.lastCheckedAt) && <p className="output-monitor-check">{stale ? 'Status checks delayed. Your saved request is retained.' : `Last provider check: ${new Date(timing!.lastCheckedAt!).toLocaleTimeString()}`}</p>}
      {observed.error && <p className="inline-error" role="alert">{observed.error}</p>}
      <details className="output-timing-details"><summary>Timing details</summary><p>ETA uses observed generation times from recent completed jobs of the same model and quality. It excludes asset downloads and is an estimate.</p>{observed.operationId && <p>World Labs operation: {observed.operationId}</p>}</details>
      {floating && <div className="output-monitor-actions"><button className="button secondary" onClick={onOpen}><PanelRightOpen size={14} />Open Scene Knowledge</button></div>}
  </section></div>;
}

export function SceneGenerationMonitor({ onOpen }: { onOpen: () => void }) {
  const { knowledge } = useSceneKnowledge();
  const job = knowledge.run?.job;
  return job && <SceneGenerationProgress key={job.id} job={job} floating onOpen={onOpen} />;
}
