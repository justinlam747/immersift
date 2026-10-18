import type { BodyPoseObservation } from '../core/bodyPose';
import type { PhoneCameraController } from './phoneCamera';
import { acquireHandImageStream } from './sharedHandImageStream';
import { acquireForearmTracker } from './sharedForearmTracker';

export interface BodyCaptureStreamCallbacks {
  tick(): void;
  resetSource(): void;
  observe(observation: BodyPoseObservation): void;
}

/** The capture session owns inference, independently of any visible camera feed. */
export function startBodyCaptureStream(controller: PhoneCameraController, capture: BodyCaptureStreamCallbacks) {
  const images = acquireHandImageStream(controller), shared = acquireForearmTracker(controller);
  let frame = 0, closed = false, epoch = -1, observedKey = '';
  function advance() {
    if (closed) return;
    // Check interruption first so a disconnect retains its usable take before an epoch reset.
    capture.tick();
    if (closed) return;
    const debug = controller.handDebug(), sensor = debug.sensors.video ?? debug.sensors.frame;
    if (epoch !== debug.sensorEpoch) {
      if (epoch !== -1) capture.resetSource();
      if (closed) return;
      epoch = debug.sensorEpoch; observedKey = '';
    }
    const stream = images.forEpoch(epoch);
    if (sensor) stream.request({ key: `${epoch}:${sensor.seq}:${sensor.time}`, seq: sensor.seq, time: sensor.time, rgb: sensor.rgb });
    const image = stream.current(), tracker = shared.forEpoch(epoch);
    const age = debug.sensors.videoAgeMs ?? debug.sensors.frameAgeMs ?? Infinity;
    if (image && age < 750) tracker.request(image.image, image.source);
    const observation = tracker.current()?.body;
    if (observation && observation.key !== observedKey) {
      observedKey = observation.key;
      if (age < 750 && sensor && sensor.time - observation.time <= .5 && sensor.time >= observation.time) capture.observe(observation);
    }
    if (!closed) frame = requestAnimationFrame(advance);
  }
  frame = requestAnimationFrame(advance);
  return () => {
    if (closed) return;
    closed = true; cancelAnimationFrame(frame); shared.dispose(); images.dispose();
  };
}
