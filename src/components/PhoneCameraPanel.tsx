import { createElement, useEffect, useState, type ComponentProps } from 'react';
import { MoreHorizontal, Plus, Shuffle, Smartphone, X } from 'lucide-react';
import { phoneMappings, usePhoneMappings, usePhoneCamera, type PhoneCameraController } from '../scene/phoneCamera';
import { changeCameraView } from '../scene/cameraNavigation';
import { CAMERA_ID, MAX_SCENE_CAMERAS, sceneCameras } from '../core/project';
import { MAX_PAIRED_PHONES } from '../core/phoneProtocol';
import { studio as commands, useStudioFields } from '../core/store';
import DropdownMenu from './DropdownMenu';
import PhonePairingCard from './PhonePairingCard';
import LocomotionControls from './LocomotionControls';
import ReachCaptureControls from './ReachCaptureControls';
import BodyCaptureControls from './BodyCaptureControls';
import PhoneFeed from '../scene/PhoneFeed';
import './phone-mapping.css';

const redundantStatusMessages = new Set([
  'Pair your phone, then align POV.', 'Opening phone connection…', 'Scan this code in immersift Camera.', 'Paused.',
  'Move and look through the character’s eyes.', 'Recording your camera movement…', 'Recording your character performance…',
  'Move the phone to frame your shot.', 'Character POV is live.', 'Camera is live.',
  'Phone control released. Saved motion is unchanged.',
  'Phone disconnected.', 'Phone disconnected. Any captured motion was saved; reconnect and set the starting pose again.',
]);

function PhoneSelect({ children, ...props }: ComponentProps<'select'>) {
  return <select {...props}><button type="button">{createElement('selectedcontent')}</button>{children}</select>;
}

export default function PhoneCameraPanel({ onClose }: { onClose: () => void }) {
  const mappings = usePhoneMappings();
  const [selected, setSelected] = useState(mappings[0]?.id);
  const mapping = mappings.find(item => item.id === selected) ?? mappings[0];
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => { let active = true;
    fetch('/api/phone').then(response => response.json()).then(value => { if (active) setEnabled(value.enabled); }).catch(() => { if (active) setEnabled(false); });
    return () => { active = false; };
  }, []);
  return <aside className="assistant-panel phone-mapping-panel" aria-label="Phone mapping">
    <div className="panel-heading"><h2><Smartphone size={19} />Phone mapping</h2><div className="phone-panel-actions">
      <DropdownMenu label="Phone camera options" className="phone-options" items={mappings.length > 1 && mapping ? [{ label: 'Remove phone', onSelect: () => phoneMappings.remove(mapping.id) }] : []}><MoreHorizontal size={19} /></DropdownMenu>
      <button className="icon-button" aria-label="Close phone mapping" onClick={onClose}><X size={19} /></button></div></div>
    <div className="phone-mapping-scroll">
    {mapping && <PhoneControls key={mapping.id} controller={mapping.controller} enabled={!!enabled} picker={<div className="phone-mapping-picker">
      <label className="field-label"><span>Phone</span><PhoneSelect aria-label="Mapped phone" title={mapping?.name} value={mapping?.id ?? ''} onChange={event => setSelected(event.target.value)}>
        {mappings.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </PhoneSelect></label>
      <button className="button secondary" aria-label="Add phone" title="Add phone" disabled={!enabled || mappings.length >= MAX_PAIRED_PHONES} onClick={() => { const added = phoneMappings.add(); if (added) { setSelected(added.id); void added.controller.pair(); } }}><Plus size={17} /></button>
    </div>} />}
    {enabled === false && <p className="inline-error">Phone bridge offline. Open the <a href="/phone-setup.html" target="_blank" rel="noreferrer">setup guide</a>.</p>}
    </div>
  </aside>;
}

