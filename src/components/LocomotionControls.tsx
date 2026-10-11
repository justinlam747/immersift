import { useEffect, useState } from 'react';
import { defaultLocomotionSettings, locomotionModes, type LocomotionOverride, type LocomotionSettings } from '../core/phoneWalk';
import type { PhoneCameraController, PhoneCameraState } from '../scene/phoneCamera';

export default function LocomotionControls({ controller, phone }: { controller: PhoneCameraController; phone: PhoneCameraState }) {
  const settings = phone.locomotion, test = phone.locomotionTest;
  const [status, setStatus] = useState(controller.locomotionStatus());
  useEffect(() => {
    if (!test.enabled && !phone.aligned) { setStatus(undefined); return; }
    const timer = setInterval(() => setStatus(controller.locomotionStatus()), 200);
    return () => clearInterval(timer);
  }, [controller, test.enabled, phone.aligned]);
  useEffect(() => () => controller.setLocomotionTest({ enabled: false }), [controller]);
  const configure = (patch: Partial<LocomotionSettings>) => controller.setLocomotion({ ...settings, ...patch });
  return <section className="locomotion-controls" aria-label="Walking settings">
    <h3>Walking</h3>
    {status && <p className="small-copy" role="status">Playing {status.mode} · {status.speed.toFixed(2)} m/s</p>}
    <label className="field-label"><span>Movement speed · {phone.translationScale.toFixed(1)}×</span>
      <input aria-label="Movement speed" type="range" min="0.5" max="10" step="0.1" value={phone.translationScale} disabled={phone.recording} onChange={event => controller.setTranslationScale(Number(event.target.value))} />
    </label>
    <details><summary>Animation speed ranges</summary>
      <p className="small-copy">Ranges use movement speed after the multiplier, in meters per second for a standard-size character.</p>
      {([
        ['idleThreshold', 'Walk starts', .03, .5], ['jogThreshold', 'Jog starts', .3, 4], ['runThreshold', 'Run starts', .6, 8],
      ] as const).map(([key, label, min, max]) => <label className="field-label" key={key}><span>{label}</span>
        <input aria-label={label} type="number" min={min} max={max} step="0.01" value={settings[key]} disabled={phone.recording} onChange={event => configure({ [key]: Number(event.target.value) })} />
      </label>)}
      <label className="field-label"><span>Step length · {settings.stride.toFixed(2)}×</span>
        <input aria-label="Step length" type="range" min="0.4" max="1.4" step="0.05" value={settings.stride} disabled={phone.recording} onChange={event => configure({ stride: Number(event.target.value) })} />
      </label>
      {locomotionModes.map(mode => <label className="field-label" key={mode}><span>{mode} playback · {settings.playback[mode].toFixed(2)}×</span>
        <input aria-label={`${mode} playback`} type="range" min="0.25" max="2" step="0.05" value={settings.playback[mode]} disabled={phone.recording} onChange={event => configure({ playback: { ...settings.playback, [mode]: Number(event.target.value) } })} />
      </label>)}
      <button className="button secondary" disabled={phone.recording} onClick={() => controller.setLocomotion(structuredClone(defaultLocomotionSettings))}>Reset walking settings</button>
    </details>
    <details><summary>Test on desktop</summary>
      <p className="small-copy">Preview in place without a phone. Orbit around the character to inspect its movement. Scene keyframes stay unchanged.</p>
      <label className="field-label"><span>Animation</span><select aria-label="Test animation" value={test.mode} onChange={event => controller.setLocomotionTest({ mode: event.target.value as LocomotionOverride })}>
        <option value="auto">Automatic from speed</option>{locomotionModes.map(mode => <option value={mode} key={mode}>{mode}</option>)}
      </select></label>
      <label className="field-label"><span>Test speed · {(test.speed * phone.translationScale).toFixed(2)} m/s effective</span>
        <input aria-label="Test speed" type="range" min="0" max="5" step="0.05" value={test.speed} onChange={event => controller.setLocomotionTest({ speed: Number(event.target.value) })} />
      </label>
      <label className="field-label"><span>Direction</span><select aria-label="Test direction" value={test.direction} onChange={event => controller.setLocomotionTest({ direction: Number(event.target.value) as 1 | -1 })}>
        <option value="1">Forward</option><option value="-1">Backward</option>
      </select></label>
      <button className="button secondary" disabled={phone.aligned || phone.recording || !phone.targetId || !!phone.lastTake} onClick={() => controller.setLocomotionTest({ enabled: !test.enabled })}>{test.enabled ? 'Stop walking test' : 'Start walking test'}</button>
      {test.enabled && <p className="small-copy" role="status">Desktop walking test is playing.</p>}
    </details>
  </section>;
}
