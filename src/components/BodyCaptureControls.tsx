import { useState } from 'react';
import { Vector3 } from 'three';
import { studio, useStudioFields } from '../core/store';
import { sample, toQuaternion } from '../core/project';
import { makeSquishyBall } from '../core/squishyBall';
import { EXPERIMENTAL_OBJECT_INTERACTIONS } from '../core/releaseFeatures';
import { bodyCapture, useBodyCapture } from '../scene/bodyCapture';
import type { PhoneCameraController, PhoneCameraState } from '../scene/phoneCamera';

export default function BodyCaptureControls({ controller, phone }: { controller: PhoneCameraController; phone: PhoneCameraState }) {
  const editor = useStudioFields('project', 'objectId', 'exporting', 'preview', 'phoneControl');
  const capture = useBodyCapture(), active = capture.active && capture.phoneId === controller.id;
  const characters = editor.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const [targetId, setTargetId] = useState(''), [error, setError] = useState('');
  const selected = characters.find(object => object.id === (active ? capture.objectId : targetId)) ?? characters.find(object => object.id === editor.objectId) ?? characters[0];
  function action(operation: () => void) { setError(''); try { operation(); } catch (reason) { setError((reason as Error).message); } }
  return <section className="phone-recording-settings body-capture-controls" aria-label="Full-body posing">
    <h3>Full-body posing</h3>
    <p className="small-copy">Place the phone on a stand facing you, with your head and feet in frame. Your pose maps onto the character in place.</p>
    <label className="field-label"><span>Character</span><select aria-label="Body capture character" value={selected?.id ?? ''} disabled={active} onChange={event => setTargetId(event.target.value)}>
      {!characters.length && <option value="">Add a humanoid first</option>}{characters.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
    </select></label>
    {EXPERIMENTAL_OBJECT_INTERACTIONS && <section className="phone-recording-settings" aria-label="Squishy ball test">
      <h3>Squishy ball</h3>
      <p className="small-copy">Add a ball, then move it within the character’s reach before starting capture. Press or punch it to squash it. Record a body take to save the ball’s motion too.</p>
      <button className="button secondary" disabled={capture.active || !selected || editor.exporting || !!editor.preview || editor.phoneControl} onClick={() => action(() => {
        setTargetId(selected!.id);
        const position = new Vector3(.2, 1, .55).applyQuaternion(toQuaternion(sample(editor.project, 'model', 'rotation', studio.get().time, selected!.id)))
          .add(new Vector3(...sample(editor.project, 'model', 'position', studio.get().time, selected!.id)));
        studio.spawn(makeSquishyBall(position.toArray()));
      })}>Add squishy ball</button>
    </section>}
    <div className="panel-actions">
      <button className={`button ${active ? 'secondary' : 'primary'}`} disabled={!active && (!phone.connected || !selected || editor.exporting || !!editor.preview || editor.phoneControl || capture.active)}
        onClick={() => action(() => active ? bodyCapture.stop() : bodyCapture.start(controller, selected!.id))}>{active ? 'Stop body capture' : 'Start body capture'}</button>
      {active && <><button className="button secondary" disabled={!capture.tracking || capture.recording} onClick={() => action(bodyCapture.savePose)}>Save body pose</button>
        <button className="button secondary" disabled={!capture.tracking && !capture.recording} onClick={() => action(capture.recording ? bodyCapture.finishRecording : bodyCapture.record)}>{capture.recording ? 'Save body take' : 'Record body take'}</button></>}
    </div>
    <p role="status" aria-label="Body capture status">{capture.phoneId === controller.id || !capture.active ? capture.message : 'Another phone is capturing the body.'}{active && capture.recording ? ` · ${capture.elapsed.toFixed(1)} s` : ''}</p>
    {!phone.connected && <p className="small-copy">Pair your iPhone to start full-body posing.</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
