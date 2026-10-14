import type { ForearmObservation } from './forearmOverlay';
export type { ForearmObservation } from './forearmOverlay';

export type ForearmWorkerRequest = { id: number; image: ImageBitmap; key: string; time: number; timestamp: number };
export type ForearmWorkerReply = { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'result'; id: number; observation: ForearmObservation }
  | { type: 'error'; message: string };

export interface ForearmTracker {
  request(image: HTMLImageElement | HTMLVideoElement, source: { key: string; time: number }): void;
  current(): ForearmObservation | undefined;
  status(): string;
  dispose(): void;
}

/** One inference at a time. The next request always samples the newest decoded RGB. */
export function createForearmTracker(): ForearmTracker {
  let worker: Worker | undefined, closed = false, ready = false, busy = false;
  let state = 'Loading MediaPipe forearm overlay', observation: ForearmObservation | undefined;
  let id = 0, activeId = 0, lastStarted = -Infinity, lastSourceTime = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clearTimer() { if (timer !== undefined) clearTimeout(timer); timer = undefined; }
  function stop(message: string) {
    closed = true; ready = false; busy = false; observation = undefined; state = message;
    clearTimer(); worker?.terminate();
  }
  try {
    if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') throw new Error('Unavailable browser APIs');
    worker = new Worker(new URL('./forearmTracking.worker.ts', import.meta.url), { type: 'module' });
    timer = setTimeout(() => stop('Forearm overlay unavailable · model loading timed out'), 30_000);
    worker.onmessage = (event: MessageEvent<ForearmWorkerReply>) => {
      if (closed) return;
      const reply = event.data;
      if (reply.type === 'ready') { clearTimer(); ready = true; state = `MediaPipe Pose · ${reply.delegate}`; }
      else if (reply.type === 'error') stop(`Forearm overlay unavailable · ${reply.message}`);
      else if (reply.id === activeId && busy) { clearTimer(); observation = reply.observation; busy = false; }
    };
    worker.onerror = () => { if (!closed) stop('Forearm overlay unavailable · worker error'); };
    worker.onmessageerror = () => { if (!closed) stop('Forearm overlay unavailable · invalid worker response'); };
  } catch { stop('Forearm overlay unavailable in this browser'); }
  return {
    request(image, source) {
      const now = performance.now();
      const video = 'videoWidth' in image;
      const width = video ? image.videoWidth : image.naturalWidth, height = video ? image.videoHeight : image.naturalHeight;
      const decoded = video ? image.readyState >= 2 : image.complete;
      if (closed || !ready || busy || now - lastStarted < 100 || !decoded || !width || !height
        || !source.key || !Number.isFinite(source.time) || source.time <= lastSourceTime) return;
      busy = true; activeId = ++id; lastStarted = now; lastSourceTime = source.time;
      const requestId = activeId, frameSource = { key: source.key, time: source.time };
      const scale = Math.min(1, 640 / Math.max(width, height));
      timer = setTimeout(() => stop('Forearm overlay unavailable · inference timed out'), 15_000);
      // Snapshot pixels now; retaining a mutable <img> for later could pair them with the wrong timestamp.
      let snapshot: Promise<ImageBitmap>;
      try { snapshot = createImageBitmap(image, { resizeWidth: Math.max(1, Math.round(width * scale)),
        resizeHeight: Math.max(1, Math.round(height * scale)), resizeQuality: 'low' }); }
      catch { stop('Forearm overlay unavailable · RGB frame could not be processed'); return; }
      void snapshot.then(bitmap => {
        try {
          if (!closed && requestId === activeId) {
            const message: ForearmWorkerRequest = { id: requestId, image: bitmap, ...frameSource, timestamp: now };
            worker!.postMessage(message, [bitmap]);
          }
        } finally { bitmap.close(); }
      }).catch(() => { if (!closed) stop('Forearm overlay unavailable · RGB frame could not be processed'); });
    },
    current: () => observation,
    status: () => state,
    dispose: () => stop('Forearm overlay off'),
  };
}
