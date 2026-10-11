import { useEffect, useRef, useState } from 'react';
import { api } from '../core/api';
import { studio, useStudioFields } from '../core/store';
import { MAX_SKYBOX_BYTES, type Skybox } from '../core/skybox';
import { loadSkybox } from '../scene/skybox';
import ProgressStatus from './ProgressStatus';

export default function SkyboxPanel() {
  const { project, exporting } = useStudioFields('project', 'exporting');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null), operation = useRef(0);
  useEffect(() => { operation.current++; setBusy(false); setError(''); return () => { operation.current++; }; }, [project.id]);
  const skybox = project.skybox;
  function update(values: Partial<Skybox>) {
    const current = studio.get().project.skybox;
    if (current) studio.setSkybox({ ...current, ...values });
  }
  async function importFile(file: File) {
    const token = ++operation.current, projectId = project.id;
    setBusy(true); setError('');
    try {
      if (file.size > MAX_SKYBOX_BYTES) throw new Error('Skyboxes must be under 50 MB.');
      const texture = await loadSkybox(file); texture.dispose();
      if (token !== operation.current) return;
      const asset = await api.upload(file, 'skybox');
      if (token !== operation.current || studio.get().project.id !== projectId) return;
      studio.setSkybox({ assetId: asset.id, name: file.name.slice(0, 255), rotation: 0, brightness: 1, lighting: true, showFloor: false });
    } catch (error) { if (token === operation.current) setError(error instanceof Error ? error.message : 'The panorama could not load.'); }
    finally { if (token === operation.current) setBusy(false); }
  }
  return <section className="panel-section skybox-panel" aria-label="Skybox">
    <h3>Skybox</h3><p className="panel-copy">Import a 360° HDR, EXR, JPG or PNG panorama (2:1, up to 8K and 50 MB).</p>
    <input ref={input} type="file" hidden aria-label="Skybox file" accept=".hdr,.exr,.jpg,.jpeg,.png" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file); }} />
    <fieldset disabled={busy || exporting} className="skybox-controls">
      <div className="panel-actions"><button className="button secondary" onClick={() => input.current?.click()}>{skybox ? 'Replace skybox' : 'Import skybox'}</button>{skybox && <button className="button secondary" onClick={() => studio.setSkybox(undefined)}>Remove skybox</button>}</div>
      {skybox && <><p className="panel-copy">{skybox.name}</p>
        <label>Rotation (°)<input aria-label="Skybox rotation" type="number" min="0" max="360" step="1" value={skybox.rotation} onChange={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value) && value >= 0 && value <= 360) update({ rotation: value }); }} /></label>
        <label>Brightness<input aria-label="Skybox brightness" type="number" min="0" max="5" step="0.1" value={skybox.brightness} onChange={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value) && value >= 0 && value <= 5) update({ brightness: value }); }} /></label>
        <label><input type="checkbox" checked={skybox.lighting} onChange={event => update({ lighting: event.target.checked })} />Light scene</label>
        <label><input type="checkbox" checked={skybox.showFloor} onChange={event => update({ showFloor: event.target.checked })} />Show floor</label>
      </>}
    </fieldset>
    {busy && <ProgressStatus label="Importing skybox…" />}{error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
