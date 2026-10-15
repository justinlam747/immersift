import { useEffect, useRef, useState } from 'react';
import { Crosshair, RotateCcw, RotateCw } from 'lucide-react';
import { ZodError } from 'zod';
import { getSceneCamera, type Vec3 } from '../core/project';
import { makeCameraLock, type CameraLock } from '../core/cameraLock';
import { cameraFollowOffset, cameraLockTarget, cameraPoseAt } from '../core/cameraPose';
import { studio, useStudioFields } from '../core/store';
import { changeCameraView } from '../scene/cameraNavigation';
import './cameraRelative.css';

function NumberField({ label, value, min = -10000, max = 10000, step = .05, onCommit }: {
  label: string; value: number; min?: number; max?: number; step?: number; onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value.toFixed(2)), [focused, setFocused] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => { if (!focused) setDraft(value.toFixed(2)); }, [value, focused]);
  function finish() {
    setFocused(false);
    if (cancelled.current) { cancelled.current = false; setDraft(value.toFixed(2)); return; }
    const next = Number(draft);
    if (draft.trim() && Number.isFinite(next) && next >= min && next <= max) {
      if (Math.abs(next - value) > 1e-8) onCommit(next);
    } else setDraft(value.toFixed(2));
  }
  return <label className="camera-relative-number"><span>{label}</span><input type="number" aria-label={label} min={min} max={max} step={step} value={draft}
    onFocus={() => { cancelled.current = false; setFocused(true); }} onChange={event => setDraft(event.target.value)} onBlur={finish}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { cancelled.current = true; setDraft(value.toFixed(2)); event.currentTarget.blur(); } }} /></label>;
}

const axes: { id: string; label: string; value: Vec3 }[] = [
  { id: 'y', label: 'Y · vertical', value: [0, 1, 0] }, { id: 'x', label: 'X · side to side', value: [1, 0, 0] }, { id: 'z', label: 'Z · front to back', value: [0, 0, 1] },
];

