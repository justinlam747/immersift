import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ArrowLeft, ArrowRight, Camera, Clapperboard, Layers, Plus, Scissors, Trash2 } from 'lucide-react';
import { compositionRulerTicks } from '../core/composition';
import { sceneCameras, type Project, type ShotClip } from '../core/project';
import { appendShot, createShotSequence, deleteShot, moveShot, setShotCamera, shotAt, splitShot, trimShot } from '../core/shots';
import { studio, useStudio, useStudioFields, type EditorState } from '../core/store';
import { TimelinePlayhead } from './TimelineClock';
import TimelineTransport from './TimelineTransport';
import './shot-timeline.css';

const FRAME = 1 / 30;

function perform(action: () => void) {
  try { action(); }
  catch (error) { studio.patch({ status: error instanceof Error ? error.message : 'The shot could not be edited.' }); }
}
const editSequence = (edit: (project: Project) => Project) => perform(() => studio.editShots(edit));

function splitTarget(state: EditorState) {
  if (state.playing || state.exporting || state.phoneControl || state.preview || state.project.workflow?.nodes.some(node => node.execution || node.status === 'running')) return;
  const target = shotAt(state.project, state.time);
  return target && state.time - target.start >= FRAME - 1e-6 && target.start + target.shot.duration - state.time >= FRAME - 1e-6 ? target : undefined;
}

function SplitShotButton({ onSplit }: { onSplit: () => void }) {
  const enabled = useStudio(value => !!splitTarget(value));
  return <button className="button secondary shot-action" aria-label="Split shot" aria-keyshortcuts="Control+k Meta+k" title="Split shot at playhead (Ctrl/Cmd+K)" disabled={!enabled} onClick={onSplit}><Scissors size={16} />Split shot</button>;
}

