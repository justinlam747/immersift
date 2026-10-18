import { useRef, type CSSProperties } from 'react';
import { Box, Camera, Diamond, Play, Pause, Repeat2, Scissors, Timer, Trash2, UserRound } from 'lucide-react';
import { validateAnimation } from '../core/clips';
import { isSceneCamera, motionSceneTime, sceneCameras, type AnimationClip } from '../core/project';
import { studio, useStudio, useStudioFields } from '../core/store';
import { TimelinePlayhead, TimelineTimecode } from './TimelineClock';

function ClipBlock({ clip, duration }: { clip: AnimationClip; duration: number }) {
  const s = useStudioFields('selectedClip');
  const drag = useRef<{ x: number; start: number; duration: number; width: number; mode: 'move' | 'left' | 'right'; active: boolean } | null>(null);
  function down(event: React.PointerEvent, mode: 'move' | 'left' | 'right') {
    event.stopPropagation(); event.preventDefault(); studio.selectClip(clip.id);
    const rail = event.currentTarget.closest('.clip-rail')!;
    drag.current = { x: event.clientX, start: clip.start, duration: clip.duration, width: rail.getBoundingClientRect().width, mode, active: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: React.PointerEvent) {
    const value = drag.current; if (!value || !value.width) return;
    if (!value.active && Math.abs(event.clientX - value.x) < 3) return;
    if (!value.active) { studio.begin(); value.active = true; }
    const delta = Math.round((event.clientX - value.x) / value.width * duration * 30) / 30;
    if (value.mode === 'move') studio.transformClip(clip.id, Math.max(0, Math.min(duration - value.duration, value.start + delta)), value.duration);
    else if (value.mode === 'right') studio.transformClip(clip.id, value.start, Math.max(1 / 30, Math.min(duration - value.start, value.duration + delta)));
    else {
      const start = Math.max(0, Math.min(value.start + value.duration - 1 / 30, value.start + delta));
      studio.transformClip(clip.id, start, value.start + value.duration - start);
    }
  }
  function up() { if (drag.current?.active) studio.end(); drag.current = null; }
  const events = { onPointerMove: move, onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up };
  return <div className={`animation-block${s.selectedClip === clip.id ? ' is-selected' : ''}`} role="button" tabIndex={0} aria-label={`${clip.name} animation block`} aria-pressed={s.selectedClip === clip.id} title={`${clip.name} · ${clip.duration.toFixed(2)} s. Drag to move; drag an edge to stretch; double-click for keyframes.`}
    style={{ left: `${clip.start / duration * 100}%`, width: `${clip.duration / duration * 100}%` }}
    onPointerDown={event => down(event, 'move')} {...events} onDoubleClick={() => studio.selectClip(clip.id, true)}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); studio.selectClip(clip.id, true); }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); studio.selectClip(clip.id); studio.transformClip(clip.id, clip.start + (event.key === 'ArrowRight' ? 1 : -1) / 30, clip.duration); }
    }}>
    <span className="clip-block-label" aria-hidden="true"><span>{clip.name}</span><small>{clip.duration.toFixed(2)} s</small></span>
    <button className="clip-edge left" aria-label={`Resize start of ${clip.name}`} title="Drag to stretch" onPointerDown={event => down(event, 'left')} {...events} />
    <button className="clip-edge right" aria-label={`Resize end of ${clip.name}`} title="Drag to stretch" onPointerDown={event => down(event, 'right')} {...events} />
  </div>;
}

function SplitClipButton() {
  const splittable = useStudio(value => {
    const clip = value.project.clips?.find(item => item.id === value.selectedClip);
    return !!clip && value.time > clip.start && value.time < clip.start + clip.duration;
  });
  return <button className="button secondary timeline-icon-action" aria-label="Split" title="Split selected block at the playhead" disabled={!splittable} onClick={studio.splitClip}><Scissors size={16} /></button>;
}

