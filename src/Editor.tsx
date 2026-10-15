import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bone, Check, Diamond, Download, Eye, Film, FolderOpen, HelpCircle, Mic, MoreHorizontal, Pencil, Redo2, Save, Shapes, Smartphone, Undo2, Workflow, X } from 'lucide-react';
import { openSceneFile, saveSceneFile, openSavedProject, saveCurrentProject } from './core/projectSession';
import { SCENE_FILE_ACCEPT } from './core/sceneFile';
import ProjectNameDialog from './components/ProjectNameDialog';
import { hasTarget, sceneCameras } from './core/project';
import ObjectsPanel from './components/ObjectsPanel';
import ProjectsPanel from './components/ProjectsPanel';
import { studio, useStudioFields } from './core/store';
import Viewport from './scene/Viewport';
import { phoneMappings } from './scene/phoneCamera';
import { bodyCapture } from './scene/bodyCapture';
import TimelinePanel from './components/TimelinePanel';
import Inspector from './components/Inspector';
import DirectorPanel from './components/DirectorPanel';
import PhoneCameraPanel from './components/PhoneCameraPanel';
import OutputPage from './components/OutputPage';
import WorkflowPanel from './components/WorkflowPanel';
import { MIN_RENDER_DISTANCE, MAX_RENDER_DISTANCE } from './core/renderDistance';

function hasStoredOutput() {
  try { return !!localStorage.getItem('immersift-output-session-v1'); } catch { return false; }
}

