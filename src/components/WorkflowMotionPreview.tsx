import { useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import type { AnimationAsset, SceneObject, Vec3 } from '../core/project';
import ObjectModelPreview from './ObjectModelPreview';
import './workflowMotionPreview.css';

export default function WorkflowMotionPreview({ animation, character }: { animation: AnimationAsset; character: SceneObject }) {
  const [playing, setPlaying] = useState(true), [restart, setRestart] = useState(0), [time, setTime] = useState(0), [ready, setReady] = useState(false);
  const duration = animation.range?.duration ?? animation.duration;
  return <section className="workflow-motion-preview" aria-label="Motion preview">
    <ObjectModelPreview model={{ ...character, dimensions: character.dimensions.map((value, axis) => value * character.scale[axis]) as Vec3 }} tone="dark" animation={animation} playing={playing} restartKey={restart} onTimeChange={setTime} onReadyChange={setReady} />
    <div className="workflow-motion-preview-controls">
      <button type="button" aria-label={playing ? 'Pause motion preview' : 'Play motion preview'} disabled={!ready} onClick={() => setPlaying(value => !value)}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
      <button type="button" aria-label="Replay motion preview" disabled={!ready} onClick={() => { setRestart(value => value + 1); setPlaying(true); }}><RotateCcw size={15} /></button>
      <output aria-label="Motion preview time">{time.toFixed(2)} / {duration.toFixed(2)} s</output>
      <span title={character.name}>{character.name}</span>
    </div>
  </section>;
}