export default function AnimationTimeline({ onManual }: { onManual: (id: string) => void }) {
  const s = useStudioFields('selectedClip', 'project', 'playing', 'objectId', 'loop');
  const selected = s.project.clips?.find(clip => clip.id === s.selectedClip);
  const objects = s.project.objects.filter(object => !object.hidden).map(object => ({ id: object.id, name: object.name, icon: object.kind === 'humanoid' ? UserRound : Box }));
  objects.push(...sceneCameras(s.project).map(camera => ({ id: camera.id, name: camera.name, icon: Camera })));
  return <section className="timeline block-timeline" aria-label="Animation blocks timeline" style={{ '--timeline-duration': s.project.duration } as CSSProperties}>
    <div className="timeline-toolbar">
      <div className="transport">
        <button className="play-button" aria-label={s.playing ? 'Pause timeline' : 'Play timeline'} title="Play / pause (Space)" onClick={studio.togglePlay}>{s.playing ? <Pause size={17} /> : <Play size={17} fill="currentColor" />}</button>
        <TimelineTimecode duration={s.project.duration} />
        <button className={`icon-button ${s.loop ? 'is-on' : ''}`} aria-label="Loop timeline" aria-pressed={s.loop} title="Loop timeline" onClick={() => studio.patch({ loop: !s.loop })}><Repeat2 size={17} /></button>
      </div>
      <div className="timeline-actions"><SplitClipButton /></div>
      <label className="duration-label" title="Timeline duration"><Timer size={15} aria-hidden="true" /><select aria-label="Timeline duration" value={s.project.duration} onChange={event => studio.duration(Number(event.target.value))}>{Array.from({ length: 9 }, (_, i) => <option key={i} value={i + 2}>{i + 2}s</option>)}</select></label>
    </div>
    <div className="timeline-content"><div className="timeline-tracks">
      <div className="timeline-ruler"><div className="ruler-label">Objects</div><div className="ruler-ticks">{Array.from({ length: s.project.duration + 1 }, (_, i) => <span key={i} style={{ left: `${i / s.project.duration * 100}%` }}>{i}<small>s</small></span>)}</div></div>
      <div className="clip-lanes">{objects.map(object => {
        const clips = s.project.clips?.filter(clip => clip.objectId === object.id) ?? [];
        const manualTimes = [...new Set(s.project.tracks.filter(track => track.objectId === object.id).flatMap(track => track.keys.map(key => motionSceneTime(s.project, key.time, object.id))))]
          .filter(time => time >= 0 && time <= s.project.duration).sort((a, b) => a - b);
        return <div className={`clip-lane${s.objectId === object.id ? ' is-selected' : ''}`} key={object.id}>
          <button className="lane-label" title={object.name} aria-label={object.name} aria-pressed={s.objectId === object.id} onClick={() => { studio.selectObject(object.id); if (!clips.length) onManual(object.id); }}><object.icon size={14} /><span className="clip-object-name">{object.name}</span></button>
          <div className="clip-rail" aria-label={`${object.name} animation track`} onPointerDown={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); studio.seek((event.clientX - rect.left) / rect.width * s.project.duration); } }}
            onDragOver={event => { if (event.dataTransfer.types.includes('application/x-composition-animation')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }}
            onDrop={event => {
              event.preventDefault();
              let asset;
              try { asset = validateAnimation(JSON.parse(event.dataTransfer.getData('application/x-composition-animation'))); }
              catch { studio.patch({ status: 'This animation could not be read. Generate it again.' }); return; }
              const expected = isSceneCamera(s.project, object.id) ? 'camera' : s.project.objects.find(value => value.id === object.id)?.kind;
              if (asset.kind !== expected) { studio.patch({ status: 'Drop this animation onto a matching object track.' }); return; }
              const rect = event.currentTarget.getBoundingClientRect(); studio.selectObject(object.id); studio.addAnimation(asset, (event.clientX - rect.left) / rect.width * s.project.duration);
            }}>
            {clips.map(clip => <ClipBlock key={clip.id} clip={clip} duration={s.project.duration} />)}
            {!clips.length && manualTimes.map(time => <button key={time} className="manual-key-marker" aria-label={`${object.name} manual key at ${time.toFixed(2)} seconds`}
              style={{ left: `${time / s.project.duration * 100}%` }} onClick={() => { studio.selectObject(object.id); studio.seek(time); onManual(object.id); }}><Diamond size={11} fill="currentColor" /></button>)}
            {!clips.length && !manualTimes.length && <span className="clip-track-hint">No animation</span>}
          </div>
        </div>;
      })}</div>
      <TimelinePlayhead duration={s.project.duration} />
    </div>
    </div>
    <div className="timeline-footer"><span title="Drag blocks to move; drag edges to change speed; double-click for keyframes">{selected ? `${selected.name} · ${selected.source === 'prepared' ? 'Prepared animation' : selected.source === 'ai' ? 'AI generated' : 'Edited animation'}` : 'Select a block · double-click for keyframes'}</span>
      <div className="key-options"><button className="button" title="Open selected block keyframes" disabled={!selected} onClick={() => selected && studio.selectClip(selected.id, true)}><Diamond size={14} />Edit keyframes</button><button className="icon-button" aria-label="Delete animation block" title="Delete selected animation block" disabled={!selected} onClick={studio.deleteClip}><Trash2 size={16} /></button></div>
    </div>
  </section>;
}
