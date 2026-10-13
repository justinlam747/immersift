import { useEffect, useState } from 'react';
import { studio, useStudioFields } from '../core/store';
import { makeSceneTheme, type SceneThemePreset } from '../core/sceneTheme';

export default function SceneLookControls({ disabled, onRequest }: { disabled: boolean; onRequest: (text: string, readOnly?: boolean) => void }) {
  const editor = useStudioFields('project', 'preview', 'exporting', 'phoneControl');
  const [preset, setPreset] = useState<SceneThemePreset>('neutral'), [strength, setStrength] = useState(1), [error, setError] = useState('');
  useEffect(() => {
    setPreset(editor.project.sceneTheme?.preset ?? 'neutral');
    setStrength(editor.project.sceneTheme?.strength ?? 1); setError('');
  }, [editor.project.id, editor.project.sceneTheme]);
  const locked = disabled || !!editor.preview || editor.exporting || editor.phoneControl;
  function apply(reset = false) {
    try {
      studio.applySceneLook([{ kind: 'set_scene_theme', theme: reset || preset === 'neutral' ? null : makeSceneTheme(preset, strength) },
        ...(reset ? [{ kind: 'set_character_lighting' as const, lighting: null }] : [])]);
      setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not apply this look.'); }
  }
  return <details className="director-agent-disclosure"><summary>Scene look</summary><div className="director-agent-stack">
    <p className="director-agent-copy">One shader look for the environment and characters. Geometry and animation stay intact. Use Undo to compare.</p>
    <label>Theme<select aria-label="Scene theme" value={preset} disabled={locked} onChange={event => setPreset(event.target.value as SceneThemePreset)}>
      <option value="neutral">Neutral</option><option value="gritty_realistic">Gritty realistic</option><option value="cartoon">Cartoon</option>
    </select></label>
    <label>Strength <output>{Math.round(strength * 100)}%</output><input type="range" aria-label="Scene theme strength" min="0" max="1" step="0.05" value={strength} disabled={locked} onChange={event => setStrength(Number(event.target.value))} /></label>
    <div className="director-agent-row"><button type="button" className="director-agent-button" disabled={locked} onClick={() => apply()}>Apply look</button>
      <button type="button" className="director-agent-button" disabled={locked || !editor.project.sceneTheme && !editor.project.characterLighting} onClick={() => apply(true)}>Reset look and lighting</button></div>
    <div className="director-agent-row"><button type="button" className="director-agent-button" disabled={locked} onClick={() => onRequest('Match the character lighting to the current environment using the captured view. Preserve geometry, animation and assets; do not regenerate anything.')}>Match lighting with Director</button>
      <button type="button" className="director-agent-button" disabled={locked} onClick={() => onRequest('Assess the current scene style and whether the character lighting matches the environment. Inspect the supplied surface probes if relevant. Do not edit or generate anything.', true)}>Assess look</button></div>
    <p className="director-agent-copy">Cartoon outlines approximate visible color edges. Lighting controls affect scene meshes; existing splat shadows remain part of its appearance.</p>
    {error && <p className="director-agent-error" role="alert">{error}</p>}
  </div></details>;
}
