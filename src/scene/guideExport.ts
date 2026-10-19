import type { Project } from '../core/project';
import { guideBitrate, type GuideResolution } from '../core/guideQuality';
export type GuideExportProgress = { stage: 'loading' | 'rendering' | 'encoding'; completed: number; total: number };
export type GuideExportOptions = { project?: Project; duration?: number; startTime?: number; endTime?: number; fps?: 24 | 30; resolution?: GuideResolution; aspectRatio?: '16:9' | '9:16'; onProgress?: (progress: GuideExportProgress) => void; signal?: AbortSignal };
type Exporter = (options?: GuideExportOptions) => Promise<{ blob: Blob; project: Project; viewSignature?: string }>;
let exporter: Exporter | undefined;
let exportView: (() => string | undefined) | undefined;
export function registerGuideExporter(fn: Exporter, view?: () => string | undefined) { exporter = fn; exportView = view; return () => { if (exporter === fn) { exporter = undefined; exportView = undefined; } }; }
export function guideViewSignature() { return exportView?.(); }
export function exportGuide(options?: GuideExportOptions) { if (!exporter) return Promise.reject(new Error('The scene is not ready.')); return exporter(options); }

// Real-time browser capture. The renderer supplies a clean view at each timeline time.
export function recordCanvas(canvas: HTMLCanvasElement, duration: number, draw: (time: number) => void,
  options: Pick<GuideExportOptions, 'onProgress' | 'signal' | 'fps'> = {}): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(new DOMException('Guide export was canceled.', 'AbortError')); return; }
    if (!globalThis.MediaRecorder || !canvas.captureStream) { reject(new Error('Guide export needs a browser with canvas recording, such as Chrome or Edge.')); return; }
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) { reject(new Error('This browser has no supported video recorder.')); return; }
    const stream = canvas.captureStream(options.fps ?? 30), chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: guideBitrate(canvas.width, canvas.height) }); }
    catch (error) { stream.getTracks().forEach(t => t.stop()); reject(error); return; }
    let frame = 0, failed: Error | undefined, timer: ReturnType<typeof setTimeout>, startedAt = 0, hiddenAt = 0, hiddenMs = 0;
    function cleanup() { cancelAnimationFrame(frame); clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); options.signal?.removeEventListener('abort', abort); stream.getTracks().forEach(t => t.stop()); }
    function fail(message: string) { failed = new Error(message); if (recorder.state !== 'inactive') recorder.stop(); else { cleanup(); reject(failed); } }
    function abort() { failed = new DOMException('Guide export was canceled.', 'AbortError'); if (recorder.state !== 'inactive') recorder.stop(); else { cleanup(); reject(failed); } }
    function activeSeconds() { return (performance.now() - startedAt - hiddenMs) / 1000; }
    function scheduleTimeout() {
      timer = setTimeout(() => {
        if (failed) return;
        if (document.hidden) { scheduleTimeout(); return; }
        if (activeSeconds() >= duration + 15) fail('Guide export timed out. Please try again.'); else scheduleTimeout();
      }, 1000);
    }
    function visibility() {
      if (document.hidden) {
        hiddenAt = performance.now(); cancelAnimationFrame(frame);
        if (recorder.state === 'recording') recorder.pause();
      } else if (hiddenAt) {
        hiddenMs += performance.now() - hiddenAt; hiddenAt = 0;
        if (recorder.state === 'paused') recorder.resume();
        if (!failed) frame = requestAnimationFrame(tick);
      }
    }
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => fail('The browser could not record this guide. Please try again.');
    recorder.onstop = () => {
      cleanup(); const blob = new Blob(chunks, { type: mimeType });
      if (failed) reject(failed);
      else if (blob.size) { options.onProgress?.({ stage: 'encoding', completed: 1, total: 1 }); resolve(blob); }
      else reject(new Error('The guide recording was empty.'));
    };
    document.addEventListener('visibilitychange', visibility);
    options.signal?.addEventListener('abort', abort, { once: true });
    function tick() {
      if (failed || document.hidden) return;
      try {
        const time = Math.min(duration, activeSeconds()); draw(time);
        options.onProgress?.({ stage: 'rendering', completed: Math.min(Math.ceil(duration * 30), Math.floor(time * 30)), total: Math.ceil(duration * 30) });
        if (time >= duration) { options.onProgress?.({ stage: 'encoding', completed: 0, total: 1 }); recorder.stop(); } else frame = requestAnimationFrame(tick);
      }
      catch { fail('The scene could not be rendered during export.'); }
    }
    try {
      draw(0); recorder.start(250); startedAt = performance.now(); scheduleTimeout();
      if (document.hidden) { hiddenAt = startedAt; recorder.pause(); }
      else frame = requestAnimationFrame(tick);
    } catch { fail('The browser could not start guide recording.'); }
  });
}
