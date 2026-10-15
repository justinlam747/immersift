import { useEffect, useRef, useState } from 'react';
import { createHandImageStream } from './handImageStream';
import type { PhoneCameraController } from './phoneCamera';

/** Display the phone's RGB camera independently of scene cameras and tracking. */
export default function PhoneFeed({ controller }: { controller?: PhoneCameraController }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState('Connect your iPhone from Phone mapping');
  useEffect(() => {
    const stream = createHandImageStream();
    let frame = 0, epoch = -1, renderedKey = '', displayedStatus = '', wasConnected = false;
    const clear = () => {
      stream.reset(); renderedKey = '';
      const surface = canvas.current;
      surface?.getContext('2d')?.clearRect(0, 0, surface.width, surface.height);
    };
    const draw = () => {
      const connected = !!controller?.get().connected, debug = controller?.handDebug();
      const nextEpoch = debug?.sensorEpoch ?? -1;
      if (epoch !== nextEpoch || wasConnected && !connected) { clear(); epoch = nextEpoch; }
      wasConnected = connected;
      const sensor = connected ? debug?.sensors.video ?? debug?.sensors.frame : undefined;
      if (sensor) stream.request({ key: `${epoch}:${sensor.seq}:${sensor.time}`, seq: sensor.seq, time: sensor.time, rgb: sensor.rgb });
      const image = stream.current(), surface = canvas.current, context = surface?.getContext('2d');
      if (image && surface && context && renderedKey !== image.source.key) {
        surface.width = image.source.rgb.width; surface.height = image.source.rgb.height;
        context.drawImage(image.image, 0, 0, surface.width, surface.height);
        renderedKey = image.source.key;
      }
      const age = debug?.sensors.video ? debug.sensors.videoAgeMs : debug?.sensors.frameAgeMs;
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
