import { useLayoutEffect, useRef, useState } from 'react';
import { Camera, MousePointer2, X } from 'lucide-react';
import { studio } from '../core/store';
import { CAMERA_ID } from '../core/project';
import type { ViewportFeedId } from './viewportFeeds';
import type { PhoneCameraController } from './phoneCamera';
import PhoneFeed from './PhoneFeed';
import WorkflowPanel from '../components/WorkflowPanel';
import { closeLayout, layoutGeometry, splitLayout, updateLayout, type ViewLayout, type LayoutDivider } from './viewportLayout';
import './viewportLayout.css';

export default function ViewportFeeds({ layout, cameras, onLayout, disabled, onPovTarget, characters, targetId, povTargetLocked = false, toolsHost, phoneController, onEditorView, navigationDisabled = false }: {
  onEditorView?: (view: 'orbit' | 'shot', paneKey: string) => void;
  navigationDisabled?: boolean;
  phoneController?: PhoneCameraController;
  toolsHost: HTMLDivElement | null;
  layout: ViewLayout; cameras: { id: string; name: string }[]; onLayout: (layout: ViewLayout) => void;
  disabled: boolean; onPovTarget: (id: string) => void; characters: { id: string; name: string }[]; targetId: string; povTargetLocked?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { panes, dividers } = layoutGeometry(layout);
  const hasEditor = panes.some(pane => pane.id === 'editor');
  useLayoutEffect(() => {
    const surface = host.current;
    if (!surface || !toolsHost) return;
    const align = () => {
      const bounds = surface.getBoundingClientRect(), toolbar = toolsHost.getBoundingClientRect();
      surface.style.setProperty('--view-toolbar-top', `${hasEditor ? toolbar.top - bounds.top : 8}px`);
      surface.style.setProperty('--view-toolbar-end', `${hasEditor ? toolbar.right - bounds.left + 8 : 8}px`);
    };
    const observer = new ResizeObserver(align);
    observer.observe(toolsHost); observer.observe(surface); align();
    return () => observer.disconnect();
  }, [toolsHost, hasEditor]);
  type Bounds = { x: number; y: number; width: number; height: number };
  const drag = useRef<{ key: string; x: number; y: number; kind: 'corner' | 'divider'; axis?: 'x' | 'y'; bounds: Bounds } | null>(null);
  const [preview, setPreview] = useState<(Bounds & { axis: 'x' | 'y'; ratio: number }) | null>(null);
  const choices = [{ id: 'editor', name: 'Editor' }, { id: 'pov', name: 'POV' }, ...(cameras.length ? cameras.map(camera => ({ id: `camera:${camera.id}`, name: camera.name })) : [{ id: 'new-camera', name: 'Camera' }]), { id: 'phone', name: 'Phone feed' }, { id: 'video', name: 'Video' }, { id: 'workflows', name: 'Workflows' }];
  function selectView(key: string, value: string) {
    if (value === 'new-camera') { studio.addCamera(); value = `camera:${CAMERA_ID}`; }
    onLayout(updateLayout(layout, key, node => node.kind === 'view' ? { ...node, view: value as ViewportFeedId,
      cameraId: value.startsWith('camera:') ? value.slice(7) : node.cameraId } : node));
  }
  function move(event: React.PointerEvent) {
    const start = drag.current, bounds = host.current?.getBoundingClientRect(); if (!start || !bounds) return;
    event.stopPropagation();
    const axis = start.axis ?? (Math.abs(event.clientX - start.x) >= Math.abs(event.clientY - start.y) ? 'x' : 'y');
    const local = axis === 'x' ? (event.clientX - bounds.x) / bounds.width : (event.clientY - bounds.y) / bounds.height;
    const origin = axis === 'x' ? start.bounds.x : start.bounds.y, size = axis === 'x' ? start.bounds.width : start.bounds.height;
    const ratio = Math.max(.2, Math.min(.8, (local - origin) / size));
    if (start.kind === 'divider') onLayout(updateLayout(layout, start.key, node => node.kind === 'split' ? { ...node, ratio } : node));
    else if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) setPreview({ ...start.bounds, axis, ratio });
  }
  function end(event: React.PointerEvent) {
    event.stopPropagation();
    if (drag.current?.kind === 'corner' && preview) onLayout(splitLayout(layout, drag.current.key, preview.axis, preview.ratio, `${drag.current.key}/${crypto.randomUUID()}`));
    drag.current = null; setPreview(null);
  }
  function start(event: React.PointerEvent, key: string, kind: 'corner' | 'divider', bounds: Bounds, axis?: 'x' | 'y') {
    if (disabled || event.button !== 0) return; event.preventDefault(); event.stopPropagation();
    drag.current = { key, kind, bounds, axis, x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId);
  }
  function separatorStyle(value: Bounds & { axis: 'x' | 'y'; ratio: number }, grip = false) {
    const inset = grip ? ' - 4px' : '';
    return value.axis === 'x' ? { left: `calc(${(value.x + value.width * value.ratio) * 100}%${inset})`, top: `${value.y * 100}%`, height: `${value.height * 100}%` } : { top: `calc(${(value.y + value.height * value.ratio) * 100}%${inset})`, left: `${value.x * 100}%`, width: `${value.width * 100}%` };
  }
  function resizeKey(event: React.KeyboardEvent, value: LayoutDivider) {
    const keys = value.axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (disabled || !keys.includes(event.key)) return; event.preventDefault(); event.stopPropagation();
    onLayout(updateLayout(layout, value.key, node => node.kind === 'split' ? { ...node, ratio: Math.max(.2, Math.min(.8, node.ratio + (event.key === keys[0] ? -.05 : .05))) } : node));
  }
  const cancel = () => { drag.current = null; setPreview(null); };
  return <div ref={host} className="composition-views" aria-label="Composition views">
    {panes.map((pane, index) => <div key={pane.key} className="composition-pane" data-view={pane.id} style={{ left: `${pane.x * 100}%`, top: `${pane.y * 100}%`, width: `${pane.width * 100}%`, height: `${pane.height * 100}%` }}>
      {pane.id === 'phone' && <PhoneFeed controller={phoneController} />}
      {pane.id === 'video' && <div className="viewport-video-background" role="img" aria-label="Blank video view" />}
      {pane.id === 'workflows' && <WorkflowPanel onClose={() => selectView(pane.key, 'editor')} onReferenceCreated={() => selectView(pane.key, studio.get().project.camera ? `camera:${CAMERA_ID}` : 'editor')} />}
      <div className={`composition-view-header${pane.y === 0 ? ' is-top-row' : ''}${hasEditor && pane.y === 0 && pane.x === 0 ? ' is-toolbar-adjacent' : ''}`}>
        <select aria-label={`View ${index + 1} type`} value={choices.some(choice => choice.id === pane.id) ? pane.id : 'editor'} disabled={disabled} onChange={event => selectView(pane.key, event.target.value)}>
          {choices.map(choice => <option key={choice.id} value={choice.id} disabled={choice.id === 'pov' && !characters.length}>{choice.name}</option>)}
        </select>
        {pane.id === 'pov' && <select aria-label={`View ${index + 1} POV character`} value={targetId} disabled={disabled || povTargetLocked} onChange={event => onPovTarget(event.target.value)}>{characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}</select>}
        {panes.length > 1 && <button type="button" aria-label={`Close view ${index + 1}`} disabled={disabled} onClick={() => onLayout(closeLayout(layout, pane.key))}><X size={13} /></button>}
      </div>
      {onEditorView && (pane.id === 'editor' || pane.id.startsWith('camera:')) && <div className="camera-switch composition-camera-switch" role="group" aria-label={`View ${index + 1} navigation`}
        style={{ bottom: pane.y + pane.height >= .999 ? 'calc(var(--timeline-overlay-height, 0px) + var(--timeline-tools-gap))' : '12px' }}>
        <button type="button" title="Drag to orbit; scroll to zoom" className={pane.id === 'editor' ? 'selected' : ''} aria-pressed={pane.id === 'editor'} disabled={disabled || navigationDisabled} onClick={() => onEditorView('orbit', pane.key)}><MousePointer2 size={15} />Orbit</button>
        <button type="button" title="Drag to aim; WASD to move; Q/E up/down" className={pane.id.startsWith('camera:') ? 'selected' : ''} aria-pressed={pane.id.startsWith('camera:')} disabled={disabled || navigationDisabled} onClick={() => onEditorView('shot', pane.key)}><Camera size={15} />Camera view</button>
      </div>}
      <button className="composition-split-corner" aria-label={`Split view ${index + 1}`} title="Drag inward to split; Enter splits evenly" disabled={disabled || panes.length >= 8}
        onPointerDown={event => start(event, pane.key, 'corner', pane)} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCapture={cancel}
        onClick={event => { if (event.detail === 0) onLayout(splitLayout(layout, pane.key, 'x', .5, `${pane.key}/${crypto.randomUUID()}`)); }} />
    </div>)}
    {dividers.map((value, index) => <div key={value.key} role="separator" tabIndex={disabled ? -1 : 0} aria-label={`Resize views ${index + 1}`} aria-orientation={value.axis === 'x' ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(value.ratio * 100)} aria-valuemin={20} aria-valuemax={80} className={`composition-divider axis-${value.axis}`} style={separatorStyle(value, true)}
      onPointerDown={event => start(event, value.key, 'divider', value, value.axis)} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={event => resizeKey(event, value)} />)}
    {preview && <div className={`composition-split-preview axis-${preview.axis}`} style={separatorStyle(preview)} />}
  </div>;
}
