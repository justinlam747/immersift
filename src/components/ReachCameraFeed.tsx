import { useEffect, useRef, useState } from 'react';
import { createHandImageStream } from '../scene/handImageStream';
import { drawHandLandmarks, selectHandLandmarks } from '../scene/handLandmarks';
import { createForearmTracker } from '../scene/forearmTracker';
import { drawForearms, selectForearmOverlay } from '../scene/forearmOverlay';
import type { PhoneCameraController } from '../scene/phoneCamera';
import './reach-capture.css';

export default function ReachCameraFeed({ controller }: { controller: PhoneCameraController }) {
  const canvas = useRef<HTMLCanvasElement>(null), status = useRef<HTMLSpanElement>(null);
  const overlayStatus = useRef<HTMLSpanElement>(null), [landmarks, setLandmarks] = useState(true);
  const forearmStatus = useRef<HTMLSpanElement>(null), [forearms, setForearms] = useState(true);
  const tracker = useRef<ReturnType<typeof createForearmTracker> | undefined>(undefined);
  const landmarksRef = useRef(landmarks); landmarksRef.current = landmarks;
  useEffect(() => {
    if (!forearms) return;
    const active = createForearmTracker(); tracker.current = active;
    return () => { tracker.current?.dispose(); tracker.current = undefined; };
  }, [controller, forearms]);
  useEffect(() => {
    const stream = createHandImageStream(); let frame = 0, epoch = -1, renderedKey = '', displayedStatus = '', displayedOverlayStatus = '', displayedForearmStatus = '';
    const draw = () => {
      const debug = controller.handDebug(), sensor = debug.sensors.video ?? debug.sensors.frame;
      if (epoch !== debug.sensorEpoch) {
        if (epoch !== -1 && tracker.current) { tracker.current.dispose(); tracker.current = createForearmTracker(); }
        epoch = debug.sensorEpoch; stream.reset(); renderedKey = ''; canvas.current?.getContext('2d')?.clearRect(0, 0, canvas.current.width, canvas.current.height);
      }
      if (sensor) stream.request({ key: `${epoch}:${sensor.seq}:${sensor.time}`, seq: sensor.seq, time: sensor.time, rgb: sensor.rgb,
        ...('hands' in sensor ? { frame: sensor } : {}) });
      const image = stream.current(), context = canvas.current?.getContext('2d');
      if (image) tracker.current?.request(image.image, image.source);
      const overlay = image && landmarksRef.current ? selectHandLandmarks(image.source, debug.observation) : undefined;
      const pose = tracker.current?.current();
      const forearmOverlay = image ? selectForearmOverlay(image.source, debug.observation, pose) : [];
      const key = image ? `${image.source.key}:${overlay ? `${overlay.packet.seq}:${overlay.packet.time}` : 'no-landmarks'}:${forearmOverlay.length ? `${pose!.key}:${debug.observation!.seq}` : 'no-forearms'}` : '';
      if (image && key !== renderedKey && context && canvas.current) {
        const { width, height } = image.source.rgb;
        if (canvas.current.width !== width || canvas.current.height !== height) { canvas.current.width = width; canvas.current.height = height; }
        context.drawImage(image.image, 0, 0, width, height);
        if (overlay) drawHandLandmarks(context, overlay.packet, width, height);
        drawForearms(context, forearmOverlay, width, height);
        renderedKey = key;
      }
      const nextStatus = !image ? 'Waiting for live phone feed' : (debug.sensors.videoAgeMs ?? debug.sensors.frameAgeMs ?? Infinity) > 500 ? 'Phone feed paused' : 'Live phone feed';
      if (status.current && nextStatus !== displayedStatus) { status.current.textContent = nextStatus; displayedStatus = nextStatus; }
      const nextOverlayStatus = !landmarksRef.current ? 'Hand landmarks off' : !overlay ? 'Waiting for matching hand landmarks'
        : overlay.approximateAgeMs === undefined ? 'MediaPipe landmarks · matching frame' : `MediaPipe landmarks · approximate ${overlay.approximateAgeMs} ms offset`;
      if (overlayStatus.current && nextOverlayStatus !== displayedOverlayStatus) { overlayStatus.current.textContent = nextOverlayStatus; displayedOverlayStatus = nextOverlayStatus; }
      const engineStatus = tracker.current?.status();
      const nextForearmStatus = !tracker.current ? 'Forearm tracking off' : forearmOverlay.length
        ? `${forearmOverlay.map(arm => arm.side).join(' + ')} forearm detected · MediaPipe Pose`
        : pose ? 'No confident visible elbow / wrist match' : engineStatus ?? 'Loading forearm tracking';
      if (forearmStatus.current && nextForearmStatus !== displayedForearmStatus) { forearmStatus.current.textContent = nextForearmStatus; displayedForearmStatus = nextForearmStatus; }
      frame = requestAnimationFrame(draw);
    };
    draw(); return () => { cancelAnimationFrame(frame); stream.reset(); tracker.current?.dispose(); tracker.current = undefined; };
  }, [controller]);
  return <figure className="reach-camera-feed"><canvas ref={canvas} width={640} height={360} aria-label="Live hand camera feed" /><figcaption>
    <span ref={status}>Waiting for live phone feed</span><br /><span ref={overlayStatus}>Waiting for matching hand landmarks</span>
    <button type="button" className="button secondary" aria-pressed={landmarks} onClick={() => setLandmarks(value => !value)}>Hand landmarks</button>
    <button type="button" className="button secondary" aria-pressed={forearms} onClick={() => setForearms(value => !value)}>Forearm tracking</button>
    <br /><span ref={forearmStatus} aria-label="Forearm tracking status">Loading forearm tracking</span>
  </figcaption></figure>;
}
