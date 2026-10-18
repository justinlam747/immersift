import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { COMPOSITION_DURATIONS, compositionRulerTicks } from '../core/composition';
import { ArrowLeft, Diamond, DiamondPlus, Timer, Trash2 } from 'lucide-react';
import { BONES, clipSceneTime, getSceneCamera, hasTarget, motionSceneTime, type Channel, type Track, type Keyframe } from '../core/project';
import { studio, useStudioFields } from '../core/store';
import AnimationTimeline from './AnimationTimeline';
import VelocityTimeline from './VelocityTimeline';
import TimelineTransport from './TimelineTransport';
import TimelineModeSelect from './TimelineModeSelect';
import TimelineObjectSelect from './TimelineObjectSelect';
import ValueTimeline from './ValueTimeline';
import { TimelinePlayhead } from './TimelineClock';

function Lane({ target, channel, label, track, duration, offset }: { target: string; channel: Channel; label: string; track?: Track; duration: number; offset: number }) {
  const s = useStudioFields('selected', 'channel', 'selectedKey');
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; time: number; width: number; active: boolean } | null>(null);
  const selected = s.selected === target && s.channel === channel;
  function down(event: React.PointerEvent, key: Keyframe) {
    event.stopPropagation(); event.preventDefault();
    studio.select(target, channel, 'keyframe'); studio.seek(key.time + offset); studio.patch({ selectedKey: key.id });
    drag.current = { id: key.id, x: event.clientX, time: key.time, width: rail.current!.getBoundingClientRect().width, active: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: React.PointerEvent) {
    const d = drag.current; if (!d) return;
    if (!d.active && Math.abs(event.clientX - d.x) < 3) return;
    if (!d.active) { studio.begin(); d.active = true; }
    studio.moveKey(d.id, offset + Math.max(0, Math.min(duration, d.time + (event.clientX - d.x) / d.width * duration)));
  }
  function up() { if (drag.current?.active) studio.end(); drag.current = null; }
  return <div className={`timeline-lane ${selected ? 'lane-selected' : ''}`}>
    <button className="lane-label" onClick={() => studio.select(target, channel, 'keyframe')}><span className={`track-dot ${channel}`} /><span>{label}</span><span className="lane-count">{track?.keys.length || <span className="muted">&mdash;</span>}</span></button>
    <div ref={rail} className="lane-rail" onPointerDown={event => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect(); studio.select(target, channel, 'keyframe'); studio.seek(offset + (event.clientX - rect.left) / rect.width * duration);
    }}>
      <div className="lane-line" />
      {track?.keys.map(key => <button key={key.id} className={`keyframe ${s.selectedKey === key.id ? 'key-selected' : ''}`} style={{ left: `${key.time / duration * 100}%` }}
        aria-label={`${label} key at ${key.time.toFixed(2)} seconds`} title={`${key.time.toFixed(2)}s / ${key.ease}. Drag to retime.`}
        onPointerDown={e => down(e, key)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); studio.select(target, channel, 'keyframe'); studio.seek(key.time + offset); studio.patch({ selectedKey: key.id }); }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); studio.select(target, channel, 'keyframe'); studio.seek(key.time + offset); studio.moveKey(key.id, offset + key.time + (e.key === 'ArrowRight' ? 1 : -1) / 30); }
        }}><Diamond size={11} fill="currentColor" /></button>)}
    </div>
  </div>;
}