export default function Editor({ onHome, onOutput, onOutputClose, outputOpen = false, active = true }: { onHome: () => void; onOutput: () => void; onOutputClose: () => void; outputOpen?: boolean; active?: boolean }) {
  useEffect(() => { if (!active) phoneMappings.disconnectAll(); }, [active]);
  useEffect(() => phoneMappings.disconnectAll, []);
  const s = useStudioFields('preview', 'project', 'objectId', 'status', 'phoneControl', 'exporting', 'undoCount', 'redoCount', 'showRig', 'showGrid', 'renderDistance', 'selectionActive', 'playing');
  const bodyCaptureActive = useSyncExternalStore(bodyCapture.subscribe, () => bodyCapture.get().active);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const [floatingHost, setFloatingHost] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<'scene' | 'animate'>(() => {
    try { return localStorage.getItem('immersift-show-timeline') === 'false' ? 'scene' : 'animate'; }
    catch { return 'animate'; }
  });
  useEffect(() => {
    try { localStorage.setItem('immersift-show-timeline', String(panel === 'animate')); } catch { /* Keep this session's setting when storage is unavailable. */ }
  }, [panel]);
  const [sidePanel, setSidePanel] = useState<'objects' | 'projects' | 'phone' | 'director' | null>(null);
  const [directorMounted, setDirectorMounted] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [outputMounted, setOutputMounted] = useState(() => outputOpen || !!s.project.generation || hasStoredOutput());
  useEffect(() => { if (outputOpen || s.project.generation) setOutputMounted(true); }, [outputOpen, s.project.generation]);
  useEffect(() => { if (outputOpen) setSidePanel(null); }, [outputOpen]);
  const [saving, setSaving] = useState(false);
  async function downloadScene() {
    if (saving) return;
    setSaving(true); setMenu(false);
    studio.patch({ playing: false, status: 'Packing scene and assets…' });
    try { await saveSceneFile(); }
    catch (error) { studio.patch({ status: `Could not save scene file. ${(error as Error).message}` }); }
    finally { setSaving(false); }
  }
  const [naming, setNaming] = useState(false);
  async function save(goHome = false) {
    if (saving) return;
    setSaving(true); studio.patch({ playing: false });
    try { await saveCurrentProject(); if (goHome) onHome(); }
    catch (error) { studio.patch({ status: `Could not save project. ${(error as Error).message}` }); }
    finally { setSaving(false); setMenu(false); }
  }
  function toggleSide(panel: typeof sidePanel) {
    if (panel === 'director') setDirectorMounted(true);
    setWorkflowOpen(false);
    if (outputOpen) onOutputClose();
    const keepEnvironmentPreview = s.preview?.environment && (sidePanel === 'director' && panel === 'objects' || sidePanel === 'objects' && panel === 'director');
    setSidePanel(current => current === panel ? null : panel);
    studio.patch({ ...(keepEnvironmentPreview ? {} : { preview: null }), playing: false }); setMenu(false);
  }
  const selectedObject = hasTarget(s.project, s.objectId);
  const [menu, setMenu] = useState(false);
  const [help, setHelp] = useState(false);
  const [notice, setNotice] = useState('');
  const [dismissedPreview, setDismissedPreview] = useState<typeof s.preview>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const modalClose = useRef<HTMLButtonElement>(null);
  const dialogOpen = help;
  function choosePanel(next: typeof panel) { setPanel(next); setMenu(false); }

  useEffect(() => {
    if (s.status.startsWith('Ready.') || s.status.startsWith('Key saved')) return;
    setNotice(s.status);
    const timer = setTimeout(() => setNotice(''), 3400);
    return () => clearTimeout(timer);
  }, [s.status]);
  useEffect(() => {
    if (!menu) return;
    function dismiss(e: PointerEvent) { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') { setMenu(false); menuButton.current?.focus(); } }
    document.addEventListener('pointerdown', dismiss); window.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', escape); };
  }, [menu]);
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (!active || saving || naming || studio.get().phoneControl || studio.get().exporting || dialogOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); void save(); return; }
      if (e.code === 'Space' && !menu && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement;
        if (target.isContentEditable || target.closest('input:not([type="range"]),textarea,select,[role="textbox"],dialog,[role="dialog"]')) return;
        e.preventDefault();
        if (!e.repeat) studio.togglePlay();
        return;
      }
      if ((e.target as HTMLElement).closest('input,textarea,select,option') || menu) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? studio.redo() : studio.undo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); studio.redo(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyK' && !studio.get().preview) { studio.get().timelineMode === 'velocity' && panel === 'animate' ? studio.addVelocityKey() : studio.addKey(); }
      if (e.code === 'KeyF') studio.patch({ frameRequest: studio.get().frameRequest + 1 });
      if (e.code === 'KeyG') studio.setMode('translate');
      if (e.code === 'KeyR') studio.setMode('rotate');
      if (e.code === 'KeyS' && studio.get().camera !== 'shot') studio.setMode('scale');
      if ((e.code === 'Delete' || e.code === 'Backspace') && !studio.get().preview) {
        e.preventDefault();
        if (panel === 'animate' && studio.get().timelineMode === 'velocity') studio.deleteVelocityKey();
        else if (studio.get().selectedKey) studio.deleteKey();
        else if (studio.get().selectedClip) studio.deleteClip();
        else if (studio.get().selectionActive) studio.removeObject();
      }
      if (e.code === 'Escape') studio.patch({ selectionActive: false, preview: null });
    }
    window.addEventListener('keydown', keyboard); return () => window.removeEventListener('keydown', keyboard);
  }, [active, dialogOpen, menu, saving, naming, panel]);
  useEffect(() => {
    if (!dialogOpen) return;
    studio.patch({ playing: false });
    const previous = document.activeElement as HTMLElement | null;
    modalClose.current?.focus();
    function trap(e: KeyboardEvent) {
      if (e.key === 'Escape') setHelp(false);
      if (e.key !== 'Tab') return;
      const items = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"] button'));
      if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items.at(-1)?.focus(); }
      if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0]?.focus(); }
    }
    window.addEventListener('keydown', trap);
    return () => { window.removeEventListener('keydown', trap); previous?.focus(); };
  }, [dialogOpen]);

  return <div className="app-shell">
    <header className="app-header" inert={saving || s.exporting}>
      <div ref={setToolsHost} className="header-transform-tools" />
      <div className="header-actions">
        <button className={`icon-button editor-workflow ${workflowOpen ? 'is-on' : ''}`} aria-label="Shot workflow" title="Shot workflow" aria-expanded={workflowOpen} onClick={() => { setWorkflowOpen(value => !value); setSidePanel(null); studio.patch({ preview: null, playing: false, directorPicking: false }); }}><Workflow size={17} /></button>
        <button className={`icon-button editor-output ${outputOpen ? 'is-on' : ''}`} aria-label="Output" title="Output" aria-expanded={outputOpen} onClick={onOutput}><Download size={16} /></button>
        <button className={`icon-button ${sidePanel === 'phone' ? 'is-on' : ''}`} aria-label="Phone mapping" title="Pair phones for camera tracking and POV navigation" aria-expanded={sidePanel === 'phone'} onClick={() => toggleSide('phone')}><Smartphone size={19} /></button>
        <button className={`icon-button ${sidePanel === 'director' ? 'is-on' : ''}`} aria-label="Director" title="Talk to Director" aria-expanded={sidePanel === 'director'} disabled={s.phoneControl} onClick={() => toggleSide('director')}><Mic size={18} /></button>
        <div className="menu-wrap" ref={menuRef} inert={s.phoneControl}>
          <button ref={menuButton} className={`icon-button ${menu ? 'is-on' : ''}`} aria-label="Scene menu" aria-expanded={menu} aria-controls="scene-menu" onClick={() => setMenu(!menu)}><MoreHorizontal size={22} /></button>
          {menu && <div id="scene-menu" className="scene-menu">
            <button aria-pressed={sidePanel === 'objects'} onClick={() => toggleSide('objects')}><Shapes size={16} />Objects</button>
            <button aria-pressed={panel === 'scene'} onClick={() => choosePanel('scene')}><Eye size={16} />Scene</button>
            <button aria-pressed={panel === 'animate'} onClick={() => choosePanel('animate')} disabled={!sceneCameras(s.project).length && !s.project.objects.some(o => !o.hidden)}><Film size={16} />Animate</button>
            <div className="menu-separator" />
            <button className="project-name-action" onClick={() => { setMenu(false); setNaming(true); }} aria-label="Rename project"><Pencil size={16} /><span>{s.project.name}</span></button>
            <div className="menu-separator" />
            <button disabled={!s.undoCount} onClick={() => { studio.undo(); setMenu(false); }}><Undo2 size={16} /> Undo</button>
            <button disabled={!s.redoCount} onClick={() => { studio.redo(); setMenu(false); }}><Redo2 size={16} /> Redo</button>
            <div className="menu-separator" />
            <button disabled={saving} onClick={() => void save()}><Save size={16} />{saving ? 'Saving project...' : 'Save project'}</button>
            <button onClick={() => void save(true)}><FolderOpen size={16} />All projects</button>
            <button onClick={() => toggleSide('projects')}><FolderOpen size={16} />Open saved project</button>
            <button onClick={() => { fileInput.current?.click(); setMenu(false); }}><FolderOpen size={16} /> Open scene</button>
            <button disabled={saving} onClick={() => void downloadScene()}><Download size={16} /> Save scene</button>
            <div className="menu-separator" />
            <button onClick={() => studio.patch({ showGrid: !s.showGrid })}><Shapes size={16} /> Show grid {s.showGrid && <Check className="menu-check" size={14} />}</button>
            <button aria-pressed={panel === 'animate'} onClick={() => choosePanel(panel === 'animate' ? 'scene' : 'animate')}><Film size={16} />Show timeline {panel === 'animate' && <Check className="menu-check" size={14} />}</button>
            <button onClick={() => studio.patch({ showRig: !s.showRig })}><Bone size={16} /> Show skeleton {s.showRig && <Check className="menu-check" size={14} />}</button>
            <label className="menu-render-distance">Render distance (m)<input aria-label="Render distance" type="number" min={MIN_RENDER_DISTANCE} max={MAX_RENDER_DISTANCE} step="10" key={s.renderDistance} defaultValue={s.renderDistance} onBlur={event => {
              const distance = event.target.valueAsNumber;
              studio.setRenderDistance(distance);
              event.target.value = String(studio.get().renderDistance);
            }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
            <div className="menu-separator" />
            <button onClick={() => { setMenu(false); setHelp(true); }}><HelpCircle size={16} /> Help & shortcuts</button>
          </div>}
        </div>
      </div>
      <input ref={fileInput} hidden type="file" accept={SCENE_FILE_ACCEPT} aria-label="Import scene file" onChange={async e => {
        const file = e.target.files?.[0]; if (!file) return;
        setSaving(true); studio.patch({ playing: false });
        try { await openSceneFile(file); }
        catch (error) { studio.patch({ status: error instanceof Error ? error.message : 'Could not load this scene.' }); }
        finally { setSaving(false); e.target.value = ''; }
      }} />
    </header>
    <div className={`workspace ${sidePanel || outputOpen ? 'with-panel' : ''}`} inert={saving}>
    <main className={`editor-main panel-${s.preview ? 'scene' : panel}${s.selectionActive && selectedObject && !s.playing && !s.preview ? ' has-selection' : ''}`}>
      <div className="stage-area" ref={setFloatingHost}><Viewport active={active} toolsHost={toolsHost} />
        {s.preview && !bodyCaptureActive && dismissedPreview !== s.preview && <div className="preview-banner">Preview · source project preserved <button className="text-link" onClick={() => studio.patch({ preview: null, playing: false })}>End preview</button><button className="icon-button" aria-label="Dismiss preview notice" onClick={() => setDismissedPreview(s.preview)}><X size={14} /></button></div>}
        {!s.phoneControl && s.selectionActive && selectedObject && !s.playing && !s.preview && <Inspector onClose={() => studio.patch({ selectionActive: false })} />}
        {notice && <div className="notice"><Check size={15} /><span>{notice}</span><button aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={14} /></button></div>}
      </div>
      {panel === 'animate' && !s.preview && <div inert={s.phoneControl || s.exporting} className="phone-timeline-lock"><TimelinePanel /></div>}
    </main>
    {sidePanel === 'objects' && <ObjectsPanel onClose={() => setSidePanel(null)} />}
    {sidePanel === 'phone' && <PhoneCameraPanel onClose={() => setSidePanel(null)} />}
    {directorMounted && <DirectorPanel open={sidePanel === 'director'} active={active} onOpen={() => toggleSide('director')} onClose={() => setSidePanel(null)} />}
    {sidePanel === 'projects' && <ProjectsPanel onClose={() => setSidePanel(null)} onOpen={async id => {
      setSaving(true); studio.patch({ playing: false });
      try { await openSavedProject(id); setSidePanel(null); }
      finally { setSaving(false); }
    }} />}
    {(outputMounted || outputOpen || !!s.project.generation) && <OutputPage open={outputOpen && active} onClose={onOutputClose} onOpen={onOutput} floatingHost={floatingHost} />}
    </div>
    {saving && <div className="project-saving" role="status">Saving project…</div>}
    {workflowOpen && active && <WorkflowPanel onClose={() => setWorkflowOpen(false)} />}
    {naming && <ProjectNameDialog name={s.project.name} title="Rename project" action="Save name" onClose={() => setNaming(false)} onSubmit={async name => { studio.rename(name); await saveCurrentProject(); }} />}
    <span className="status-message sr-only" role="status" aria-live="polite">{s.status}</span>
    {dialogOpen && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setHelp(false); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-heading">
        <button ref={modalClose} className="modal-close icon-button" aria-label="Close dialog" onClick={() => setHelp(false)}><X size={20} /></button>
          <span className="modal-symbol"><Diamond size={23} /></span><h2 id="modal-heading">Compose your reference.</h2>
          <ol><li>Open <strong>Objects</strong> to import a Gaussian splat or GLB environment and place a character.</li><li>Use <strong>Scene menu → Animate</strong> to edit keys, clips and curves, or pair a phone to record a camera take.</li><li>Reuse camera takes in your workflow, render a reference, and compare generation branches.</li></ol>
          <div className="shortcut-grid"><span><kbd>G</kbd> Move</span><span><kbd>R</kbd> Rotate</span><span><kbd>S</kbd> Scale</span><span><kbd>F</kbd> Frame selection</span><span><kbd>Space</kbd> Play / pause</span><span><kbd>Ctrl Z</kbd> Undo</span></div>
          <p className="help-disclosure">Press K to save a key and Delete to remove a selected key or clip. Camera references work without a motion backend.</p>
      </section>
    </div>}
  </div>;
}
