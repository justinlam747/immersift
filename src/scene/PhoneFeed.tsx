import { useEffect, useRef, useState } from 'react';
import { acquireHandImageStream } from './sharedHandImageStream';
import { drawHandLandmarks, selectHandLandmarks } from './handLandmarks';
import { drawForearms, selectForearmOverlay } from './forearmOverlay';
import { drawBodyLandmarks } from './bodyLandmarks';
import { acquireForearmTracker } from './sharedForearmTracker';
import type { PhoneCameraController } from './phoneCamera';

/** Display live RGB with observed tracking bones; viewing never changes capture or mapping. */
export default function PhoneFeed({ controller }: { controller?: PhoneCameraController }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState('Connect your iPhone from Phone mapping');
  useEffect(() => {
    let images: ReturnType<typeof acquireHandImageStream> | undefined;
    let tracking: ReturnType<typeof acquireForearmTracker> | undefined;
    let firstSourceTime: number | undefined;
    let frame = 0, epoch = -1, renderedKey = '', displayedStatus = '', wasConnected = false;
    const clear = () => {
      images?.dispose(); images = undefined; firstSourceTime = undefined; renderedKey = ''; tracking?.dispose(); tracking = undefined;
      const surface = canvas.current;
      surface?.getContext('2d')?.clearRect(0, 0, surface.width, surface.height);
    };
    const draw = () => {
      const phone = controller?.get(), connected = !!phone?.connected, debug = controller?.handDebug();
      const nextEpoch = debug?.sensorEpoch ?? -1;
      if (epoch !== nextEpoch || wasConnected && !connected) { clear(); epoch = nextEpoch; }
      wasConnected = connected;
      const sensor = connected ? debug?.sensors.video ?? debug?.sensors.frame : undefined;
      // Embedded legacy hands retain native identities; overlay the controller's
      // resolved, selected detector packet instead, paired by capture timestamp.
      const stream = controller && connected ? (images ??= acquireHandImageStream(controller)).forEpoch(epoch) : undefined;
      if (sensor) {
        firstSourceTime ??= sensor.time;
        stream?.request({ key: `${epoch}:${sensor.seq}:${sensor.time}`, seq: sensor.seq, time: sensor.time, rgb: sensor.rgb });
      }
      const decoded = stream?.current();
      // A remounted view must see a published capture before adopting a shared image.
      // Existing views keep their last complete RGB when the source expires.
      const image = decoded && firstSourceTime !== undefined && decoded.source.time >= firstSourceTime ? decoded : undefined;
      const surface = canvas.current, context = surface?.getContext('2d');
      const age = debug?.sensors.video ? debug.sensors.videoAgeMs : debug?.sensors.frameAgeMs;
      const handsEnabled = connected && phone?.handTracking && !phone.paused;
      const bodyEnabled = connected && phone?.bodyTracking;
      if (!handsEnabled && !bodyEnabled) { tracking?.dispose(); tracking = undefined; }
      const tracker = controller && (handsEnabled || bodyEnabled) ? (tracking ??= acquireForearmTracker(controller)).forEpoch(epoch) : undefined;
      if (image && (age ?? Infinity) < 750) tracker?.request(image.image, image.source);
      const pose = tracker?.current();
      const hand = image && handsEnabled ? selectHandLandmarks(image.source, debug?.observation) : undefined;
      const arms = image && handsEnabled ? selectForearmOverlay(image.source, debug?.observation, pose) : [];
      const body = image && bodyEnabled && (age ?? Infinity) < 750 && pose?.body && Math.abs(image.source.time - pose.time) <= .15 ? pose.body : undefined;
      const key = image ? `${image.source.key}:${hand ? `${hand.packet.seq}:${hand.packet.time}` : ''}:${arms.length ? `${pose!.key}:${debug!.observation!.seq}` : ''}:${body?.key ?? ''}` : '';
      if (image && surface && context && renderedKey !== key) {
        const { width, height } = image.source.rgb;
        if (surface.width !== width || surface.height !== height) { surface.width = width; surface.height = height; }
        context.drawImage(image.image, 0, 0, width, height);
        if (body) drawBodyLandmarks(context, body, width, height);
        if (hand) drawHandLandmarks(context, hand.packet, width, height);
        drawForearms(context, arms, width, height);
        renderedKey = key;
      }
      const nextStatus = !connected ? 'Connect your iPhone from Phone mapping' : !image ? 'Waiting for live phone feed'
        : (age ?? Infinity) > 500 ? 'Phone feed paused' : 'Live phone feed';
      if (nextStatus !== displayedStatus) { setStatus(nextStatus); displayedStatus = nextStatus; }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => { cancelAnimationFrame(frame); clear(); };
  }, [controller]);
  return <div className="viewport-phone-feed" role="region" aria-label="Phone feed">
    <canvas ref={canvas} width={640} height={360} aria-label="Live phone camera feed" />
    {status !== 'Live phone feed' && <p role="status">{status}</p>}
  </div>;
}