export default function CameraRelativeControls({ cameraId }: { cameraId: string }) {
  const state = useStudioFields('project', 'time', 'phoneControl', 'exporting', 'preview', 'playing', 'cameraTargetEditing', 'objectId');
  const [error, setError] = useState(''), [customAxis, setCustomAxis] = useState(false);
  const camera = getSceneCamera(state.project, cameraId);
  if (!camera) return null;
  const lock = camera.cameraLock, characters = state.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const disabled = state.phoneControl || state.exporting || !!state.preview || state.playing;
  const target = lock && cameraLockTarget(state.project, state.time, lock), pose = cameraPoseAt(state.project, state.time, cameraId)!;
  const radius = target ? Math.hypot(...pose.position.map((value, axis) => value - target[axis])) : 0;
  function act(operation: () => void) { try { operation(); setError(''); } catch (reason) { setError(reason instanceof ZodError ? reason.issues[0].message : (reason as Error).message); } }
  function update(patch: Partial<CameraLock>) {
    act(() => { const current = getSceneCamera(studio.get().project, cameraId)?.cameraLock; if (current) studio.setCameraLock(cameraId, { ...current, ...patch }); });
  }
  function mode(value: string) {
    act(() => {
      const current = getSceneCamera(studio.get().project, cameraId)?.cameraLock;
      const character = characters.find(object => object.id === current?.targetId) ?? characters.find(object => object.id === state.objectId) ?? characters[0];
      if (value === 'free') studio.setCameraLock(cameraId, undefined);
      else if (character) studio.setCameraLock(cameraId, { ...current ?? makeCameraLock(character.id), mode: value as CameraLock['mode'] });
    });
  }
  async function movePoint() {
    if (state.cameraTargetEditing && state.objectId === cameraId) { studio.patch({ cameraTargetEditing: false }); return; }
    const projectId = state.project.id;
    try {
      await changeCameraView('orbit');
      if (studio.get().project.id !== projectId || !getSceneCamera(studio.get().project, cameraId)?.cameraLock) return;
      studio.selectObject(cameraId); studio.patch({ cameraTargetEditing: true }); setError('');
    } catch (reason) { setError((reason as Error).message); }
  }
  const axis = !customAxis && lock ? axes.find(axis => axis.value.every((value, index) => value === lock.orbitAxis[index]))?.id ?? 'custom' : 'custom';
  return <section className="camera-relative-controls" aria-label="Relative camera controls">
    <h3>Relative camera</h3>
    <fieldset disabled={disabled}>
      <label className="field-label">Mode<select aria-label="Relative camera mode" value={lock?.mode ?? 'free'} onChange={event => mode(event.target.value)}>
        <option value="free">Free camera</option><option value="target" disabled={!characters.length}>Character lock</option><option value="orbit" disabled={!characters.length}>Orbit character</option>
      </select></label>
      {lock && <>
        <label className="field-label">Character<select aria-label="Camera lock character" value={characters.some(object => object.id === lock.targetId) ? lock.targetId : ''} onChange={event => update({ targetId: event.target.value })}>
          {!characters.some(object => object.id === lock.targetId) && <option value="" disabled>Choose a visible character</option>}{characters.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
        </select></label>
        {lock.mode === 'orbit' && <div className="camera-relative-checks">
          <label><input type="checkbox" aria-label="Lock horizontal aim" checked={lock.yaw} onChange={event => update({ yaw: event.target.checked })} />Lock horizontal aim <small>XZ</small></label>
          <label><input type="checkbox" aria-label="Lock vertical aim" checked={lock.pitch} onChange={event => update({ pitch: event.target.checked })} />Lock vertical aim <small>Y</small></label>
        </div>}
        {lock.mode === 'target' && <div className="camera-relative-point"><span>Camera offset · meters</span><div className="camera-relative-vectors">
          {cameraFollowOffset(state.project, cameraId, lock).map((value, index) => <NumberField key={index} label={`Camera offset ${['X', 'Y', 'Z'][index]}`} value={value} onCommit={next => {
            const positionOffset = [...cameraFollowOffset(studio.get().project, cameraId, lock)] as Vec3;
            positionOffset[index] = next; update({ positionOffset });
          }} />)}
        </div></div>}
        <div className="camera-relative-point"><span>Lock point · character local, meters</span><div className="camera-relative-vectors">
          {lock.offset.map((value, index) => <NumberField key={index} label={`Lock point ${['X', 'Y height', 'Z'][index]}`} value={value} onCommit={next => { const offset = [...lock.offset] as Vec3; offset[index] = next; update({ offset }); }} />)}
        </div></div>
        <button type="button" className="button secondary" aria-pressed={state.cameraTargetEditing && state.objectId === cameraId} onClick={() => void movePoint()}><Crosshair size={14} />{state.cameraTargetEditing && state.objectId === cameraId ? 'Finish moving lock point' : 'Move lock point'}</button>
        {lock.mode === 'orbit' && <>
          <label className="field-label">Rotation axis<select aria-label="Camera orbit axis" value={axis} onChange={event => { const preset = axes.find(axis => axis.id === event.target.value); setCustomAxis(!preset); if (preset) update({ orbitAxis: [...preset.value] }); }}>
            {axes.map(axis => <option key={axis.id} value={axis.id}>{axis.label}</option>)}<option value="custom">Custom axis</option>
          </select></label>
          {axis === 'custom' && <div className="camera-relative-vectors">{lock.orbitAxis.map((value, index) => <NumberField key={index} label={`Orbit axis ${['X', 'Y', 'Z'][index]}`} value={value} step={.1} onCommit={next => { const orbitAxis = [...lock.orbitAxis] as Vec3; orbitAxis[index] = next; update({ orbitAxis }); }} />)}</div>}
          <NumberField label="Orbit radius (m)" value={radius} min={.05} onCommit={value => act(() => studio.setCameraOrbitRadius(cameraId, value))} />
          <div className="camera-relative-orbit"><button type="button" className="button secondary" aria-label="Rotate camera left 15 degrees" onClick={() => act(() => studio.orbitSceneCamera(cameraId, -15))}><RotateCcw size={14} />−15°</button><button type="button" className="button secondary" aria-label="Rotate camera right 15 degrees" onClick={() => act(() => studio.orbitSceneCamera(cameraId, 15))}><RotateCw size={14} />+15°</button></div>
        </>}
        <label className="camera-relative-guide"><input type="checkbox" checked={lock.showGuide} onChange={event => update({ showGuide: event.target.checked })} />Show camera link{lock.mode === 'orbit' ? ' and orbit sphere' : ''}</label>
        <p className="small-copy">{lock.mode === 'orbit' ? 'Drag in Camera view to orbit. WASD moves; Q/E changes height.' : 'Follows the character at a fixed offset and distance. Drag in Camera view or turn your phone to aim freely. Position stays locked; adjust Camera offset to reframe.'} Guides appear in Editor views.</p>
      </>}
      {!characters.length && <p className="small-copy">Add a character to use relative framing.</p>}
    </fieldset>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
