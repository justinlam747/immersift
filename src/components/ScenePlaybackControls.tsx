import { Pause, Play, Repeat2, RotateCcw } from 'lucide-react';
import { studio, useStudioFields } from '../core/store';
import './scene-playback.css';
import CompositionDuration from './CompositionDuration';

export default function ScenePlaybackControls() {
  const state = useStudioFields('time', 'project', 'preview', 'playing', 'loop');
  const duration = (state.preview ?? state.project).duration;
  return <section className="scene-playback" aria-label="Scene playback">
    <button className="icon-button" aria-label="Rewind scene" onClick={() => studio.seek(0)}><RotateCcw size={16} /></button>
    <button className="play-button" aria-label={state.playing ? 'Pause scene' : 'Play scene'} onClick={studio.togglePlay}>{state.playing ? <Pause size={17} /> : <Play size={17} />}</button>
    <input aria-label="Scene playback time" type="range" min={0} max={duration} step={1 / 30} value={Math.min(state.time, duration)} onChange={event => studio.seek(Number(event.target.value))} />
    <output>{state.time.toFixed(1)} / {duration.toFixed(1)} s</output>
    <CompositionDuration duration={duration} disabled={!!state.preview} />
    <button className={`icon-button ${state.loop ? 'is-on' : ''}`} aria-label="Loop scene" aria-pressed={state.loop} onClick={() => studio.patch({ loop: !state.loop })}><Repeat2 size={17} /></button>
  </section>;
}
