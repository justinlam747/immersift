import EnvironmentPanel from './EnvironmentPanel';
import { useEffect, useState } from 'react';
import { Box, Camera, Image, Move3D, Plus, Rotate3D, Save, Trash2, X } from 'lucide-react';
import { api, assetUrl, type SavedObject } from '../core/api';
import { studio, useStudioFields } from '../core/store';
import { getSceneCamera, hasPrimaryCharacter, MAX_SCENE_CAMERAS, sample, sceneCameras, type Vec3 } from '../core/project';
import { objectFromSpec } from '../core/proposals';
import ObjectGenerationPanel from './ObjectGenerationPanel';
import CharacterGenerationPanel from './CharacterGenerationPanel';
import ObjectModelPreview from './ObjectModelPreview';
import ObjectFields from './ObjectFields';
import { skinColors, skinSettings } from '../core/humanoidAppearance';
import './objects.css';

const sections = { scene: 'Scene objects', object: 'Generate object', character: 'Generate character', library: 'Saved objects', environment: 'Environment' };
type Section = keyof typeof sections;

export default function ObjectsPanel({ onClose }: { onClose: () => void }) {
  const s = useStudioFields('project', 'objectId', 'exporting', 'phoneControl', 'preview');
  const [section, setSection] = useState<Section>('scene'), [visited, setVisited] = useState<Section[]>([]);
  const [previewTarget, setPreviewTarget] = useState<HTMLDivElement | null>(null);
  const [library, setLibrary] = useState<SavedObject[]>([]), [savedId, setSavedId] = useState('');
  const [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const [newKind, setNewKind] = useState<'box' | 'humanoid' | 'camera'>('box');
  useEffect(() => { let active = true; api.objects().then(items => { if (active) setLibrary(items); }).catch(reason => { if (active) setError(reason.message); }); return () => { active = false; }; }, []);
  const objects = s.project.objects.filter(object => !object.hidden);
  const cameras = sceneCameras(s.project);
  const object = objects.find(item => item.id === s.objectId), camera = getSceneCamera(s.project, s.objectId);
  const saved = library.find(item => item.id === savedId) ?? library[0];
  const blocked = s.exporting || s.phoneControl || !!s.preview;
  const skin = object?.kind === 'humanoid' ? skinSettings(object.appearance) : null;
  const colors = skin ? skinColors(skin) : null;
  const full = s.project.objects.length >= 32;
  const previewModel = section === 'scene' ? object : section === 'library' ? saved?.object : undefined;
  const environmentPreview = (s.preview ?? s.project).environment;
  const animated = s.project.tracks.some(track => track.objectId === s.objectId) || s.project.clips?.some(clip => clip.objectId === s.objectId);
  function changeSection(value: Section) {
    setSection(value); setVisited(items => items.includes(value) ? items : [...items, value]); setError('');
  }
  function edit() { studio.selectObject(s.objectId); onClose(); }
  async function save() {
    if (!object || saving) return;
    setSaving(true); setError('');
    try {
      const item = await api.saveObject({ ...object, scale: sample(s.project, 'model', 'scale', studio.get().time, object.id) });
      setLibrary(items => [item, ...items.filter(value => value.id !== item.id)]); setSavedId(item.id);
      studio.patch({ status: 'Object saved to your library.' });
    } catch (reason) { setError((reason as Error).message); }
    finally { setSaving(false); }
  }
  return <aside className="assistant-panel objects-panel" aria-label="Scene objects" inert={s.phoneControl}>
    <div className="panel-heading"><h2>Objects</h2><button className="icon-button" aria-label="Close objects panel" onClick={onClose}><X size={18} /></button></div>
    <section className="objects-preview" aria-label="Object preview">
      <div className="objects-preview-heading"><span>Preview</span><Rotate3D size={14} aria-label="Drag a model to orbit" /></div>
      <div className="objects-preview-content" ref={setPreviewTarget}>
        {previewModel && <ObjectModelPreview model={{ ...previewModel, dimensions: previewModel.dimensions.map((value, axis) => value * (previewModel.scale?.[axis] ?? 1)) as Vec3 }} />}
        {section === 'scene' && !object && <div className="objects-preview-empty">{camera ? <Camera size={28} /> : <Box size={28} />}<span>{camera ? `${camera.name} · 16:9` : 'Select or add an object'}</span></div>}
        {section === 'library' && !saved && <div className="objects-preview-empty"><Box size={28} /><span>Your saved objects appear here</span></div>}
        {section === 'environment' && (environmentPreview?.thumbnailAssetId ? <img className="environment-preview-image" src={assetUrl(environmentPreview.thumbnailAssetId)} alt={environmentPreview.name} /> : <div className="objects-preview-empty"><Image size={28} /><span>{s.project.skybox ? 'View your panorama in the scene' : 'Your environment preview appears here'}</span></div>)}
      </div>
    </section>
    <label className="field-label objects-section-select"><span className="sr-only">Objects section</span><select aria-label="Objects section" value={section} onChange={event => changeSection(event.target.value as Section)}>{Object.entries(sections).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <div className="objects-content">
      {section === 'scene' && <section className="objects-scene" aria-label="Edit scene objects">
        <label className="field-label">In this scene<select aria-label="Selected object" value={object?.id ?? camera?.id ?? ''} onChange={event => { studio.selectObject(event.target.value); studio.patch({ selectionActive: false }); }}>
          {!object && !camera && <option value="" disabled>Select an object</option>}
          {objects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          {cameras.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {(object || camera) && <fieldset className="objects-edit" disabled={blocked}>
          <div className="objects-selection-meta"><span>{camera ? 'Camera' : object?.kind === 'humanoid' ? 'Character' : 'Object'}</span><span>{animated ? 'Animated' : 'Static'}</span></div>
          {object && <ObjectFields object={object} onChange={studio.object} />}
          {skin && colors && <div className="humanoid-color-fields">
            <label className="field-label">Body color<input type="color" aria-label="Humanoid body color" value={colors.body} onChange={event => studio.object({ appearance: { ...skin, bodyColor: event.target.value } })} /></label>
            <label className="field-label">Accent color<input type="color" aria-label="Humanoid accent color" value={colors.accent} onChange={event => studio.object({ appearance: { ...skin, accentColor: event.target.value } })} /></label>
          </div>}
          <div className="objects-edit-actions"><button className="button secondary" onClick={edit}><Move3D size={14} />Edit transforms</button><button className="icon-button danger-text" aria-label={camera ? 'Remove camera' : 'Remove object'} title="Remove from scene · Undo available" onClick={() => studio.removeObject(s.objectId)}><Trash2 size={16} /></button></div>
          {object && <button className="objects-save" disabled={saving} onClick={() => void save()}><Save size={13} />{saving ? 'Saving...' : 'Save to library'}</button>}
        </fieldset>}
        {!objects.length && !cameras.length && <p className="panel-copy">Your scene is empty. Add an object below.</p>}
        <div className="objects-add"><label className="field-label">Add to scene<select aria-label="New object type" value={newKind} onChange={event => setNewKind(event.target.value as typeof newKind)}><option value="box">Box</option><option value="humanoid">Humanoid</option><option value="camera">Camera</option></select></label><button className="button secondary" disabled={blocked || (newKind === 'camera' ? cameras.length >= MAX_SCENE_CAMERAS : full || newKind === 'humanoid' && hasPrimaryCharacter(s.project))} onClick={() => { if (newKind === 'camera') { if (s.project.camera) studio.addSceneCamera(); else studio.addCamera(); } else if (newKind === 'humanoid') studio.add(); else studio.addBox(); }}><Plus size={15} />Add {newKind}</button></div>
        {full && <p className="panel-copy">Scene limit reached. Remove an object to add another.</p>}
      </section>}
      {section === 'library' && <section className="objects-library" aria-label="Saved objects">
        {saved ? <><label className="field-label">Saved object<select aria-label="Saved object" value={saved.id} onChange={event => setSavedId(event.target.value)}>{library.map(item => <option key={item.id} value={item.id}>{item.object.name}</option>)}</select></label><button className="button secondary" disabled={blocked || full || saved.object.kind === 'humanoid' && hasPrimaryCharacter(s.project)} onClick={() => { try { studio.spawn(objectFromSpec(saved.object, s.project)); onClose(); } catch (reason) { setError((reason as Error).message); } }}><Plus size={15} />Add to scene</button></> : <p className="panel-copy">Select a scene object and save it to reuse it here.</p>}
      </section>}
      {visited.includes('object') && <div hidden={section !== 'object'}><ObjectGenerationPanel key={s.project.id} previewTarget={section === 'object' ? previewTarget : null} /></div>}
      {visited.includes('character') && <div hidden={section !== 'character'}><CharacterGenerationPanel key={`character-${s.project.id}`} previewTarget={section === 'character' ? previewTarget : null} /></div>}
      {visited.includes('environment') && <div hidden={section !== 'environment'}><EnvironmentPanel key={s.project.id} /></div>}
      {error && <p role="alert" className="inline-error">{error}</p>}
    </div>
  </aside>;
}
