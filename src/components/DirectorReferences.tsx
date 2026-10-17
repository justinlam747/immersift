import { assetUrl } from '../core/api';
import { MAX_ENVIRONMENT_REFERENCES } from '../core/environment';
import type { DirectorSession } from '../core/directorSession';
import type { DirectorReference } from '../core/director';
import { Paperclip, X } from 'lucide-react';

export function ReferenceThumbnails({ references }: { references: DirectorReference[] }) {
  return <div className="director-reference-strip">{references.map(ref => <figure key={ref.assetId}><img src={assetUrl(ref.assetId)} alt={ref.label} loading="lazy" /></figure>)}</div>;
}

export default function DirectorReferences({ session, disabled }: { session: DirectorSession; disabled: boolean }) {
  const state = session.get();
  return <section className="director-references" aria-label="Director references">
    <label className="director-attach"><Paperclip size={14} />{state.uploading ? 'Uploading references…' : 'Attach images'}<input aria-label="Director reference images" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={disabled || state.references.length >= MAX_ENVIRONMENT_REFERENCES} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void session.attachReferences(files); }} /></label>
    {state.references.length > 1 && <p className="panel-copy">Up to eight views of the same space can guide one environment. Name an image to use it alone.</p>}
    <div className="director-reference-strip">{state.references.map(ref => <div key={ref.assetId}><img src={assetUrl(ref.assetId)} alt={ref.label || 'Reference image'} /><button type="button" className="director-reference-remove" aria-label={`Remove reference ${ref.label}`} disabled={disabled} onClick={() => session.removeReference(ref.assetId)}><X size={12} /></button></div>)}</div>

  </section>;
}
