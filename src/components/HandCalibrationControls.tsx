import { useState } from 'react';
import type { HandSide, TrackedHand } from '../core/phoneHands';
import type { PhoneCameraController, PhoneCameraState } from '../scene/phoneCamera';

export default function HandCalibrationControls({ controller, phone }: { controller: PhoneCameraController; phone: PhoneCameraState }) {
  const [rest, setRest] = useState(30), [reach, setReach] = useState(65), [error, setError] = useState('');
  const [calibrationSide, setCalibrationSide] = useState<HandSide>('Left');
  const side = phone.trackedHand === 'Both' ? calibrationSide : phone.trackedHand, calibration = phone.handCalibration, active = calibration.step !== 'idle';
  const ready = phone.handTracking && phone.connected && phone.aligned && phone.tracking === 'normal' && !phone.paused && !phone.recording;
  return <section className="phone-recording-settings" aria-label="Hand reach calibration">
    <h3>Calibrate reach</h3>
    <p className="small-copy">Track both hands with a tripod, or select your free hand when holding the phone.</p>
    <p className="small-copy">Set the starting pose near eye level. Keep your palm facing the camera during calibration. Supported iPhones use measured depth; calibration improves estimated reach when depth is unavailable.</p>
    {!active && <>
      <label className="field-label"><span>Tracked hands</span><select aria-label="Tracked hands" value={phone.trackedHand} disabled={phone.recording} onChange={event => { controller.setTrackedHand(event.target.value as TrackedHand); setError(''); }}><option value="Both">Both</option><option value="Left">Left</option><option value="Right">Right</option></select></label>
      {phone.trackedHand === 'Both' && <label className="field-label"><span>Calibration hand</span><select aria-label="Calibration hand" value={calibrationSide} disabled={phone.recording} onChange={event => { setCalibrationSide(event.target.value as HandSide); setError(''); }}><option value="Left">Left</option><option value="Right">Right</option></select></label>}
      <label className="field-label"><span>Rest distance from phone (cm)</span><input aria-label="Rest hand distance" type="number" min={15} max={110} value={rest} disabled={phone.recording} onChange={event => setRest(Number(event.target.value))} /></label>
      <label className="field-label"><span>Full reach distance from phone (cm)</span><input aria-label="Full reach hand distance" type="number" min={25} max={120} value={reach} disabled={phone.recording} onChange={event => setReach(Number(event.target.value))} /></label>
      <p className="small-copy">Enter your approximate hand-to-phone distances for the relaxed and extended poses. Recalibrate if you change how you hold the phone.</p>
      <button className="button secondary" disabled={!ready} onClick={() => { setError(controller.startHandCalibration(side, rest / 100, reach / 100) ? '' : 'Use distances between 15 and 120 cm, with full reach at least 10 cm farther than rest.'); }}>Calibrate {side.toLowerCase()} hand</button>
      {!ready && <p className="small-copy">Enable hand tracking and set the starting POV pose before calibrating.</p>}
      {!!Object.keys(calibration.profiles).length && <p className="small-copy">Saved for this phone session: {Object.keys(calibration.profiles).join(', ')}.</p>}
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
