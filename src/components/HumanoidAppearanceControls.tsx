import { useEffect, useRef, useState } from 'react';
import { api, assetUrl } from '../core/api';
import { HUMANOID_PRESETS, MAX_TEXTURE_BYTES, skinColors, skinSettings, textureDimensions, type HumanoidSkin } from '../core/humanoidAppearance';
import { studio, useStudioFields } from '../core/store';
import ProgressStatus from './ProgressStatus';

export default function HumanoidAppearanceControls() {
  const state = useStudioFields('project', 'objectId', 'exporting', 'phoneControl', 'preview'), object = state.project.objects.find(item => item.id === state.objectId)!;
  const settings = skinSettings(object.appearance), colors = skinColors(settings);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mounted = useRef(true), uploading = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const blocked = busy || state.exporting || state.phoneControl || !!state.preview;
  function change(appearance?: HumanoidSkin) { setError(''); studio.object({ appearance }); }
  async function upload(file: File) {
    if (uploading.current || blocked) return;
    const projectId = state.project.id, objectId = object.id, original = JSON.stringify(object.appearance);
    uploading.current = true; setBusy(true); setError('');
    try {
      if (file.size > MAX_TEXTURE_BYTES || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Use a PNG, JPEG or WebP texture under 10 MB.');
      const image = await createImageBitmap(file);
      try { textureDimensions(image.width, image.height); } finally { image.close(); }
      const asset = await api.upload(file, 'texture'), current = studio.get();
      if (!mounted.current) return;
      const target = current.project.objects.find(item => item.id === objectId && !item.hidden);
      if (current.project.id !== projectId || current.objectId !== objectId || !target || JSON.stringify(target.appearance) !== original || current.exporting || current.phoneControl || current.preview) throw new Error('The character or scene changed during upload. Select it and upload again.');
      change({ ...skinSettings(target.appearance), bodyColor: '#ffffff', textureAssetId: asset.id });
    } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : 'The texture could not be uploaded.'); }
    finally { uploading.current = false; if (mounted.current) setBusy(false); }
  }
  return <details className="humanoid-appearance" open>
    <summary>Appearance</summary>
    <fieldset disabled={blocked}>
      <label className="field-label">Preset<select aria-label="Humanoid appearance preset" value={settings.preset} onChange={event => change({ preset: event.target.value as HumanoidSkin['preset'], ...(settings.textureAssetId ? { textureAssetId: settings.textureAssetId } : {}) })}>{HUMANOID_PRESETS.map(preset => <option value={preset.id} key={preset.id}>{object.modelAssetId && preset.id === 'mannequin' ? 'Original materials' : preset.name}</option>)}</select></label>
      <div className="skin-colors">{(['body', 'accent'] as const).map(part => <label key={part}><span>{part === 'body' ? 'Body color' : 'Accent color'}</span><input type="color" aria-label={part === 'body' ? 'Humanoid body color' : 'Humanoid accent color'} value={colors[part]} onChange={event => change({ ...settings, [part === 'body' ? 'bodyColor' : 'accentColor']: event.target.value })} /></label>)}</div>
      {settings.textureAssetId && <div className="skin-texture"><img src={assetUrl(settings.textureAssetId)} alt="Humanoid body texture" /><button className="button secondary" onClick={() => { const { textureAssetId: _texture, ...rest } = settings; change(rest); }}>Remove texture</button></div>}
      <label className="upload-label">{busy ? 'Uploading texture...' : settings.textureAssetId ? 'Replace body texture' : 'Upload body texture'}<input type="file" aria-label="Humanoid body texture" accept="image/png,image/jpeg,image/webp" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }} /></label>
      <p className="panel-copy">{object.modelAssetId ? 'Use a texture made for this character’s UV layout. Reset appearance restores its original materials.' : <>Use a texture made for this mannequin. Body color tints the texture; photos do not automatically wrap to fit. <a href="/models/humanoid-body-uv.svg" download>Download texture layout</a></>}</p>
      <button className="button secondary" disabled={object.appearance === undefined} onClick={() => change()}>Reset appearance</button>
    </fieldset>
    {busy && <ProgressStatus label="Uploading texture..." />}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </details>;
}
