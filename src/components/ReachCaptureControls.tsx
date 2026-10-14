import { useEffect, useState } from 'react';
import { Quaternion, Vector3 } from 'three';
import { GRAB_CLOSE_AMOUNT, makeReachCup, type HandGrabDiagnostics } from '../core/handGrab';
import { sample, toQuaternion } from '../core/project';
import { studio, useStudioFields } from '../core/store';
import type { PhoneCameraController, PhoneCameraState } from '../scene/phoneCamera';
import ReachCameraFeed from './ReachCameraFeed';

const grabMessages: Record<HandGrabDiagnostics['status'], string> = {
  'no-object': 'Select a cup to test grabbing.',
  tracking: 'Show your hand clearly.',
  'low-confidence': 'Hand position uncertain. Show your palm clearly.',
  'incomplete-grip': 'Show your index, middle and ring fingers clearly.',
  'no-palm': 'Waiting for the character’s palm to track your hand.',
  'open-hand': 'Open your hand before grabbing.',
  'too-large': 'Object too large to grab. Keep every dimension within 60 cm.',
  'too-far': 'Move your palm nearer to the selected object.',
  ready: 'Close your grip to grab.',
  closing: 'Hold your grip briefly to grab.',
  holding: 'Open your hand to release.',
  releasing: 'Opening your hand to release.',
};

const grabMeasurements = (diagnostic: HandGrabDiagnostics) => [
  diagnostic.grip === undefined ? '' : `Grip ${Math.round(diagnostic.grip * 100)}% · closes at ${Math.round(GRAB_CLOSE_AMOUNT * 100)}%`,
  diagnostic.distance === undefined ? '' : `Palm distance ${Math.round(diagnostic.distance * 100)} cm · contact within 9 cm`,
].filter(Boolean).join(' · ');

function GrabFeedback({ controller, phone, objectName }: { controller: PhoneCameraController; phone: PhoneCameraState; objectName?: string }) {
  const enabled = phone.mode === 'pov' && phone.connected && phone.aligned && phone.tracking === 'normal' && !phone.paused
    && phone.handTracking && phone.handInput === 'mediapipe' && !!phone.grabTargetId;
  const [, setSnapshot] = useState('');
  useEffect(() => {
    if (!enabled) return;
    function refresh() {
      const current = controller.get();
      if (current.mode !== 'pov' || !current.connected || !current.aligned || current.tracking !== 'normal' || current.paused
        || !current.handTracking || current.handInput !== 'mediapipe' || current.grabTargetId !== phone.grabTargetId) return;
      const diagnostic = controller.grabDiagnostics();
      setSnapshot(`${grabMessages[diagnostic.status]}|${grabMeasurements(diagnostic)}`);
    }
    refresh();
    const timer = window.setInterval(refresh, 100);
    return () => window.clearInterval(timer);
  }, [controller, enabled, phone.grabTargetId]);
  // Read the current controller on render so reconnects and target changes cannot flash an old status.
  const diagnostic = enabled ? controller.grabDiagnostics() : undefined;
  const measurements = diagnostic && grabMeasurements(diagnostic);
  const message = phone.mode !== 'pov' ? 'Select POV mode to grab objects.'
    : phone.handInput !== 'mediapipe' ? 'Choose MediaPipe hand tracking to grab objects.'
    : !phone.grabTargetId ? grabMessages['no-object']
    : !phone.connected ? 'Connect your phone to track your hand.'
    : !phone.aligned ? 'Choose Set starting pose to begin grabbing.'
    : phone.paused ? 'Resume tracking to grab objects.'
    : phone.tracking !== 'normal' ? 'Waiting for normal camera tracking.'
    : phone.heldObjectId ? `Holding ${objectName ?? 'object'}`
    : diagnostic ? grabMessages[diagnostic.status] : 'Show your hand clearly.';
  return <>
    <p role="status">{message}</p>
    {measurements && <p className="small-copy" aria-label="Grab measurements">{measurements}</p>}
  </>;
}

