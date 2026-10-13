import { useState } from 'react';
import type { HandSide, TrackedHand } from '../core/phoneHands';
import type { HandMount } from '../core/phoneProtocol';
import type { Vec3 } from '../core/project';
import type { PhoneCameraController, PhoneCameraState } from '../scene/phoneCamera';

export default function HandCalibrationControls({ controller, phone }: { controller: PhoneCameraController; phone: PhoneCameraState }) {
  const [rest, setRest] = useState(30), [reach, setReach] = useState(65), [error, setError] = useState('');
  const [calibrationSide, setCalibrationSide] = useState<HandSide>('Left');
  const side = phone.trackedHand === 'Both' ? calibrationSide : phone.trackedHand, calibration = phone.handCalibration, active = calibration.step !== 'idle';
  const ready = phone.handTracking && phone.connected && phone.aligned && phone.tracking === 'normal' && !phone.paused && !phone.recording;
  return <section className="phone-recording-settings" aria-label="Hand reach calibration">
    <h3>Hand tracking</h3>
    <p className="small-copy">{phone.handInput === 'mediapipe' ? 'MediaPipe only: show one hand. Depth, SAM, Kalman prediction, elbow cues and learned hand filtering are off. Reach is assumed at 45 cm.' : 'Fusion combines MediaPipe, depth and SAM. Calibrate reach when measured depth is unavailable.'}</p>
    {!active && <>
      <label className="field-label"><span>Tracking pipeline</span><select aria-label="Hand tracking pipeline" value={phone.handInput} disabled={phone.recording} onChange={event => controller.setHandInput(event.target.value as PhoneCameraState['handInput'])}><option value="mediapipe">MediaPipe only · one hand</option><option value="fused">Fusion · depth + SAM + Kalman</option></select></label>
      {phone.handInput === 'mediapipe' ? <p className="small-copy">This baseline treats the phone as the humanoid's eyes. Set the starting pose at eye level, looking straight ahead.</p> : <>
      <label className="field-label"><span>Camera placement</span><select aria-label="Hand camera placement" value={phone.handMount} disabled={phone.recording} onChange={event => { controller.setHandMount(event.target.value as HandMount); setError(''); }}><option value="head">POV / humanoid eyes</option><option value="tripod">External camera / tripod</option></select></label>
      {phone.handMount === 'head' ? <p className="small-copy">The phone is the character's eyes. Set the starting pose at eye level, looking straight ahead. Hand direction and palm/back visibility follow this view.</p> : <>
        <p className="small-copy">Stand at your reference position and enter where the camera is relative to your eyes. Positive values mean to your right, above your eyes, and in front of you. Set the starting pose after changing these settings.</p>
        {(['right', 'up', 'forward'] as const).map((direction, axis) => <label className="field-label" key={direction}><span>Camera {direction} offset (cm)</span><input aria-label={`Camera ${direction} offset`} type="number" min={-300} max={300} step={1} value={Math.round(phone.handCameraOffset[axis] * 1000) / 10} disabled={phone.recording} onChange={event => { const offset = [...phone.handCameraOffset] as Vec3; offset[axis] = Number(event.target.value) / 100; controller.setHandCameraOffset(offset); }} /></label>)}
        <label className="field-label"><span>Camera heading relative to you (°)</span><input aria-label="Hand camera heading" type="number" min={-180} max={180} step={5} value={Math.round(phone.handCameraYaw * 1800 / Math.PI) / 10} disabled={phone.recording} onChange={event => controller.setHandCameraYaw(Number(event.target.value) * Math.PI / 180)} /></label>
        <p className="small-copy">Use 0° when the camera looks in your forward direction, or 180° when it faces you. The character's body and gaze stay at the starting reference; the phone observes your hands independently. Body movement needs its own tracking source.</p>
        <button className="button secondary" disabled={phone.recording} onClick={() => controller.setHandCameraYaw(Math.PI)}>Camera faces me (180°)</button>
      </>}
      </>}
      <label className="field-label"><span>Tracked hands</span><select aria-label="Tracked hands" value={phone.trackedHand} disabled={phone.recording} onChange={event => { controller.setTrackedHand(event.target.value as TrackedHand); setError(''); }}><option value="Both" disabled={phone.handInput === 'mediapipe'}>Both</option><option value="Left">Left</option><option value="Right">Right</option></select></label>
      {phone.handInput === 'fused' && <>
      {phone.trackedHand === 'Both' && <label className="field-label"><span>Calibration hand</span><select aria-label="Calibration hand" value={calibrationSide} disabled={phone.recording} onChange={event => { setCalibrationSide(event.target.value as HandSide); setError(''); }}><option value="Left">Left</option><option value="Right">Right</option></select></label>}
      <label className="field-label"><span>Rest distance from phone (cm)</span><input aria-label="Rest hand distance" type="number" min={15} max={110} value={rest} disabled={phone.recording} onChange={event => setRest(Number(event.target.value))} /></label>
      <label className="field-label"><span>Full reach distance from phone (cm)</span><input aria-label="Full reach hand distance" type="number" min={25} max={120} value={reach} disabled={phone.recording} onChange={event => setReach(Number(event.target.value))} /></label>
      <p className="small-copy">Enter your approximate hand-to-phone distances for the relaxed and extended poses. Recalibrate if you change how you hold the phone.</p>
      <button className="button secondary" disabled={!ready} onClick={() => { setError(controller.startHandCalibration(side, rest / 100, reach / 100) ? '' : 'Use distances between 15 and 120 cm, with full reach at least 10 cm farther than rest.'); }}>Calibrate {side.toLowerCase()} hand</button>
      {!ready && <p className="small-copy">Enable hand tracking and set the starting POV pose before calibrating.</p>}
      {!!Object.keys(calibration.profiles).length && <p className="small-copy">Saved for this phone session: {Object.keys(calibration.profiles).join(', ')}.</p>}
      </>}
    </>}
    {active && <>
      <p role="status">{calibration.side} hand · {calibration.step === 'rest' ? '1 of 2: relaxed pose' : calibration.step === 'reach' ? '2 of 2: full reach' : 'Test your reach'}</p>
      <p className="small-copy">{calibration.message}</p>
      {calibration.step !== 'test' && <progress aria-label="Calibration hold progress" max={1} value={calibration.progress} />}
      {calibration.step === 'test' && <button className="button primary" disabled={!ready} onClick={() => { controller.saveHandCalibration(); }}>Save hand calibration</button>}
      <button className="button secondary" disabled={phone.recording} onClick={() => { controller.cancelHandCalibration(); setError(''); }}>Cancel calibration</button>
    </>}
    {!active && calibration.message && <p role="status" className="small-copy">{calibration.message}</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