export default function Timeline({ collapsed = false, onOpenKeys }: { collapsed?: boolean; onOpenKeys?: () => void }) {
  const s = useStudioFields('selected', 'channel', 'selectedKey', 'timelineMode', 'project', 'objectId', 'editingClip', 'playing', 'workflowPlaybackDuration');
  const [view, setView] = useState<'auto' | 'blocks' | 'keys'>('auto');
  const graphMode = s.timelineMode !== 'keys';
  const camera = getSceneCamera(s.project, s.objectId);
  const clip = s.project.clips?.find(value => value.id === s.editingClip);
  const showBlocks = !clip && (view === 'blocks' || view === 'auto' && !!(s.project.clips?.length || (!s.project.tracks.length && !camera)));
  useEffect(() => { if (!showBlocks) onOpenKeys?.(); }, [showBlocks, onOpenKeys]);
  const duration = clip?.duration ?? s.project.duration, offset = clip?.start ?? 0;
  const tracks = useMemo(() => graphMode ? [] : clip ? clip.tracks.map(track => ({ ...track,
    keys: track.keys.map(key => ({ ...key, time: clipSceneTime(clip, key.time) - clip.start })).filter(key => key.time >= -1e-8 && key.time <= duration + 1e-8) }))
    : s.project.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, time: motionSceneTime(s.project, key.time, track.objectId) })) })), [s.project, clip, duration, graphMode]);
  if (collapsed) return null;
  if (s.workflowPlaybackDuration !== undefined) return <section className="timeline" aria-label="Workflow video timeline">
    <div className="timeline-toolbar"><TimelineTransport keyTimes={[]} duration={s.workflowPlaybackDuration} offset={0} /></div>
    <TimelinePlayhead duration={s.workflowPlaybackDuration} />
  </section>;
  if (showBlocks) return <AnimationTimeline onManual={() => { studio.patch({ positionMode: 'keyframe' }); setView('keys'); }} />;
  const selectedBone = s.selected === 'model' ? 'chest' : s.selected;
  const boneName = BONES.find(b => b.id === selectedBone)?.name ?? 'Chest';
  const lanes: { target: string; channel: Channel; label: string }[] = clip ? tracks.map(track => ({ target: track.target, channel: track.channel,
    label: track.target === 'model' ? track.channel[0].toUpperCase() + track.channel.slice(1) : BONES.find(bone => bone.id === track.target)?.name ?? track.target })) : [
    { target: 'model', channel: 'position', label: 'Position' },
    { target: 'model', channel: 'rotation', label: 'Rotation' },
    ...(camera ? [] : [{ target: 'model', channel: 'scale' as const, label: 'Scale' }]),
    ...(s.project.objects.find(o => o.id === s.objectId)?.kind === 'humanoid' ? [{ target: selectedBone, channel: 'rotation' as const, label: boneName }] : []),
  ];
  const selectedKey = tracks.flatMap(t => t.keys).find(k => k.id === s.selectedKey);
  const keyTimes = [...new Set(tracks.filter(t => t.objectId === s.objectId && t.target === s.selected && t.channel === s.channel).flatMap(t => t.keys.map(k => k.time)))].sort((a, b) => a - b);
  return <section className={`timeline${clip ? ' clip-keyframe-editor' : ''}${graphMode ? ' velocity-timeline' : ''}`} aria-label={clip ? `${clip.name} keyframes` : camera ? `${camera.name} animation timeline` : 'Model animation timeline'} style={{ '--timeline-duration': duration } as CSSProperties}>
    <div className="clip-breadcrumb"><button onClick={() => { studio.patch({ editingClip: null, positionMode: 'global', selectedKey: null, selectedVelocityKey: null, timelineMode: 'keys', selectionActive: false }); setView('blocks'); }}><ArrowLeft size={14} />All blocks</button><strong>{clip?.name ?? 'Manual keyframes'}</strong><span>{clip ? 'Edits affect this block only' : 'Scene keys'}</span></div>
    {s.timelineMode === 'value' ? <ValueTimeline /> : s.timelineMode === 'velocity' ? <VelocityTimeline /> : <><div className="timeline-toolbar">
      <TimelineTransport keyTimes={keyTimes} duration={duration} offset={offset} />
      <div className="timeline-actions"><button className="button key-button timeline-icon-action" aria-label="Add key" title="Add key at the playhead" onClick={studio.addKey} disabled={!hasTarget(s.project, s.objectId) || s.playing}><DiamondPlus size={17} /></button></div>
      <TimelineModeSelect />
      {!clip && <label className="duration-label" title="Timeline duration"><Timer size={15} aria-hidden="true" /><select aria-label="Timeline duration" value={s.project.duration} onChange={e => studio.duration(Number(e.target.value))}>{COMPOSITION_DURATIONS.map(n => <option key={n} value={n}>{n} s</option>)}</select></label>}
    </div>
    <div className="timeline-content"><div className="timeline-tracks">
      <div className="timeline-ruler"><div className="ruler-label">{clip ? 'Keyframes' : <TimelineObjectSelect />}</div><div className="ruler-ticks">{compositionRulerTicks(duration).map(time => <span key={time} style={{ left: `${time / duration * 100}%` }}>{time}<small>s</small></span>)}</div></div>
      <div className="lanes">{lanes.map(lane => <Lane key={`${lane.target}:${lane.channel}`} {...lane} duration={duration} offset={offset} track={tracks.find(t => t.objectId === s.objectId && t.target === lane.target && t.channel === lane.channel)} />)}</div>
      <TimelinePlayhead duration={duration} offset={offset} />
    </div>
    </div>
    <div className="timeline-footer"><span>{selectedKey ? `Key at ${selectedKey.time.toFixed(2)}s` : 'Select a key to edit'}</span><button className="icon-button" aria-label="Delete key" title="Delete selected key (Delete / Backspace)" disabled={!selectedKey} onClick={studio.deleteKey}><Trash2 size={15} /></button></div></>}
  </section>;
}
