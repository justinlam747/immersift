import { assetUrl } from '../core/api';
import { environmentCost } from '../core/environment';
import type { DirectorSession } from '../core/directorSession';
import type { DirectorAction, DirectorReference } from '../core/director';
import { X } from 'lucide-react';

export function ReferenceThumbnails({ references }: { references: DirectorReference[] }) {
  return <div className="director-reference-strip">{references.map(ref => <figure key={ref.assetId}><img src={assetUrl(ref.assetId)} alt={ref.label} loading="lazy" /><figcaption>{ref.label}</figcaption></figure>)}</div>;
}

export default function DirectorReferences({ session, disabled }: { session: DirectorSession; disabled: boolean }) {
  const state = session.get();
  return <section className="director-references" aria-label="Director references" onDragOver={event => { event.preventDefault(); }} onDrop={event => { event.preventDefault(); if (!disabled) void session.attachReferences(Array.from(event.dataTransfer.files)); }}>
    <label className="upload-label">{state.uploading ? 'Uploading references…' : 'Attach or drop reference images'}<input aria-label="Director reference images" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={disabled || state.references.length >= 4} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void session.attachReferences(files); }} /></label>
    <div className="director-reference-strip">{state.references.map(ref => <div key={ref.assetId}><img src={assetUrl(ref.assetId)} alt={ref.label || 'Reference image'} /><input aria-label={`Reference label ${ref.assetId}`} value={ref.label} maxLength={120} disabled={disabled} onChange={event => session.labelReference(ref.assetId, event.target.value)} onBlur={event => { if (!event.target.value.trim()) session.labelReference(ref.assetId, 'Reference'); }} /><button type="button" aria-label={`Remove reference ${ref.label}`} disabled={disabled} onClick={() => session.removeReference(ref.assetId)}><X size={14} /></button></div>)}</div>
    <label className="director-quality">Environment quality<select aria-label="Director environment quality" value={state.environmentQuality} disabled={disabled} onChange={event => session.setEnvironmentQuality(event.target.value as 'standard' | 'draft')}><option value="standard">Standard</option><option value="draft">Draft</option></select><span>${environmentCost(state.environmentQuality).usd.toFixed(2)} USD per environment</span></label>
  </section>;
}

export function GenerationInputs({ actions }: { actions: DirectorAction[] }) {
  return <div className="director-generation-inputs">{actions.map((action, index) => (action.kind === 'generate_environment' || action.kind === 'generate_object') && <details key={index}><summary>{action.name} · {action.sourceAssetId ? action.kind === 'generate_environment' ? 'Follow reference image' : 'Image to mesh' : 'Text generation'}</summary>{action.sourceAssetId && <img src={assetUrl(action.sourceAssetId)} alt={`${action.name} generation reference`} />}<p>{action.prompt || 'Image only — no additional visual changes.'}</p></details>)}</div>;
}