export default function ReachCaptureControls({ controller, phone }: { controller: PhoneCameraController; phone: PhoneCameraState }) {
  const { project, time, exporting, preview } = useStudioFields('project', 'time', 'exporting', 'preview');
  const [error, setError] = useState('');
  const objects = project.objects.filter(object => object.kind === 'box' && !object.hidden);
  const locked = phone.recording || exporting || !!preview;
  function addCup() {
    if (!phone.targetId) return;
    try {
      const rotation: Quaternion = toQuaternion(sample(project, 'model', 'rotation', time, phone.targetId));
      const position = new Vector3(phone.trackedHand === 'Right' ? -.2 : .2, 1.42, .42)
        .applyQuaternion(rotation).add(new Vector3(...sample(project, 'model', 'position', time, phone.targetId)));
      const cup = makeReachCup(position.toArray()); studio.spawn(cup); controller.setGrabTarget(cup.id); setError('');
    } catch (reason) { setError((reason as Error).message); }
  }
  return <section className="phone-recording-settings" aria-label="Reach and grab">
    <h3>Reach and grab</h3>
    <label className="field-label"><span>Hand tracking</span><input type="checkbox" aria-label="Hand tracking" checked={phone.handTracking} disabled={locked} onChange={event => {
      controller.setHandInput('mediapipe'); controller.setHandTracking(event.target.checked);
    }} /></label>
    <label className="field-label"><span>Hand smoothing</span><select aria-label="Hand smoothing" value={phone.handFilter} disabled={locked || phone.handInput !== 'mediapipe'} onChange={event => controller.setHandFilter(event.target.value as PhoneCameraState['handFilter'])}><option value="kalman">Kalman</option><option value="one-euro">One Euro</option></select></label>
    <label className="field-label"><span>Reach amplification <span aria-label="Reach amplification value">{phone.handReachScale.toFixed(2)}×</span></span>
      <input type="range" aria-label="Reach amplification" min={1} max={2} step={.05} value={phone.handReachScale} disabled={locked || phone.handInput !== 'mediapipe'} onChange={event => controller.setHandReachScale(Number(event.target.value))} />
    </label>
    <p className="small-copy">Try 1.3–1.5× to reach the cup with less physical extension. The character's arm length still limits its reach.</p>
    <p className="small-copy">{phone.handInput === 'mediapipe' ? `MediaPipe + ${phone.handFilter === 'one-euro' ? 'One Euro' : 'Kalman'} · one arm. SLAM anchors the hand in 3D from Set starting pose; depth estimates reach. Gradual rest when hidden, smooth return when visible.` : 'Fused hand tracking uses its own motion filter.'}</p>
    {phone.handTracking && phone.connected && <ReachCameraFeed controller={controller} />}
    <label className="field-label"><span>Arm</span><select aria-label="Tracked arm" value={phone.trackedHand === 'Right' ? 'Right' : 'Left'} disabled={locked} onChange={event => controller.setTrackedHand(event.target.value as 'Left' | 'Right')}><option value="Left">Left</option><option value="Right">Right</option></select></label>
    <label className="field-label"><span>Grab object</span><select aria-label="Grab object" value={objects.some(object => object.id === phone.grabTargetId) ? phone.grabTargetId! : ''} disabled={locked} onChange={event => controller.setGrabTarget(event.target.value || null)}><option value="">Choose an object</option>{objects.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}</select></label>
    <button className="button secondary" disabled={locked || phone.aligned || !phone.targetId} onClick={addCup}>Add test cup</button>
    <p className="small-copy">Show only your selected hand. Open it, reach the cup, then close your grip near it. Open to release. Reach uses reliable camera depth when available, with palm size as a fallback.</p>
    {phone.handTracking && <GrabFeedback controller={controller} phone={phone} objectName={objects.find(object => object.id === phone.heldObjectId)?.name} />}
    <button className="button secondary" disabled={locked || !phone.connected || phone.tracking !== 'normal'} onClick={() => void controller.align()}>Set starting pose</button>
    {phone.aligned && !phone.recording && <button className="button primary" onClick={() => controller.record()}>Record reach</button>}
    {phone.recording && <button className="button primary" onClick={() => controller.stop()}>Stop &amp; save reach</button>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
