import { useEffect, useRef, useState } from 'react';
import { useStudioFields } from '../core/store';
import { bodyCapture, useBodyCapture } from '../scene/bodyCapture';
import { createForearmTracker } from '../scene/forearmTracker';
import { createHandImageStream } from '../scene/handImageStream';
import type { PhoneCameraController, PhoneCameraState } from '../scene/phoneCamera';
import './reach-capture.css';

const connections = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 31], [24, 26], [26, 28], [28, 32], [0, 7], [0, 8]];

function BodyCameraFeed({ controller }: { controller: PhoneCameraController }) {
  const canvas = useRef<HTMLCanvasElement>(null), status = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const stream = createHandImageStream(); let tracker = createForearmTracker();
    let frame = 0, epoch = -1, observedKey = '', drawnKey = '', displayedStatus = '';
    function draw() {
      // Disconnect resets the sensor epoch too. Keep its usable take before treating a new clock as a retake.
      bodyCapture.tick();
      const debug = controller.handDebug(), sensor = debug.sensors.video ?? debug.sensors.frame;
      if (epoch !== debug.sensorEpoch) {
        if (epoch !== -1) { tracker.dispose(); tracker = createForearmTracker(); bodyCapture.resetSource(); }
        epoch = debug.sensorEpoch; stream.reset(); observedKey = ''; drawnKey = '';
      }
      if (sensor) stream.request({ key: `${epoch}:${sensor.seq}:${sensor.time}`, seq: sensor.seq, time: sensor.time, rgb: sensor.rgb });
      const image = stream.current();
      const age = debug.sensors.videoAgeMs ?? debug.sensors.frameAgeMs ?? Infinity;
      if (image && age < 750) tracker.request(image.image, image.source);
      const observation = tracker.current()?.body;
      if (observation && observation.key !== observedKey) {
        observedKey = observation.key;
        if (age < 750 && sensor && sensor.time - observation.time <= .5 && sensor.time >= observation.time) bodyCapture.observe(observation);
      }
      const context = canvas.current?.getContext('2d');
      const key = image ? `${image.source.key}:${observation?.key}:${age < 750}` : '';
      if (image && context && canvas.current && key !== drawnKey) {
        const { width, height } = image.source.rgb;
        if (canvas.current.width !== width) canvas.current.width = width;
        if (canvas.current.height !== height) canvas.current.height = height;
        context.drawImage(image.image, 0, 0, width, height);
        if (observation && age < 750 && Math.abs(image.source.time - observation.time) <= .15) {
          context.strokeStyle = '#e8b46a'; context.fillStyle = '#e8b46a'; context.lineWidth = Math.max(2, width / 250);
          const points = observation.landmarks;
          const visible = (index: number) => points[index]?.visibility >= .65;
          for (const [a, b] of connections) if (visible(a) && visible(b)) {
            context.beginPath(); context.moveTo(points[a].x * width, points[a].y * height);
            context.lineTo(points[b].x * width, points[b].y * height); context.stroke();
          }
          for (const point of points) if (point.visibility >= .65) {
            context.beginPath(); context.arc(point.x * width, point.y * height, Math.max(2, width / 180), 0, Math.PI * 2); context.fill();
          }
        }
        drawnKey = key;
      }
      const nextStatus = tracker.status().includes('unavailable') ? tracker.status()
        : !image ? 'Waiting for phone camera frames' : age >= 750 ? 'Phone camera feed paused' : 'Live body camera · MediaPipe Pose';
      if (status.current && nextStatus !== displayedStatus) { status.current.textContent = nextStatus; displayedStatus = nextStatus; }
      frame = requestAnimationFrame(draw);
    }
    draw();
    return () => { cancelAnimationFrame(frame); tracker.dispose(); stream.reset(); };
  }, [controller]);
  return <figure className="reach-camera-feed"><canvas ref={canvas} width={640} height={360} aria-label="Live full-body camera feed" />
    <figcaption><span ref={status} role="status">Loading body tracking…</span></figcaption></figure>;
}

export default function BodyCaptureControls({ controller, phone }: { controller: PhoneCameraController; phone: PhoneCameraState }) {
  const editor = useStudioFields('project', 'objectId', 'exporting', 'preview', 'phoneControl');
  const capture = useBodyCapture(), active = capture.active && capture.phoneId === controller.id;
  const characters = editor.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const [targetId, setTargetId] = useState(''), [error, setError] = useState('');
  const selected = characters.find(object => object.id === targetId) ?? characters.find(object => object.id === editor.objectId) ?? characters[0];
  useEffect(() => () => { if (bodyCapture.get().phoneId === controller.id) bodyCapture.stop(); }, [controller]);
  function action(operation: () => void) { setError(''); try { operation(); } catch (reason) { setError((reason as Error).message); } }
  return <section className="phone-recording-settings body-capture-controls" aria-label="Full-body posing">
    <h3>Full-body posing</h3>
    <p className="small-copy">Place the phone on a stand facing you, with your head and feet in frame. Your pose maps onto the character in place.</p>
    <label className="field-label"><span>Character</span><select aria-label="Body capture character" value={selected?.id ?? ''} disabled={active} onChange={event => setTargetId(event.target.value)}>
      {!characters.length && <option value="">Add a humanoid first</option>}{characters.map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
    </select></label>
    <div className="panel-actions">
      <button className={`button ${active ? 'secondary' : 'primary'}`} disabled={!active && (!phone.connected || !selected || editor.exporting || !!editor.preview || editor.phoneControl || capture.active)}
        onClick={() => action(() => active ? bodyCapture.stop() : bodyCapture.start(controller, selected!.id))}>{active ? 'Stop body capture' : 'Start body capture'}</button>
      {active && <><button className="button secondary" disabled={!capture.tracking || capture.recording} onClick={() => action(bodyCapture.savePose)}>Save body pose</button>
        <button className="button secondary" disabled={!capture.tracking && !capture.recording} onClick={() => action(capture.recording ? bodyCapture.finishRecording : bodyCapture.record)}>{capture.recording ? 'Save body take' : 'Record body take'}</button></>}
    </div>
    {active && <BodyCameraFeed controller={controller} />}
    <p role="status" aria-label="Body capture status">{capture.phoneId === controller.id || !capture.active ? capture.message : 'Another phone is capturing the body.'}{active && capture.recording ? ` · ${capture.elapsed.toFixed(1)} s` : ''}</p>
    {!phone.connected && <p className="small-copy">Pair your iPhone to start full-body posing.</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </section>;
}
