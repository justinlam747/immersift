import type { GuideEncodingReply, GuideEncodingRequest } from './guideEncodingProtocol';
import { GUIDE_FPS, type GuideFrameEncoder } from './guideFrames';

export async function createGuideEncoder(canvas: HTMLCanvasElement, signal?: AbortSignal, fps: 24 | 30 = GUIDE_FPS): Promise<GuideFrameEncoder | undefined> {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined' || typeof VideoFrame === 'undefined') return;
  let worker: Worker;
  try { worker = new Worker(new URL('./guideEncoding.worker.ts', import.meta.url), { type: 'module' }); }
  catch { return; }
  let nextId = 0, closed = false;
  const pending = new Map<number, { resolve: (reply: GuideEncodingReply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  function stop(error = new Error('The guide encoder was closed.')) {
    if (closed) return;
    closed = true; signal?.removeEventListener('abort', abort); worker.terminate();
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  }
  function abort() { stop(new DOMException('Guide export was canceled.', 'AbortError')); }
  signal?.addEventListener('abort', abort, { once: true });
  worker.onmessage = (event: MessageEvent<GuideEncodingReply>) => {
    const reply = event.data, request = pending.get(reply.id);
    if (!request) return;
    pending.delete(reply.id); clearTimeout(request.timer);
    if (reply.error) request.reject(new Error(reply.error)); else request.resolve(reply);
  };
  worker.onerror = () => stop(new Error('The browser could not start the guide encoder.'));
  function send(message: GuideEncodingRequest, transfer: Transferable[] = []) {
    return new Promise<GuideEncodingReply>((resolve, reject) => {
      if (closed) { reject(new Error('The guide encoder was closed.')); return; }
      const timer = setTimeout(() => stop(new Error('Guide encoding timed out. Please try again.')), 60_000);
      pending.set(message.id, { resolve, reject, timer });
      try { worker.postMessage(message, transfer); }
      catch (error) { pending.delete(message.id); clearTimeout(timer); reject(error); }
    });
  }
  try {
    const reply = await send({ id: nextId++, command: 'start', width: canvas.width, height: canvas.height, fps });
    if (!reply.available) { stop(); return; }
  } catch (error) {
    stop(); signal?.throwIfAborted();
    if (error instanceof Error && error.message.includes('timed out')) throw error;
    return;
  }
  return {
    async add(frame) { await send({ id: nextId++, command: 'frame', frame }, [frame]); },
    async finish() {
      const reply = await send({ id: nextId++, command: 'finish' });
      if (!reply.buffer || !reply.mimeType) throw new Error('The guide encoding was empty.');
      return new Blob([reply.buffer], { type: reply.mimeType });
    },
    dispose: stop,
  };
}