function ShotBlock({ shot, start, duration, selected, disabled, onSelect, onDrop }: {
  shot: ShotClip; start: number; duration: number; selected: boolean; disabled: boolean;
  onSelect: (id: string) => void; onDrop: (source: string, target: string) => void;
}) {
  const drag = useRef<{ x: number; width: number; timelineDuration: number; sourceStart: number; sourceEnd: number; edge: 'in' | 'out'; active: boolean } | null>(null);
  function down(event: PointerEvent, edge: 'in' | 'out') {
    if (disabled || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); onSelect(shot.id);
    drag.current = { x: event.clientX, width: event.currentTarget.closest('.shot-rail')!.getBoundingClientRect().width, timelineDuration: duration, sourceStart: shot.sourceStart, sourceEnd: shot.sourceEnd, edge, active: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent) {
    const value = drag.current;
    if (!value?.width || !value.active && Math.abs(event.clientX - value.x) < 3) return;
    if (!value.active) { studio.begin(); value.active = true; }
    const delta = Math.round((event.clientX - value.x) / value.width * value.timelineDuration * 30) / 30;
    const sourceStart = value.edge === 'in' ? Math.max(0, Math.min(value.sourceEnd - FRAME, value.sourceStart + delta)) : value.sourceStart;
    const sourceEnd = value.edge === 'out' ? Math.max(value.sourceStart + FRAME, Math.min(shot.composition.duration, value.sourceEnd + delta)) : value.sourceEnd;
    editSequence(project => trimShot(project, shot.id, sourceStart, sourceEnd));
  }
  function up() { if (drag.current?.active) studio.end(); drag.current = null; }
  function trimKey(event: KeyboardEvent, edge: 'in' | 'out') {
    if (disabled || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation(); onSelect(shot.id);
    const delta = event.key === 'ArrowLeft' ? -FRAME : FRAME;
    const sourceStart = edge === 'in' ? Math.max(0, Math.min(shot.sourceEnd - FRAME, shot.sourceStart + delta)) : shot.sourceStart;
    const sourceEnd = edge === 'out' ? Math.max(shot.sourceStart + FRAME, Math.min(shot.composition.duration, shot.sourceEnd + delta)) : shot.sourceEnd;
    editSequence(project => trimShot(project, shot.id, sourceStart, sourceEnd));
  }
  const edgeEvents = { onPointerMove: move, onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up };
  return <div className={`shot-block${selected ? ' is-selected' : ''}`} role="button" tabIndex={0} draggable={!disabled}
    aria-label={`${shot.name} shot`} aria-pressed={selected} aria-disabled={disabled}
    title={`${shot.name} · ${shot.duration.toFixed(2)} s. Double-click to edit its camera and motion. Drag to reorder; drag either edge to trim.`}
    style={{ left: `${start / duration * 100}%`, width: `${shot.duration / duration * 100}%` }}
    onClick={event => {
      onSelect(shot.id);
      if (!disabled) { const rect = event.currentTarget.getBoundingClientRect(); studio.seek(start + Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * shot.duration); }
    }}
    onDoubleClick={() => { if (!disabled) perform(() => studio.openShot(shot.id)); }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (event.key === 'Enter' && !disabled) { event.preventDefault(); event.stopPropagation(); perform(() => studio.openShot(shot.id)); }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !disabled) { event.preventDefault(); event.stopPropagation(); onSelect(shot.id); editSequence(project => moveShot(project, shot.id, event.key === 'ArrowLeft' ? -1 : 1)); }
      if ((event.key === 'Delete' || event.key === 'Backspace') && !disabled) { event.preventDefault(); event.stopPropagation(); editSequence(project => deleteShot(project, shot.id)); }
    }}
    onDragStart={event => {
      if (drag.current) { event.preventDefault(); return; }
      onSelect(shot.id); event.dataTransfer.setData('application/x-immersift-shot', shot.id); event.dataTransfer.effectAllowed = 'move';
    }}
    onDragOver={event => { if (!disabled && event.dataTransfer.types.includes('application/x-immersift-shot')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
    onDrop={event => { event.preventDefault(); const id = event.dataTransfer.getData('application/x-immersift-shot'); if (!disabled && id) onDrop(id, shot.id); }}>
    <span className="shot-block-label"><Clapperboard size={14} /><span>{shot.name}<small>{shot.sourceStart.toFixed(2)}–{shot.sourceEnd.toFixed(2)} s</small></span><small>{shot.duration.toFixed(2)} s</small></span>
    <button className="shot-trim in" aria-label={`Trim start of ${shot.name}`} title="Drag to trim the source start, or use Left and Right arrows" draggable={false} disabled={disabled} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => trimKey(event, 'in')} onPointerDown={event => down(event, 'in')} {...edgeEvents} />
    <button className="shot-trim out" aria-label={`Trim end of ${shot.name}`} title="Drag to trim the source end, or use Left and Right arrows" draggable={false} disabled={disabled} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => trimKey(event, 'out')} onPointerDown={event => down(event, 'out')} {...edgeEvents} />
  </div>;
}

export default function ShotTimeline({ selectedId, onSelect: setSelectedId }: { selectedId?: string; onSelect: (id: string | undefined) => void }) {
  const s = useStudioFields('project', 'playing', 'exporting', 'phoneControl', 'preview');
  const locked = s.playing || s.exporting || !!s.phoneControl || !!s.preview || !!s.project.workflow?.nodes.some(node => node.execution || node.status === 'running');
  const shots = s.project.shots ?? [];
  const selected = shots.find(shot => shot.id === selectedId) ?? shots[0];
  let cursor = 0;
  const sequence = shots.map(shot => { const start = cursor; cursor += shot.duration; return { shot, start }; });
  const duration = cursor || s.project.duration;
  const selectedIndex = shots.findIndex(shot => shot.id === selected?.id);
  const cameras = sceneCameras(selected?.composition ?? s.project);
  function add() {
    editSequence(project => {
      const next = appendShot(project);
      setSelectedId(next.shots?.at(-1)?.id);
      return next;
    });
  }
  function split() {
    const current = studio.get(), target = splitTarget(current);
    if (!target) return;
    editSequence(project => {
      const next = splitShot(project, target.shot.id, current.time);
      setSelectedId(next.shots?.[target.index + 1]?.id);
      return next;
    });
  }
  function reorder(source: string, target: string) {
    editSequence(project => {
      let next = project;
      const from = shots.findIndex(shot => shot.id === source), to = shots.findIndex(shot => shot.id === target);
      if (from < 0 || to < 0) return project;
      const direction = to > from ? 1 : -1;
      for (let index = from; index !== to; index += direction) next = moveShot(next, source, direction);
      return next;
    });
  }
  if (!shots.length) return <section className="timeline shot-timeline" aria-label="Main edit timeline">
    <div className="shot-empty"><Layers size={24} /><div><strong>Build your main edit from shots</strong><p>Cut between camera shots in this environment. Open each shot to edit its camera and motion.</p></div><button className="button" onClick={() => editSequence(createShotSequence)} disabled={locked}><Plus size={15} />Create shot sequence</button></div>
  </section>;
  return <section className="timeline shot-timeline" aria-label="Main edit timeline" tabIndex={0} style={{ '--timeline-duration': duration } as CSSProperties} onKeyDown={event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k' || (event.target as HTMLElement).closest('input:not([type="range"]), textarea, select, [contenteditable="true"]')) return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) split();
  }}>
    <div className="timeline-toolbar">
      <TimelineTransport keyTimes={sequence.map(item => item.start)} duration={duration} offset={0} />
      <div className="timeline-actions"><SplitShotButton onSplit={split} /><button className="button secondary shot-action" onClick={add} disabled={locked}><Plus size={15} />Add shot</button></div>
    </div>
    <div className="timeline-content"><div className="timeline-tracks">
      <div className="timeline-ruler"><div className="ruler-label">Main edit</div><div className="ruler-ticks">{compositionRulerTicks(duration).map(time => <span key={time} style={{ left: `${time / duration * 100}%` }}>{Number(time.toFixed(2))}<small>s</small></span>)}</div></div>
      <div className="shot-lane"><div className="lane-label"><Camera size={14} /><span>Shots</span></div><div className="shot-rail" aria-label="Shot sequence track" onPointerDown={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); studio.seek((event.clientX - rect.left) / rect.width * duration); } }}>
        {sequence.map(({ shot, start }) => <ShotBlock key={shot.id} shot={shot} start={start} duration={duration} selected={selected?.id === shot.id} disabled={locked} onSelect={setSelectedId} onDrop={reorder} />)}
      </div></div><TimelinePlayhead duration={duration} />
    </div></div>
    {selected && <div className="shot-inspector" aria-label="Selected shot settings">
      <label className="shot-name"><span>Shot</span><input key={selected.id + selected.name} aria-label="Shot name" defaultValue={selected.name} disabled={locked} maxLength={80} onBlur={event => { const name = event.currentTarget.value.trim(); if (name && name !== selected.name) editSequence(project => ({ ...project, shots: project.shots?.map(shot => shot.id === selected.id ? { ...shot, name } : shot) })); else event.currentTarget.value = selected.name; }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
      {cameras.length > 1 && <label><span>Camera</span><select aria-label="Shot camera" value={selected.cameraId ?? cameras[0].id} disabled={locked} onChange={event => { const cameraId = event.currentTarget.value; editSequence(project => setShotCamera(project, selected.id, cameraId)); }}>{cameras.map(camera => <option key={camera.id} value={camera.id}>{camera.name}</option>)}</select></label>}
      <label><span>Source in</span><input key={`${selected.id}:in:${selected.sourceStart}`} type="number" aria-label="Shot source in" min={0} max={selected.sourceEnd - FRAME} step={FRAME} defaultValue={Number(selected.sourceStart.toFixed(3))} disabled={locked} onBlur={event => { const value = Number(event.currentTarget.value); if (event.currentTarget.value && Number.isFinite(value)) editSequence(project => trimShot(project, selected.id, Math.max(0, Math.min(selected.sourceEnd - FRAME, value)), selected.sourceEnd)); else event.currentTarget.value = selected.sourceStart.toFixed(3); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
      <label><span>Source out</span><input key={`${selected.id}:out:${selected.sourceEnd}`} type="number" aria-label="Shot source out" min={selected.sourceStart + FRAME} max={selected.composition.duration} step={FRAME} defaultValue={Number(selected.sourceEnd.toFixed(3))} disabled={locked} onBlur={event => { const value = Number(event.currentTarget.value); if (event.currentTarget.value && Number.isFinite(value)) editSequence(project => trimShot(project, selected.id, selected.sourceStart, Math.max(selected.sourceStart + FRAME, Math.min(selected.composition.duration, value)))); else event.currentTarget.value = selected.sourceEnd.toFixed(3); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
    </div>}
    <div className="timeline-footer"><span>Hard cuts · double-click a shot to edit its precomp</span><div className="key-options"><button className="icon-button" aria-label="Move shot earlier" title="Move selected shot earlier" disabled={locked || selectedIndex <= 0} onClick={() => selected && editSequence(project => moveShot(project, selected.id, -1))}><ArrowLeft size={15} /></button><button className="icon-button" aria-label="Move shot later" title="Move selected shot later" disabled={locked || selectedIndex < 0 || selectedIndex === shots.length - 1} onClick={() => selected && editSequence(project => moveShot(project, selected.id, 1))}><ArrowRight size={15} /></button><button className="button" disabled={!selected || locked} onClick={() => selected && perform(() => studio.openShot(selected.id))}><Layers size={14} />Edit shot</button><button className="icon-button" aria-label="Delete shot" title="Delete selected shot" disabled={!selected || locked} onClick={() => selected && editSequence(project => deleteShot(project, selected.id))}><Trash2 size={16} /></button></div></div>
  </section>;
}
