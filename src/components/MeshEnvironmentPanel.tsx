import { useEffect, useRef, useState } from 'react';
import { api, assetUrl } from '../core/api';
import { MAX_ENVIRONMENT_MESH_BYTES, type Environment } from '../core/environment';
import { saveCurrentProject } from '../core/projectSession';
import { studio, useStudioFields } from '../core/store';

export default function MeshEnvironmentPanel() {
  const editor = useStudioFields('project', 'preview', 'exporting', 'phoneControl');
  const environment = editor.project.environment;
  const input = useRef<HTMLInputElement>(null), upload = useRef<AbortController | null>(null), mounted = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  const blocked = busy || editor.exporting || editor.phoneControl || !!editor.preview;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; upload.current?.abort(); }; }, []);

  async function importFile(file: File) {
    if (blocked || upload.current) return;
    setError(''); setStatus('');
    if (!/\.glb$/i.test(file.name)) { setError('Choose a self-contained GLB environment.'); return; }
    if (!file.size || file.size > MAX_ENVIRONMENT_MESH_BYTES) { setError('Choose a GLB file between 1 byte and 250 MB.'); return; }
    const initial = studio.get(), controller = new AbortController();
    const ready = () => { const state = studio.get(); return state.project.id === initial.project.id && state.project.environment === initial.project.environment && !state.preview && !state.phoneControl && !state.exporting; };
    const unsubscribe = studio.subscribe(() => { if (!ready()) controller.abort(); });
    upload.current = controller; setBusy(true); setStatus(`Importing ${file.name}…`);
    try {
      const imported = await api.importMeshEnvironment(file, controller.signal);
      if (!mounted.current || controller.signal.aborted || !ready()) return;
      unsubscribe(); studio.setEnvironment(imported);
      await saveCurrentProject();
      if (mounted.current) setStatus(`Imported ${file.name}.`);
    } catch (reason) {
      if (mounted.current) { setStatus(''); setError(controller.signal.aborted ? 'The scene changed during import. Choose the file again.' : reason instanceof Error ? reason.message : 'The environment could not be imported.'); }
    } finally { unsubscribe(); if (upload.current === controller) { upload.current = null; if (mounted.current) setBusy(false); } }
  }
  function update(patch: Partial<Environment>) {
    if (!environment || blocked) return;
    try { studio.setEnvironment({ ...environment, ...patch }); }
    catch (reason) { setError((reason as Error).message); }
  }
  return <section className="panel-section environment-panel" aria-label="Mesh environment">
    <p className="panel-copy">Import an optimized GLB scene from Blender or another 3D tool. Use meters for consistent camera movement.</p>
    <input ref={input} hidden type="file" accept=".glb" aria-label="Mesh environment file" disabled={blocked} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file); }} />
    <button className="button secondary" disabled={blocked} onClick={() => input.current?.click()}>{busy ? 'Importing environment…' : 'Import GLB environment'}</button>
    {!environment && <p className="panel-copy">The floor and scene objects work while you choose an environment.</p>}
    {environment && <fieldset disabled={blocked} className="skybox-controls environment-current">
      <h3>{environment.name}</h3>
      {!environment.meshAssetId && <p className="inline-error">This saved environment uses Gaussian splats. Its data is preserved. Import a GLB mesh to use it in the MVP.</p>}
      {environment.meshAssetId && <a className="button secondary download-link" href={assetUrl(environment.meshAssetId, true)} download>Download mesh GLB</a>}
      <details className="environment-adjustments"><summary>Placement and scale</summary>
        {(['position', 'rotation'] as const).map(field => <div key={field} className="environment-transform">{(['X', 'Y', 'Z'] as const).map((axis, index) => <label key={axis}>{field === 'position' ? 'Position' : 'Rotation'} {axis}<input aria-label={`Environment ${field} ${axis}`} type="number" step={field === 'position' ? '.1' : '1'} value={environment[field][index]} onChange={event => { const value = event.target.valueAsNumber; if (!Number.isFinite(value)) return; const vector = [...environment[field]] as Environment['position']; vector[index] = value; update({ [field]: vector }); }} /></label>)}</div>)}
        <label>Scale<input aria-label="Environment scale" type="number" min=".001" max="1000" step=".1" value={environment.scale} onChange={event => { const scale = event.target.valueAsNumber; if (Number.isFinite(scale) && scale >= .001 && scale <= 1000) update({ scale }); }} /></label>
      </details>
      <button className="button secondary" onClick={() => studio.setEnvironment(undefined)}>Remove environment</button>
    </fieldset>}
    {status && <p role="status" className="panel-copy">{status}</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
