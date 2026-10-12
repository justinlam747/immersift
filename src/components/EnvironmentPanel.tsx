import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, assetUrl } from '../core/api';
import { ENVIRONMENT_MESH_COST, type Environment, type EnvironmentMeshJob } from '../core/environment';
import { directorSession, useDirector } from '../core/directorSession';
import { saveCurrentProject } from '../core/projectSession';
import type { SavedSet } from '../core/sets';
import { studio, useStudioFields } from '../core/store';

export default function EnvironmentPanel() {
  const editor = useStudioFields('project', 'preview', 'exporting', 'phoneControl'), projectId = editor.project.id;
  const session = useMemo(() => directorSession(projectId), [projectId]), state = useDirector(session);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [name, setName] = useState(''), [sets, setSets] = useState<SavedSet[]>([]);
  useEffect(() => { let alive = true;
    api.sets().then(value => { if (alive) setSets(value); }).catch(reason => { if (alive) setError(reason.message); });
    return () => { alive = false; };
  }, []);
  const staging = !!editor.preview && !!state.proposal?.actions.some(action => action.kind === 'generate_environment');
  const environment = staging ? editor.preview!.environment : editor.project.environment;
  const proposal = state.proposal?.actions.some(action => action.kind === 'generate_environment') && !['applied', 'cancelled'].includes(state.proposal.status) ? state.proposal : undefined;
  const blocked = busy || state.busy || editor.exporting || editor.phoneControl;
  const worldId = staging ? undefined : environment?.provenance.worldId, environmentAssetId = environment?.assetId;
  const meshScope = `${projectId}:${worldId}:${environmentAssetId}`;
  const latestScope = useRef(meshScope); latestScope.current = meshScope;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [meshState, setMeshState] = useState<{ scope: string; job: EnvironmentMeshJob }>(), [meshPoll, setMeshPoll] = useState(0);
  const meshJob = meshState?.scope === meshScope ? meshState.job : undefined;
  const meshPending = meshJob?.status === 'submitting' || meshJob?.status === 'running';
  const meshReady = meshJob?.status === 'completed' && !!meshJob.assetId;
  useEffect(() => {
    if (!worldId || environment?.meshAssetId) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const job = await api.environmentMeshJob(worldId!, controller.signal);
        if (controller.signal.aborted || latestScope.current !== meshScope) return;
        setMeshState({ scope: meshScope, job });
        if (job.status === 'submitting' || job.status === 'running') timer = setTimeout(() => void refresh(), 3000);
      } catch (reason) {
        if (controller.signal.aborted || latestScope.current !== meshScope) return;
        if (reason instanceof ApiError && reason.status === 404) { setMeshState(undefined); return; }
        setError((reason as Error).message);
        timer = setTimeout(() => void refresh(), 3000);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [worldId, meshScope, environment?.meshAssetId, meshPoll]);
  useEffect(() => {
    if (!meshJob?.assetId || meshJob.status !== 'completed' || blocked || editor.preview) return;
    const current = studio.get(), currentEnvironment = current.project.environment;
    if (!currentEnvironment || current.project.id !== projectId || currentEnvironment.assetId !== environmentAssetId || currentEnvironment.provenance.worldId !== worldId || currentEnvironment.meshAssetId === meshJob.assetId || current.preview || current.exporting || current.phoneControl) return;
    studio.setEnvironment({ ...currentEnvironment, meshAssetId: meshJob.assetId });
    void saveCurrentProject().catch(reason => { if (mounted.current && latestScope.current === meshScope) setError(reason.message); });
  }, [meshJob, blocked, editor.preview, editor.project, projectId, environmentAssetId, worldId, meshScope]);
  async function generateMesh() {
    if (blocked || editor.preview || meshPending || !worldId) return;
    const current = studio.get();
    if (current.project.id !== projectId || current.project.environment?.assetId !== environmentAssetId || current.project.environment?.provenance.worldId !== worldId || current.preview || current.exporting || current.phoneControl) return;
    setBusy(true); setError('');
    try {
      const job = await api.createEnvironmentMeshJob(current.project);
      if (mounted.current && latestScope.current === meshScope) { setMeshState({ scope: meshScope, job }); setMeshPoll(value => value + 1); }
    } catch (reason) { if (mounted.current && latestScope.current === meshScope) setError((reason as Error).message); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function run(action: () => Promise<void>) {
    if (busy) return; setBusy(true); setError('');
    try { await action(); } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }
  function update(values: Partial<Environment>) {
    if (!environment) return;
    try { if (staging) studio.updateDirectorStage({ environment: { ...environment, ...values } }); else studio.setEnvironment({ ...environment, ...values }); } catch (reason) { setError((reason as Error).message); }
  }
  return <section className="panel-section environment-panel" aria-label="Filming sets">
    <div className="environment-section-heading"><h3>Environment</h3><p className="panel-copy">Create environments in Director. Attach an image and ask to follow the reference, or describe the surroundings you want.</p></div>
    {environment && <fieldset disabled={blocked || !!editor.preview && !staging} className="skybox-controls environment-current"><h3>{environment.name}</h3>
      <p className="panel-copy">Align the floor and scale to your characters. Surroundings stay fixed; foreground props use normal object controls.</p>
      <details className="environment-adjustments"><summary>Edit transforms</summary><div className="skybox-controls">
      {(['position', 'rotation'] as const).map(field => <div key={field} className="environment-transform">{(['X', 'Y', 'Z'] as const).map((axis, i) => <label key={axis}>{field === 'position' ? 'Position' : 'Rotation'} {axis}<input aria-label={`Environment ${field} ${axis}`} type="number" step={field === 'position' ? '.1' : '1'} value={environment[field][i]} onChange={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value)) { const vector = [...environment[field]] as Environment['position']; vector[i] = value; update({ [field]: vector }); } }} /></label>)}</div>)}
      <label>Scale<input aria-label="Environment scale" type="number" min=".001" max="1000" step=".1" value={environment.scale} onChange={event => { const scale = event.target.valueAsNumber; if (Number.isFinite(scale) && scale >= .001 && scale <= 1000) update({ scale }); }} /></label>
      </div></details>
      {!staging && <div className="skybox-controls environment-mesh"><h4>Textured mesh</h4>
        {environment.meshAssetId ? <>
          <label className="field-label">Environment view<select aria-label="Environment view" value={environment.renderMode ?? 'splat'} onChange={event => { update({ renderMode: event.target.value as Environment['renderMode'] }); void saveCurrentProject().catch(reason => { if (mounted.current && latestScope.current === meshScope) setError(reason.message); }); }}><option value="splat">Gaussian splat</option><option value="mesh">Textured mesh</option></select></label>
          <a className="button secondary download-link" style={{ color: 'inherit' }} href={assetUrl(environment.meshAssetId, true)} download>Download mesh GLB</a>
        </> : <>
          <p className="panel-copy">Generate a textured GLB of this Marble world. First export costs approximately ${ENVIRONMENT_MESH_COST.usd.toFixed(2)} USD ({ENVIRONMENT_MESH_COST.credits.toLocaleString()} credits). Existing exports are reused.</p>
          <button className="button secondary" disabled={meshPending || meshReady} onClick={() => void generateMesh()}>{meshPending ? 'Generating mesh…' : meshReady ? 'Mesh ready' : meshJob?.status === 'failed' ? 'Resume mesh generation' : 'Generate textured mesh'}</button>
          {meshPending && <p role="status" className="panel-copy">Marble is generating the mesh. You can keep editing or reopen this sidebar to check progress.</p>}
          {meshReady && <p role="status" className="panel-copy">Mesh ready. Finish capture or preview to add it to this environment.</p>}
          {meshJob?.status === 'failed' && <p role="alert" className="inline-error">{meshJob.error || 'Mesh generation failed. Resume to try again.'}</p>}
        </>}
      </div>}
      {!staging && <button className="button secondary" onClick={() => studio.setEnvironment(undefined)}>Remove environment</button>}
    </fieldset>}
    {staging && <fieldset disabled={blocked} className="skybox-controls"><h3>Stage foreground props</h3><p className="panel-copy">These adjustments are included when you apply the set. Ending preview keeps them for this proposal.</p>
      {editor.preview!.objects.filter(object => proposal?.actions.some(action => 'objectId' in action && action.objectId === object.id && ['create_object', 'generate_object', 'generate_character'].includes(action.kind))).map(object => <div key={object.id}><h4>{object.name}</h4>
        {(['position', 'rotation', 'scale'] as const).map(field => <div key={field} className="environment-transform">{['X', 'Y', 'Z'].map((axis, index) => <label key={axis}>{field} {axis}<input aria-label={`${object.name} ${field} ${axis}`} type="number" step=".1" value={object[field][index]} onChange={event => {
          const value = event.target.valueAsNumber; if (!Number.isFinite(value)) return;
          const vector = [...object[field]] as Environment['position']; vector[index] = value;
          try { studio.updateDirectorStage({ objectId: object.id, [field]: vector }); } catch (reason) { setError((reason as Error).message); }
        }} /></label>)}</div>)}
      </div>)}
    </fieldset>}
    <fieldset className="skybox-controls environment-library" disabled={blocked || !!editor.preview}>
      <h3>Saved sets</h3>
      <label className="field-label">Set name<input aria-label="Set name" value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder={editor.project.name} /></label>
      <button className="button secondary" onClick={() => void run(async () => { const set = await api.saveSet(name.trim() || editor.project.name, editor.project); setSets(items => [set, ...items]); })}>Save current set</button>
      <p className="panel-copy">Saves the first-frame arrangement. New shots share assets and have independent edits, with no animation or output history.</p>
      {sets.map(set => <div key={set.id} className="saved-set">{set.project.environment?.thumbnailAssetId && <img className="set-thumbnail" src={assetUrl(set.project.environment.thumbnailAssetId)} alt={set.name} />}<span>{set.name}</span><button className="button secondary" onClick={() => void run(async () => {
        await saveCurrentProject(); if (studio.get().project.id !== projectId) return;
        const shot = await api.shotFromSet(set.id); if (studio.get().project.id === projectId) studio.openProject(shot);
      })}>Create shot</button></div>)}
    </fieldset>
    {error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
