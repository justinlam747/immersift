import { useEffect, useRef, useState } from 'react';
import { api } from '../core/api';
import type { DirectorSession } from '../core/directorSession';
import { MAX_ENVIRONMENT_IMPORT_BYTES, MAX_ENVIRONMENT_MESH_BYTES } from '../core/environment';
import { saveCurrentProject } from '../core/projectSession';
import { studio } from '../core/store';

export default function EnvironmentImport({ projectId, session, disabled }: { projectId: string; session: DirectorSession; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null), meshInput = useRef<HTMLInputElement>(null), mounted = useRef(false), upload = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; upload.current?.abort(); };
  }, []);

  async function importFile(file: File) {
    if (disabled || upload.current) return;
    setError(''); setStatus('');
    const initial = studio.get(), director = session.get();
    const environment = JSON.stringify(initial.project.environment);
    const ready = () => {
      const current = studio.get();
      return current.project.id === projectId && JSON.stringify(current.project.environment) === environment && !current.preview && !current.phoneControl && !current.exporting && !studio.directorBusy() && session.get() === director && !director.busy && !director.uploading && director.execution?.status !== 'running';
    };
    if (!ready()) return;
    const mesh = /\.glb$/i.test(file.name);
    if (!/\.(spz|ply|splat|glb)$/i.test(file.name)) { setError('Choose a World Labs SPZ, Gaussian PLY, SPLAT or self-contained GLB file.'); return; }
    if (!file.size) { setError('Choose an environment file that is not empty.'); return; }
    if (file.size > (mesh ? MAX_ENVIRONMENT_MESH_BYTES : MAX_ENVIRONMENT_IMPORT_BYTES)) { setError(mesh ? 'GLB files must be 250 MB or smaller.' : 'Environment files must be 512 MB or smaller.'); return; }
    const controller = new AbortController(); upload.current = controller; setBusy(true); setStatus(`Importing ${file.name}…`);
    const cancelIfChanged = () => {
      if (ready() || controller.signal.aborted) return;
      controller.abort();
      if (mounted.current && upload.current === controller) { setBusy(false); setStatus('The scene changed during import. Choose the file again to apply it.'); }
    };
    const unsubscribeStudio = studio.subscribe(cancelIfChanged), unsubscribeDirector = session.subscribe(cancelIfChanged);
    try {
      const imported = await (mesh ? api.importMeshEnvironment(file, controller.signal) : api.importEnvironment(file, controller.signal));
      if (!mounted.current || controller.signal.aborted || !ready()) return;
      unsubscribeStudio(); unsubscribeDirector();
      studio.setEnvironment(imported);
      setStatus(`Imported ${file.name}.`);
      await saveCurrentProject();
    } catch (reason) {
      if (mounted.current && !controller.signal.aborted) { setStatus(''); setError(reason instanceof Error ? reason.message : 'The environment could not be imported.'); }
    } finally {
      unsubscribeStudio(); unsubscribeDirector();
      if (upload.current === controller) { upload.current = null; if (mounted.current) setBusy(false); }
    }
  }

  return <div className="skybox-controls environment-import">
    <p className="panel-copy">Import a World Labs SPZ, Gaussian PLY or SPLAT file (up to 512 MB).</p>
    <input ref={input} type="file" hidden aria-label="Environment file" accept=".spz,.ply,.splat" disabled={disabled || busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file); }} />
    <button className="button secondary" disabled={disabled || busy} onClick={() => input.current?.click()}>{busy ? 'Importing environment…' : 'Import environment'}</button>
    <p className="panel-copy">Or import a self-contained GLB mesh in meters with Y up (up to 250 MB).</p>
    <input ref={meshInput} type="file" hidden aria-label="Mesh environment file" accept=".glb" disabled={disabled || busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file); }} />
    <button className="button secondary" disabled={disabled || busy} onClick={() => meshInput.current?.click()}>Import GLB environment</button>
    {status && <p role="status" className="panel-copy">{status}</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </div>;
}
