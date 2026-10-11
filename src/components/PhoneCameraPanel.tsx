import { createElement, useEffect, useState, type ComponentProps } from 'react';
import { Camera, Circle, MoreHorizontal, Pause, Play, Plus, Smartphone, Square, X } from 'lucide-react';
import { phoneMappings, usePhoneMappings, usePhoneCamera, type PhoneCameraController } from '../scene/phoneCamera';
import { changeCameraView } from '../scene/cameraNavigation';
import { latencyPercentile } from '../core/phoneLatency';
import type { CameraRecording } from '../core/phoneMotion';
import { CAMERA_ID, MAX_SCENE_CAMERAS, sceneCameras } from '../core/project';
import { MAX_PAIRED_PHONES } from '../core/phoneProtocol';
import { studio as commands, useStudioFields } from '../core/store';
import DropdownMenu from './DropdownMenu';
import PhonePairingCard from './PhonePairingCard';

const redundantStatusMessages = new Set([
  'Pair your phone, then align POV.', 'Opening phone connection…', 'Scan this code in immersift Camera.', 'Paused.',
  'Move and look through the character’s eyes.', 'Recording your camera movement…', 'Recording your character performance…',
  'Move the phone to frame your shot.', 'Character POV is live.', 'Camera is live.',
]);

function PhoneSelect({ children, ...props }: ComponentProps<'select'>) {
  return <select {...props}><button type="button">{createElement('selectedcontent')}</button>{children}</select>;
}

export default function PhoneCameraPanel({ onClose }: { onClose: () => void }) {
  const mappings = usePhoneMappings();
  const [selected, setSelected] = useState(mappings[0]?.id);
  const mapping = mappings.find(item => item.id === selected) ?? mappings[0];
  const [debug, setDebug] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => { let active = true;
    fetch('/api/phone').then(response => response.json()).then(value => { if (active) setEnabled(value.enabled); }).catch(() => { if (active) setEnabled(false); });
    return () => { active = false; };
  }, []);
  return <aside className="assistant-panel phone-mapping-panel" aria-label="Phone mapping">
    <div className="panel-heading"><h2><Smartphone size={19} />Phone mapping</h2><div className="phone-panel-actions">
      <DropdownMenu label="Phone camera options" className="phone-options" items={[{ label: 'Debug information', checked: debug, onSelect: () => setDebug(!debug) },
        ...(mappings.length > 1 && mapping ? [{ label: 'Remove phone', onSelect: () => phoneMappings.remove(mapping.id) }] : [])]}><MoreHorizontal size={19} /></DropdownMenu>
      <button className="icon-button" aria-label="Close phone mapping" onClick={onClose}><X size={19} /></button></div></div>
    <div className="phone-mapping-picker">
      <label className="field-label"><span className="sr-only">Phone</span><PhoneSelect aria-label="Mapped phone" title={mapping?.name} value={mapping?.id ?? ''} onChange={event => setSelected(event.target.value)}>
        {mappings.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </PhoneSelect></label>
      <button className="button secondary" aria-label="Add phone" title="Add phone" disabled={!enabled || mappings.length >= MAX_PAIRED_PHONES} onClick={() => { const added = phoneMappings.add(); if (added) { setSelected(added.id); void added.controller.pair(); } }}><Plus size={17} /></button>
    </div>
    {enabled === false && <p className="inline-error">Phone bridge offline. Open the <a href="/phone-setup.html" target="_blank" rel="noreferrer">setup guide</a>.</p>}
    {mapping && <PhoneControls key={mapping.id} controller={mapping.controller} enabled={!!enabled} debug={debug} />}
  </aside>;
}

