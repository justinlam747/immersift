import { useEffect, useRef } from 'react';
import { createHandImageStream } from '../scene/handImageStream';
import type { PhoneCameraController } from '../scene/phoneCamera';
import './reach-capture.css';

export default function ReachCameraFeed({ controller }: { controller: PhoneCameraController }) {
  const canvas = useRef<HTMLCanvasElement>(null), status = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const stream = createHandImageStream(); let frame = 0, epoch = -1, renderedKey = '', displayedStatus = '';
    const draw = () => {
      const debug = controller.handDebug(), sensor = debug.sensors.video ?? debug.sensors.frame;
      if (epoch !== debug.sensorEpoch) { epoch = debug.sensorEpoch; stream.reset(); renderedKey = ''; canvas.current?.getContext('2d')?.clearRect(0, 0, canvas.current.width, canvas.current.height); }
      if (sensor) stream.request({ key: `${epoch}:${sensor.seq}:${sensor.time}`, seq: sensor.seq, time: sensor.time, rgb: sensor.rgb });
      const image = stream.current(), context = canvas.current?.getContext('2d');
      if (image && image.source.key !== renderedKey && context && canvas.current) {
        const { width, height } = image.source.rgb;
        if (canvas.current.width !== width || canvas.current.height !== height) { canvas.current.width = width; canvas.current.height = height; }
        context.drawImage(image.image, 0, 0, width, height);
        renderedKey = image.source.key;
      }
      const nextStatus = !image ? 'Waiting for live phone feed' : (debug.sensors.videoAgeMs ?? debug.sensors.frameAgeMs ?? Infinity) > 500 ? 'Phone feed paused' : 'Live phone feed';
      if (status.current && nextStatus !== displayedStatus) { status.current.textContent = nextStatus; displayedStatus = nextStatus; }
      frame = requestAnimationFrame(draw);
    };
    draw(); return () => { cancelAnimationFrame(frame); stream.reset(); };
  }, [controller]);
  return <figure className="reach-camera-feed"><canvas ref={canvas} width={640} height={360} aria-label="Live hand camera feed" /><figcaption><span ref={status}>Waiting for live phone feed</span></figcaption></figure>;
}
