import { useEffect, useMemo, useState } from 'react';
import { api, assetUrl } from '../core/api';
import { environmentCost, type Environment } from '../core/environment';
import { directorSession, useDirector } from '../core/directorSession';
import { directorAssetsReady } from '../core/director';
import { sceneSignature } from '../core/proposals';
import { saveCurrentProject } from '../core/projectSession';
import type { SavedSet } from '../core/sets';
import { studio, useStudio } from '../core/store';
import DirectorProgress from './DirectorProgress';
import ProgressStatus from './ProgressStatus';

export default function EnvironmentPanel() {
  const editor = useStudio(), projectId = editor.project.id;
  const session = useMemo(() => directorSession(projectId), [projectId]), state = useDirector(session);
  const [prompt, setPrompt] = useState(''), [quality, setQuality] = useState<'standard' | 'draft'>('standard');
  const [reference, setReference] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [name, setName] = useState(''), [sets, setSets] = useState<SavedSet[]>([]);
  const [configured, setConfigured] = useState<boolean>();
  useEffect(() => { let alive = true;
    api.sets().then(value => { if (alive) setSets(value); }).catch(reason => { if (alive) setError(reason.message); });
    api.capabilities().then(value => { if (alive) setConfigured(value.environments && value.director); }).catch(reason => { if (alive) setError(reason.message); });
    return () => { alive = false; };
  }, []);
  const staging = !!editor.preview && !!state.proposal?.actions.some(action => action.kind === 'generate_environment');
  const environment = staging ? editor.preview!.environment : editor.project.environment;
  const proposal = state.proposal?.actions.some(action => action.kind === 'generate_environment') && !['applied', 'cancelled'].includes(state.proposal.status) ? state.proposal : undefined;
  const running = state.execution?.status === 'running', ready = state.execution?.status === 'ready' && !!state.proposal && directorAssetsReady(state.proposal.actions, state.execution);
  const stale = !!proposal && (state.needsReview || proposal.baseSignature !== sceneSignature(editor.project));
  const blocked = busy || state.busy || editor.exporting || editor.phoneControl;
  async function run(action: () => Promise<void>) {
    if (busy) return; setBusy(true); setError('');
    try { await action(); } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }
  function update(values: Partial<Environment>) {
    if (!environment) return;
    try { if (staging) studio.updateDirectorStage({ environment: { ...environment, ...values } }); else studio.setEnvironment({ ...environment, ...values }); } catch (reason) { setError((reason as Error).message); }
  }
  return <section className="panel-section environment-panel" aria-label="Filming sets">
    <div className="environment-section-heading"><h3>Build a filming set</h3><p className="panel-copy">Create surroundings and editable props for your scene.</p></div>
    <fieldset disabled={blocked || running || !!editor.preview} className="skybox-controls">
      <label className="field-label">{!proposal && state.messages.at(-1)?.role === 'assistant' ? 'Describe the set or answer Director' : 'Describe the set'}<textarea aria-label="Set description" rows={4} maxLength={3000} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="A sunlit workshop, shelves filled with tools, an editable workbench and stool, and room for the character to walk." /></label>
      <label className="field-label">Reference image<input aria-label="Set reference image" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void run(async () => { if (file.size > 30_000_000) throw new Error('Choose an image under 30 MB.'); const asset = await api.upload(file, 'reference'); if (studio.get().project.id === projectId) setReference(asset.id); });
      }} /></label>
      {reference && <div className="environment-reference"><img src={assetUrl(reference)} alt="Set reference" className="set-thumbnail" /><button className="button secondary" onClick={() => setReference('')}>Remove reference</button></div>}
      <label className="field-label">Quality<select value={quality} onChange={event => setQuality(event.target.value as typeof quality)}><option value="standard">Standard</option><option value="draft">Draft</option></select></label>
      <p className="panel-copy">Environment estimate: ${environmentCost(quality).usd.toFixed(2)} USD. Prop generation is additional; its estimate is unavailable. <a href="https://docs.worldlabs.ai/api/pricing" target="_blank" rel="noreferrer">API pricing</a></p>
      <button className="button primary" disabled={!configured || !prompt.trim()} onClick={() => void run(async () => {
        await saveCurrentProject(); if (studio.get().project.id !== projectId) return;
        await session.send(`Build a reusable filming set. Quality: ${quality}. ${reference ? `Use environment reference sourceAssetId ${reference}. ` : ''}${prompt.trim()} Propose one generate_environment action and a coordinated list of editable foreground props. Keep existing characters. Describe the layout and costs; do not include those props or characters in the background environment.`);
      })}>Plan set</button>
      {configured === false && <p className="panel-copy">Set WORLDLABS_API_KEY and GEMINI_API_KEY on the server to build sets. Detailed generated props also need STABILITY_API_KEY.</p>}
    </fieldset>
    {!proposal && state.messages.at(-1)?.role === 'assistant' && <p role="status" className="panel-copy">{state.messages.at(-1)?.text}</p>}
    {proposal && <div className="director-proposal"><p>{proposal.summary}</p>
      <ul>{proposal.actions.map((action, index) => <li key={index}>{action.kind === 'generate_environment' ? `Environment: ${action.name} ($${environmentCost(action.quality).usd.toFixed(2)})` : 'name' in action ? String(action.name) : action.kind === 'create_object' ? action.spec.name : action.kind.replaceAll('_', ' ')}</li>)}</ul>
      <div className="panel-actions">
        {!running && <button className="button primary" disabled={blocked} onClick={() => void session.decide(stale ? 'refresh' : 'approve')}>{stale ? 'Refresh & review' : ready ? 'Apply set' : state.execution?.status === 'failed' ? 'Retry preparation' : 'Generate set'}</button>}
        {ready && !stale && <button className="button secondary" disabled={blocked} onClick={() => editor.preview ? studio.patch({ preview: null }) : session.preview()}>{editor.preview ? 'End preview' : 'Preview set'}</button>}
        <button className="button secondary" disabled={state.busy} onClick={() => void session.decide('cancel')}>Cancel</button>
      </div></div>}
    <DirectorProgress state={state} onCheck={() => void session.checkProgress()} />
    {busy && !state.busy && !running && <ProgressStatus label="Preparing your set request…" />}
    {state.error && <p role="alert" className="inline-error">{state.error}</p>}
    {environment && <fieldset disabled={blocked || !!editor.preview && !staging} className="skybox-controls environment-current"><h3>{environment.name}</h3>
      <p className="panel-copy">Align the floor and scale to your characters. Surroundings stay fixed; foreground props use normal object controls.</p>
      <details className="environment-adjustments"><summary>Edit transforms</summary><div className="skybox-controls">
      {(['position', 'rotation'] as const).map(field => <div key={field} className="environment-transform">{(['X', 'Y', 'Z'] as const).map((axis, i) => <label key={axis}>{field === 'position' ? 'Position' : 'Rotation'} {axis}<input aria-label={`Environment ${field} ${axis}`} type="number" step={field === 'position' ? '.1' : '1'} value={environment[field][i]} onChange={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value)) { const vector = [...environment[field]] as Environment['position']; vector[i] = value; update({ [field]: vector }); } }} /></label>)}</div>)}
      <label>Scale<input aria-label="Environment scale" type="number" min=".001" max="1000" step=".1" value={environment.scale} onChange={event => { const scale = event.target.valueAsNumber; if (Number.isFinite(scale) && scale >= .001 && scale <= 1000) update({ scale }); }} /></label>
      </div></details>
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