function PhoneControls({ controller, enabled, picker }: { controller: PhoneCameraController; enabled: boolean; picker: React.ReactNode }) {
  const phone = usePhoneCamera(controller);
  const [captureMode, setCaptureMode] = useState<'phone' | 'body'>(phone.bodyTracking ? 'body' : 'phone');
  const motionCapture = phone.bodyTracking || captureMode === 'body';
  useEffect(() => {
    const current = controller.get();
    if (enabled && !current.pairing && !current.message.startsWith('Opening phone connection')) void controller.pair();
  }, [controller, enabled]);
  const studio = useStudioFields('project', 'objectId', 'phoneControl', 'exporting', 'preview');
  const characters = studio.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const cameras = sceneCameras(studio.project);
  const pov = phone.mode === 'pov', modeLocked = phone.aligned || phone.recording || phone.locomotionTest.enabled || phone.bodyTracking;
  const target = characters.find(object => object.id === phone.targetId);
  const cameraTargets = phone.mode === 'secondary' ? cameras.filter(camera => camera.id !== CAMERA_ID) : cameras;
  function setRole(mode: 'camera' | 'pov' | 'secondary') {
    const character = characters.find(object => object.id === studio.objectId) ?? characters[0];
    controller.setMode(mode, mode === 'pov' ? character?.id ?? null : mode === 'secondary' ? cameras.find(camera => camera.id !== CAMERA_ID)?.id ?? null : CAMERA_ID);
  }
  return <>
    <section className="phone-preview-slot" aria-label="Phone preview and pairing">
      {phone.connected ? <>
        <div className="phone-live-preview"><PhoneFeed controller={controller} /></div>
        <div className="phone-preview-caption"><span role="status"><span>iPhone paired.</span>{!motionCapture && phone.tracking !== 'waiting' && <span> · {phone.tracking === 'normal' ? 'Ready' : phone.tracking === 'limited' ? 'Limited' : 'Unavailable'}</span>}</span><button className="text-link" aria-label="Disconnect phone" onClick={controller.disconnect}>Disconnect</button></div>
      </> : phone.pairing ? <PhonePairingCard pairing={phone.pairing} onRenew={() => void controller.pair()} />
        : <div className="phone-pairing-placeholder"><Smartphone size={28} /><p>Pair your phone</p><button className="button secondary" disabled={!enabled || phone.message.startsWith('Opening phone connection')} onClick={() => void controller.pair()}>{phone.message.startsWith('Opening phone connection') ? 'Loading pairing code…' : 'Get pairing code'}</button></div>}
    </section>
    {picker}
    <div className="phone-capture-mode" role="group" aria-label="Capture mode">
      <button className="button secondary" aria-pressed={!motionCapture} disabled={modeLocked} onClick={() => setCaptureMode('phone')}>Phone movement</button>
      <button className="button secondary" aria-pressed={motionCapture} disabled={modeLocked} onClick={() => { controller.setLocomotionTest({ enabled: false }); controller.setHandTracking(false); setCaptureMode('body'); }}>Motion capture</button>
    </div>
    {motionCapture ? <BodyCaptureControls controller={controller} phone={phone} /> : <>
    <section className="phone-recording-settings phone-mapping-role" aria-label="Connection settings">
      <label className="field-label"><span>Role</span><PhoneSelect aria-label="Phone role" value={phone.mode} disabled={modeLocked} onChange={event => setRole(event.target.value as 'camera' | 'pov' | 'secondary')}>
        <option value="pov">POV</option><option value="camera">Camera</option><option value="secondary">Secondary camera</option>
      </PhoneSelect></label>
      <button className="button secondary phone-role-swap" aria-label="Swap phone role" title="Swap phone role" disabled={modeLocked} onClick={() => setRole(phone.mode === 'camera' ? 'pov' : phone.mode === 'pov' ? 'secondary' : 'camera')}><Shuffle size={17} /></button>
      {pov ? <label className="field-label"><span>Character</span><PhoneSelect aria-label="POV character" value={target?.id ?? ''} disabled={modeLocked} onChange={event => controller.setMode('pov', event.target.value || null)}>
        <option value="" disabled>Select a character</option>{characters.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
      </PhoneSelect></label> : <label className="field-label"><span>Camera</span><PhoneSelect aria-label="Mapped scene camera" value={phone.targetId ?? ''} disabled={modeLocked} onChange={event => controller.setMode(phone.mode, event.target.value || null)}>
        <option value="" disabled>Select a camera</option>{!studio.project.camera && phone.mode === 'camera' && <option value={CAMERA_ID}>Camera · created on alignment</option>}{cameraTargets.map(camera => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
      </PhoneSelect></label>}
      {(!studio.phoneControl || pov) && <button className="button secondary phone-add-camera" aria-label="Add scene camera" title="Add camera" disabled={studio.exporting || !!studio.preview || cameras.length >= MAX_SCENE_CAMERAS || phoneMappings.get().some(mapping => mapping.controller.get().recording)} onClick={() => {
        try { const id = commands.addSceneCamera(); if (!pov) controller.setMode('secondary', id); else if (studio.phoneControl) void changeCameraView('shot', id); }
        catch (reason) { commands.patch({ status: (reason as Error).message }); }
      }}><Plus size={17} /></button>}
      {pov && !characters.length && <p className="inline-error">Add a character to use POV.</p>}
    </section>
    <section className="phone-recording-settings phone-capture-actions" aria-label="Phone movement controls">
      <div className="phone-control-row">
        <button className="button secondary" disabled={!phone.connected || phone.recording || phone.tracking !== 'normal' || studio.exporting || !!studio.preview} onClick={() => void controller.align()}>Set starting pose</button>
        <button className="button secondary" disabled={!phone.aligned} onClick={() => phone.paused ? controller.resume() : controller.pause()}>{phone.paused ? 'Resume' : 'Pause'}</button>
      </div>
      <button className="button primary" disabled={!phone.recording && (!phone.aligned || phone.paused || studio.exporting || !!studio.preview)} onClick={() => phone.recording ? controller.stop() : controller.record()}>{phone.recording ? `Stop & save · ${phone.elapsed.toFixed(1)} s` : 'Record movement'}</button>
      {phone.aligned && !phone.recording && <button className="button secondary" onClick={controller.stop}>Release phone control</button>}
    </section>
    {pov && <><LocomotionControls controller={controller} phone={phone} />
      <details className="phone-details phone-reach-details"><summary>Hand tracking &amp; reach</summary><ReachCaptureControls controller={controller} phone={phone} /></details></>}
    </>}
    {phone.message && !redundantStatusMessages.has(phone.message) && <p className="panel-copy" role="status">{phone.message}</p>}
    <details className="phone-details phone-bottom-settings"><summary>Settings</summary>
    {!motionCapture && <>
    <section className="phone-recording-settings" aria-label="Phone look settings">
      <label className="field-label"><span>Horizontal assist</span><PhoneSelect aria-label="Horizontal assist" value={phone.horizontalAssist ? 'on' : 'off'} disabled={phone.recording} onChange={event => controller.setHorizontalAssist(event.target.value === 'on')}>
        <option value="on">On</option><option value="off">Off</option>
      </PhoneSelect></label>
      <p className="small-copy">Keep left/right pans level. Tilt farther for diagonal looks.</p>
    </section>
    <section className="phone-recording-settings" aria-label="Recording settings">
      <label className="field-label"><span>Save key every</span><PhoneSelect aria-label="Save key every" value={phone.recordingOptions.intervalFrames} disabled={phone.recording} onChange={event => controller.configureRecording({ ...phone.recordingOptions, intervalFrames: Number(event.target.value) })}>
        {[1, 2, 3, 6, 15, 30].map(interval => <option key={interval} value={interval}>{interval} {interval === 1 ? 'frame' : 'frames'}</option>)}
      </PhoneSelect></label>
      <label className="field-label"><span>Interpolation</span><PhoneSelect aria-label="Recording interpolation" value={phone.recordingOptions.ease} disabled={phone.recording} onChange={event => controller.configureRecording({ ...phone.recordingOptions, ease: event.target.value as typeof phone.recordingOptions.ease })}>
        <option value="linear">Linear</option><option value="smooth">Smooth</option><option value="ease-in">Ease in</option><option value="ease-out">Ease out</option>
      </PhoneSelect></label>
    </section>
    </>}
    <section className="phone-recording-settings phone-preview-settings" aria-label="Phone preview settings">
      <label className="field-label"><span>Quality</span><PhoneSelect aria-label="Preview quality" value={phone.preview.quality} onChange={event => void controller.configurePreview(phone.preview.mode, phone.preview.fps, event.target.value as typeof phone.preview.quality)}>
        <option value="low">Low · 360p</option>
        <option value="standard">Standard · 540p</option>
        <option value="high">High · 720p</option>
      </PhoneSelect></label>
      {phone.preview.mode === 'webrtc' && <label className="field-label"><span>Frame rate</span><PhoneSelect aria-label="Preview frame rate" value={phone.preview.fps} onChange={event => void controller.configurePreview('webrtc', Number(event.target.value) as 30 | 60)}>
        <option value={30}>30 fps</option><option value={60}>60 fps</option>
      </PhoneSelect></label>}
      {phone.connected && <><p className="small-copy" role="status">{phone.preview.status}</p><button className="button secondary" onClick={() => void controller.configurePreview(phone.preview.mode)}>Retry preview</button></>}
    </section>
    </details>
  </>;
}