function PhoneControls({ controller, enabled, debug }: { controller: PhoneCameraController; enabled: boolean; debug: boolean }) {
  const phone = usePhoneCamera(controller);
  const studio = useStudioFields('project', 'objectId', 'phoneControl', 'exporting', 'preview');
  const characters = studio.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const cameras = sceneCameras(studio.project);
  const pov = phone.mode === 'pov', modeLocked = phone.aligned || phone.recording;
  const target = characters.find(object => object.id === phone.targetId);
  const cameraTargets = phone.mode === 'secondary' ? cameras.filter(camera => camera.id !== CAMERA_ID) : cameras;
  const [positions, setPositions] = useState(controller.positionDiagnostics);
  useEffect(() => {
    if (!debug) return;
    setPositions(controller.positionDiagnostics());
    const timer = setInterval(() => setPositions(controller.positionDiagnostics()), 250);
    return () => clearInterval(timer);
  }, [debug, controller]);
  const xyz = (value: number[] | null) => value ? value.map(number => number.toFixed(3)).join(', ') : '—';
  const preview = phone.preview, diagnostic = preview.diagnostics;
  const ms = (value: number | null | undefined) => value == null ? '—' : `${value.toFixed(1)} ms`;
  function exportResults() {
    const data = { capturedAt: new Date().toISOString(), browser: navigator.userAgent, ...preview,
      medianMs: latencyPercentile(diagnostic?.samples ?? [], .5), p95Ms: latencyPercentile(diagnostic?.samples ?? [], .95),
      measurement: 'Phone control event to decoded returned marker. Not physical motion-to-photon. Desktop receive-to-render excludes phone/network latency.' };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `immersift-latency-${preview.mode}-${Date.now()}.json`; a.click(); URL.revokeObjectURL(url);
  }
  function setRole(mode: 'camera' | 'pov' | 'secondary') {
    const character = characters.find(object => object.id === studio.objectId) ?? characters[0];
    controller.setMode(mode, mode === 'pov' ? character?.id ?? null : mode === 'secondary' ? cameras.find(camera => camera.id !== CAMERA_ID)?.id ?? null : CAMERA_ID);
  }
  return <>
    <section className="phone-recording-settings phone-mapping-role" aria-label="Connection settings">
      <label className="field-label">Role<PhoneSelect aria-label="Phone role" value={phone.mode} disabled={modeLocked} onChange={event => setRole(event.target.value as 'camera' | 'pov' | 'secondary')}>
        <option value="pov">POV</option><option value="camera">Camera</option><option value="secondary">Secondary camera</option>
      </PhoneSelect></label>
      {pov ? <label className="field-label">Character<PhoneSelect aria-label="POV character" value={target?.id ?? ''} disabled={modeLocked} onChange={event => controller.setMode('pov', event.target.value || null)}>
        <option value="" disabled>Select a character</option>{characters.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
      </PhoneSelect></label> : <label className="field-label">Camera<PhoneSelect aria-label="Mapped scene camera" value={phone.targetId ?? ''} disabled={modeLocked} onChange={event => controller.setMode(phone.mode, event.target.value || null)}>
        <option value="" disabled>Select a camera</option>{!studio.project.camera && phone.mode === 'camera' && <option value={CAMERA_ID}>Camera · created on alignment</option>}{cameraTargets.map(camera => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
      </PhoneSelect></label>}
      {pov && !characters.length && <p className="inline-error">Add a character to use POV.</p>}
      {(!studio.phoneControl || pov) && <button className="button secondary phone-add-camera" aria-label="Add scene camera" disabled={studio.exporting || !!studio.preview || cameras.length >= MAX_SCENE_CAMERAS || phoneMappings.get().some(mapping => mapping.controller.get().recording)} onClick={() => {
        try { const id = commands.addSceneCamera(); if (!pov) controller.setMode('secondary', id); else if (studio.phoneControl) void changeCameraView('shot', id); }
        catch (reason) { commands.patch({ status: (reason as Error).message }); }
      }}><Camera size={15} />Add camera</button>}
    </section>
    {!phone.pairing ? <button className="button primary" disabled={!enabled} onClick={() => void controller.pair()}>Pair iPhone</button> : <>
      {!phone.connected && <PhonePairingCard pairing={phone.pairing} connected={false} onRenew={() => void controller.pair()} />}
      <p className="phone-tracking" role="status"><span className={phone.tracking === 'normal' ? 'saved-dot' : ''} />{phone.connected ? phone.tracking === 'normal' ? 'Tracking ready' : 'Finding the room…' : 'Waiting for iPhone'}</p>
      <div className="phone-control-row">
        <button className="button secondary" aria-label="Set starting pose" title={pov ? 'Hold at eye level, face forward, then align.' : 'Hold the phone comfortably, then align.'} disabled={phone.tracking !== 'normal' || phone.recording || (pov ? !target : phone.mode === 'secondary' && !cameraTargets.some(camera => camera.id === phone.targetId))} onClick={() => void controller.align()}>Align</button>
        <button className="button secondary" aria-label={`${phone.paused ? 'Resume' : 'Pause'} ${pov ? 'character' : 'camera'}`} disabled={!phone.aligned} onClick={phone.paused ? controller.resume : controller.pause}>
          {phone.paused ? <Play size={15} /> : <Pause size={15} />}{phone.paused ? 'Resume' : 'Pause'}
        </button>
      </div>
      {phone.recording ? <button className="button phone-record" onClick={controller.stop}><Square size={15} />Stop & save · {phone.elapsed.toFixed(1)}s</button>
        : <button className="button phone-record" aria-label={pov ? 'Record POV performance' : 'Record camera move'} disabled={!phone.aligned || phone.paused} onClick={controller.record}><Circle size={15} />{pov ? 'Record POV' : 'Record camera'}</button>}
      <label className="phone-sensitivity" title={`10 cm on your phone = ${10 * phone.translationScale} cm in the scene.`}><span>Sensitivity <strong>{phone.translationScale}×</strong></span>
        <input aria-label="Movement sensitivity" type="range" min="1" max="10" step="0.5" value={phone.translationScale} disabled={phone.recording} onChange={event => controller.setTranslationScale(Number(event.target.value))} />
      </label>
      <details className="phone-details"><summary>Recording settings</summary><section className="phone-recording-settings" aria-label="Recording settings">
        <label className="field-label">Save key every<PhoneSelect aria-label="Save key every" value={phone.recordingOptions.intervalFrames} disabled={phone.recording} onChange={event => controller.configureRecording({ ...phone.recordingOptions, intervalFrames: Number(event.target.value) })}>
          {[1, 3, 6, 10, 15, 30].map(frames => <option key={frames} value={frames}>{frames === 1 ? 'Frame · 30 keys/s' : `${frames} frames · ${Number((frames / 30).toFixed(2))}s`}</option>)}
        </PhoneSelect></label>
        <label className="field-label">Interpolation<PhoneSelect aria-label="Recording interpolation" value={phone.recordingOptions.ease} disabled={phone.recording} onChange={event => controller.configureRecording({ ...phone.recordingOptions, ease: event.target.value as CameraRecording['ease'] })}>
          <option value="linear">Linear</option><option value="smooth">Ease in & out</option><option value="ease-in">Ease in</option><option value="ease-out">Ease out</option>
        </PhoneSelect></label>
        <p className="small-copy">30 fps timeline. {pov ? 'Saves root movement and head rotation.' : 'Saves camera movement.'}</p>
      </section></details>
      <div className="phone-session-actions">
        {phone.aligned && !phone.recording && <button className="button secondary" onClick={controller.stop}>Return to editing</button>}
        <button className="button secondary" aria-label="Disconnect phone" onClick={controller.disconnect}>Disconnect</button>
      </div>
      {debug && phone.connected && <section className="phone-latency" aria-label="Position tracking">
        <h3>Position tracking</h3>
        <dl><dt>Received phone XYZ (m)</dt><dd><output aria-label="Received phone position">{xyz(positions.received)}</output></dd>
          <dt>Mapped {pov ? 'character' : 'camera'} XYZ (m)</dt><dd><output aria-label={pov ? 'Mapped character position' : 'Mapped camera position'}>{xyz(positions.mapped)}</output></dd></dl>
        <p className="small-copy">Updates live without recording. Mapped position appears after Set starting pose. Stale readings clear after half a second. The inspector shows saved keys, not this live {pov ? 'character' : 'camera'} position.</p>
      </section>}
      {phone.connected && <details className="phone-details"><summary>Preview settings</summary><section className="phone-recording-settings" aria-label="Preview settings">
        <label className="field-label">Preview mode<PhoneSelect aria-label="Preview mode" value={preview.mode} onChange={event => void controller.configurePreview(event.target.value as 'jpeg' | 'webrtc', preview.fps)}>
          <option value="jpeg">JPEG baseline · 480×270 / 6 fps</option><option value="webrtc">WebRTC · 960×540</option>
        </PhoneSelect></label>
        {preview.mode === 'webrtc' && <label className="field-label">Target frame rate<PhoneSelect aria-label="Preview frame rate" value={preview.fps} onChange={event => void controller.configurePreview('webrtc', Number(event.target.value) as 30 | 60)}><option value={60}>60 fps</option><option value={30}>30 fps</option></PhoneSelect></label>}
        <p className="small-copy" role="status">{preview.status}</p>
        <button className="button secondary" onClick={() => void controller.configurePreview(preview.mode, preview.fps)}>Retry preview</button>
      </section></details>}
      {debug && phone.connected && <section className="phone-latency" aria-label="Latency experiment">
        <h3>Latency experiment</h3>
        <dl><dt>Phone input</dt><dd>{preview.poseHz.toFixed(1)} poses/s</dd><dt>Desktop receive → render</dt><dd>{ms(preview.receiveToRenderMs)}</dd>
          <dt>Canvas copy / capture rate</dt><dd>{ms(preview.copyMs)} / {preview.captureFps.toFixed(1)} fps</dd>
          <dt>Phone decoded video</dt><dd>{diagnostic?.fps.toFixed(1) ?? '—'} fps</dd><dt>Dropped / jitter / RTC RTT</dt><dd>{diagnostic?.dropped ?? '—'} / {ms(diagnostic?.jitterMs)} / {ms(diagnostic?.rttMs)}</dd>
          <dt>Pulse median / p95</dt><dd>{ms(latencyPercentile(diagnostic?.samples ?? [], .5))} / {ms(latencyPercentile(diagnostic?.samples ?? [], .95))}</dd>
        </dl>
        <p className="small-copy">{diagnostic?.samples.length ?? 0}/20 pulses returned · {diagnostic?.timedOut ?? 0} timed out. {diagnostic?.path}</p>
        <p className="small-copy">Run 20 pulses on the phone, then export before switching modes. This estimates control → decoded frame delay, not physical motion → screen latency.</p>
        <button className="button secondary" disabled={!diagnostic || !diagnostic.samples.length && !diagnostic.timedOut} onClick={exportResults}>Export latency results</button>
      </section>}
    </>}
    <details className="phone-details phone-help"><summary>Help</summary><div className="phone-help-copy">
      <p>{pov ? 'Look to turn the head; walk to move. Hold at eye level and face forward before aligning. Floor height stays fixed.' : 'Hold the phone comfortably and align, then move it to frame your camera.'}</p>
      {pov && <p>Drag in the camera pane to aim. Use WASD to move and Q/E for height. Your phone keeps its POV.</p>}
      <p>Sensitivity scales movement: 10 cm on your phone = {10 * phone.translationScale} cm in the scene.</p>
      <p>Camera images stay on your phone.</p>
    </div></details>
    {phone.message && !redundantStatusMessages.has(phone.message) && <p className="panel-copy" role="status">{phone.message}</p>}
  </>;
}
