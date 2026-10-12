import { useEffect, useState } from 'react';
import { Focus, X } from 'lucide-react';
import { api } from '../core/api';
import { BONES, getSceneCamera, objectPosition, relativePosition, type Channel, type Vec3, sample } from '../core/project';
import { clipPreview } from '../core/clips';
import { studio, useStudioFields } from '../core/store';
import { changeCameraView } from '../scene/cameraNavigation';
import ObjectFields from './ObjectFields';

function AxisInput({ axis, value, channel, onCommit }: { axis: number; value: number; channel: Channel; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(value.toFixed(2));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(value.toFixed(2)); }, [value, focused]);
  function finish() {
    setFocused(false);
    const v = Number(draft);
    if (draft.trim() && Number.isFinite(v) && Math.abs(v) <= 10000) {
      const bounded = channel === 'scale' ? Math.max(.05, Math.min(10, v)) : v;
      if (Math.abs(bounded - value) > .00001) onCommit(bounded);
    } else setDraft(value.toFixed(2));
  }
  return <label className={`axis-input axis-${['x', 'y', 'z'][axis]}`}><span>{['X', 'Y', 'Z'][axis]}</span><input type="number" aria-label={`${channel} ${['X', 'Y', 'Z'][axis]}`} step={channel === 'rotation' ? 1 : .05} value={draft} onFocus={() => { studio.patch({ playing: false }); setFocused(true); }} onChange={e => setDraft(e.target.value)} onBlur={finish} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(value.toFixed(2)); setFocused(false); } }} /><small>{channel === 'rotation' ? '\u00b0' : channel === 'position' ? 'm' : '\u00d7'}</small></label>;
}

export default function Inspector({ onClose }: { onClose: () => void }) {
  const s = useStudioFields('project', 'objectId', 'camera', 'time', 'editingClip', 'selected', 'channel', 'positionMode', 'space');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const object = s.project.objects.find(o => o.id === s.objectId);
  const camera = getSceneCamera(s.project, s.objectId), isCamera = !!camera;
  async function centerView() {
    if (s.camera !== 'orbit') await changeCameraView('orbit');
    const current = studio.get();
    if (current.objectId !== s.objectId || current.project.id !== s.project.id) return;
    studio.patch({ frameRequest: current.frameRequest + 1, selectionActive: true });
  }
  async function saveObject() { if (!object) return; setBusy(true); setError(''); try { await api.saveObject({ ...object, scale: sample(s.project, 'model', 'scale', s.time, object.id) }); studio.patch({ status: 'Object saved to your library.' }); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  const objectPositionEdit = !!object && s.selected === 'model' && s.channel === 'position';
  const globalMove = objectPositionEdit && s.positionMode === 'global';
  function transformValue() {
    const current = studio.get(), target = current.project.objects.find(object => object.id === current.objectId);
    if (target && current.selected === 'model' && current.channel === 'position' && current.positionMode === 'global') return objectPosition(target);
    const sampled = sample(clipPreview(current.project, current.editingClip), current.selected, current.channel, current.time, current.objectId);
    if (target && current.selected === 'model' && current.channel === 'position') return relativePosition(current.project, target.id, sampled);
    return sampled;
  }
  const value = transformValue();
  const channels: Channel[] = isCamera ? ['position', 'rotation'] : s.selected === 'model' ? ['position', 'rotation', 'scale'] : ['rotation'];
  return <aside className="inspector" aria-label="Pose controls">
    <div className="inspector-heading"><h2>{camera?.name ?? (object?.kind === 'humanoid' ? 'Pose' : object?.name ?? 'Object')}</h2><button className="icon-button center-object" title="Center view on this object" onClick={() => void centerView()}><Focus size={15} />Center view</button><button className="icon-button" aria-label="Close pose controls" onClick={onClose}><X size={18} /></button></div>
    {object?.kind === 'humanoid' && <label className="joint-select-label"><span className="sr-only">Selected joint</span><select aria-label="Selected joint" value={s.selected} onChange={e => studio.select(e.target.value, e.target.value === 'model' ? 'position' : 'rotation')}><option value="model">Whole character</option>{BONES.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
    <div className="transform-row"><div className="transform-tabs">{channels.map(channel => <button key={channel} className={s.channel === channel ? 'selected' : ''} onClick={() => studio.setMode(channel === 'position' ? 'translate' : channel === 'rotation' ? 'rotate' : 'scale')}>{channel === 'position' ? 'Move' : channel === 'rotation' ? 'Rotate' : 'Scale'}</button>)}</div>{s.selected === 'model' && <select className="space-select" aria-label="Transform coordinate space" value={s.space} onChange={e => studio.patch({ space: e.target.value as 'local' | 'world' })}><option value="world">World</option><option value="local">Local</option></select>}</div>
    {objectPositionEdit && <div className="position-edit-scope"><span>{globalMove ? 'Global position' : 'Animation position'}</span><button type="button" onClick={() => studio.patch({ positionMode: globalMove ? 'keyframe' : 'global', selectedKey: null })}>{globalMove ? 'Edit position keys' : 'Move whole object'}</button></div>}
    <div className="axis-fields">{value.map((v, i) => <AxisInput key={`${s.selected}:${s.channel}:${s.positionMode}:${i}`} axis={i} value={v} channel={s.channel} onCommit={n => { const updated = [...transformValue()] as Vec3; updated[i] = n; studio.setTransformValue(updated); }} />)}</div>
    {isCamera && <div className="panel-actions"><button className="button secondary" onClick={() => changeCameraView(s.camera === 'shot' ? 'orbit' : 'shot')}>{s.camera === 'shot' ? 'Scene view' : 'Camera view'}</button><button className="button danger-text" onClick={() => studio.removeObject(s.objectId)}>Delete camera</button></div>}
    {s.selected === 'model' && object && <section className="object-details" key={object.id} aria-label="Object details"><h3>Object details</h3>
      <ObjectFields object={object} onChange={studio.object} />
      <div className="panel-actions"><button className="button secondary" aria-label="Save object" disabled={busy} onClick={saveObject}>Save</button><button className="button danger-text" aria-label="Delete object" onClick={() => studio.removeObject()}>Delete</button></div>
      {error && <p role="alert" className="inline-error">{error}</p>}
    </section>}
  </aside>;
}
