import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, Film, Pause, Play, Repeat2 } from 'lucide-react';
import { studio, useStudioFields } from '../core/store';
import Timeline from './Timeline';
import ShotTimeline from './ShotTimeline';
import { TimelineTimecode } from './TimelineClock';
import './timeline-design.css';

const MIN_HEIGHT = 180;

export default function TimelinePanel() {
  const s = useStudioFields('timelineMode', 'playing', 'project', 'loop', 'workflowPlaybackDuration', 'editingShotId', 'editingShotName');
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const [height, setHeight] = useState(220);
  const [maxHeight, setMaxHeight] = useState(500);
  const [collapsed, setCollapsed] = useState(true);
  const [view, setView] = useState<'shots' | 'motion'>('motion');
  const [selectedShot, setSelectedShot] = useState<string>();
  const hasShots = !!s.project.shots?.length;
  const showShots = !s.editingShotId && s.workflowPlaybackDuration === undefined && (hasShots || view === 'shots');
  const duration = s.workflowPlaybackDuration ?? (hasShots ? s.project.shots!.reduce((sum, shot) => sum + shot.duration, 0) : s.project.duration);
  const expandedHeight = Math.max(MIN_HEIGHT, Math.min(height, maxHeight));
  const expandForKeys = useCallback(() => setHeight(current => Math.max(current, 280)), []);

  useEffect(() => {
    if (s.timelineMode === 'value') setHeight(current => Math.max(current, 340));
  }, [s.timelineMode]);

  useEffect(() => { if (showShots) setHeight(current => Math.max(current, 280)); }, [showShots]);

  useLayoutEffect(() => {
    const editor = panel.current?.closest<HTMLElement>('.editor-main');
    if (!editor) return;
    editor.style.setProperty('--timeline-overlay-height', `calc(${collapsed ? 36 : expandedHeight}px + env(safe-area-inset-bottom))`);
    return () => { editor.style.removeProperty('--timeline-overlay-height'); };
  }, [collapsed, expandedHeight]);

  useEffect(() => {
    const parent = panel.current?.closest<HTMLElement>('.editor-main');
    if (!parent) return;
    const observer = new ResizeObserver(([entry]) => {
      const safeArea = panel.current ? parseFloat(getComputedStyle(panel.current).paddingBottom) || 0 : 0;
      setMaxHeight(Math.max(MIN_HEIGHT, Math.floor(entry.contentRect.height / 2) - safeArea));
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  function resize(next: number) { setHeight(Math.round(Math.max(MIN_HEIGHT, Math.min(maxHeight, next)))); }
  function stopResize() { drag.current = null; }

  return <div ref={panel} className={`timeline-panel${collapsed ? ' is-collapsed' : ''}`} style={{ '--timeline-height': `${expandedHeight}px` } as CSSProperties}>
    <div className="timeline-panel-header">
      <span className="timeline-panel-title"><Film size={13} />Timeline</span>
      {s.workflowPlaybackDuration === undefined && (s.editingShotId ? <div className="timeline-shot-breadcrumb"><button onClick={() => { try { studio.closeShot(); } catch (error) { studio.patch({ status: error instanceof Error ? error.message : 'The shot could not be closed.' }); } }} aria-label="Back to main edit"><ArrowLeft size={12} />Main edit</button><strong>{s.editingShotName ?? 'Shot'} · Precomp</strong></div> : <div className="timeline-level-tabs" aria-label="Timeline level"><button aria-pressed={showShots} onClick={() => setView('shots')}>Shots</button>{!hasShots && <button aria-pressed={!showShots} onClick={() => setView('motion')}>Motion</button>}</div>)}
      {collapsed && <div className="timeline-mini-transport">
        <button className="icon-button" aria-label={s.playing ? 'Pause timeline' : 'Play timeline'} title={s.playing ? 'Pause' : 'Play'} onClick={studio.togglePlay}>{s.playing ? <Pause size={13} /> : <Play size={13} />}</button>
        <TimelineTimecode duration={duration} compact />
        <button className={`icon-button ${s.loop ? 'is-on' : ''}`} aria-label="Loop timeline" aria-pressed={s.loop} title="Loop timeline" onClick={() => studio.patch({ loop: !s.loop })}><Repeat2 size={14} /></button>
      </div>}
      {!collapsed && <div className="timeline-resizer" role="separator" tabIndex={0} aria-label="Resize timeline" aria-orientation="horizontal" aria-valuemin={MIN_HEIGHT} aria-valuemax={maxHeight} aria-valuenow={expandedHeight} aria-controls="timeline-editor" title="Drag to resize timeline; use Up and Down arrows when focused"
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault(); event.currentTarget.focus();
          drag.current = { y: event.clientY, height: expandedHeight };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => { if (drag.current) resize(drag.current.height + drag.current.y - event.clientY); }}
        onPointerUp={stopResize} onPointerCancel={stopResize} onLostPointerCapture={stopResize}
        onKeyDown={event => {
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          resize(event.key === 'Home' ? MIN_HEIGHT : event.key === 'End' ? maxHeight : expandedHeight + (event.key === 'ArrowUp' ? 20 : -20));
        }}><span /></div>}
      <button className="icon-button timeline-collapse" aria-label={collapsed ? 'Expand timeline' : 'Minimize timeline'} title={collapsed ? 'Expand timeline' : 'Minimize timeline'} aria-expanded={!collapsed} aria-controls="timeline-editor" onClick={() => setCollapsed(value => !value)}>{collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
    </div>
    <div id="timeline-editor" className="timeline-editor" hidden={collapsed}>{showShots ? <ShotTimeline selectedId={selectedShot} onSelect={setSelectedShot} /> : <Timeline collapsed={collapsed} onOpenKeys={expandForKeys} />}</div>
  </div>;
}
