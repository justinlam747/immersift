import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createForearmTracker, type ForearmWorkerReply, type ForearmWorkerRequest } from '../src/scene/forearmTracker';

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: MessageEvent<ForearmWorkerReply>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn<(message: ForearmWorkerRequest, transfer: Transferable[]) => void>();
  terminate = vi.fn();
  constructor() { workers.push(this); }
  reply(data: ForearmWorkerReply) { this.onmessage?.({ data } as MessageEvent<ForearmWorkerReply>); }
}
const image = { complete: true, naturalWidth: 1920, naturalHeight: 1080 } as HTMLImageElement;
const source = (time: number) => ({ key: 'frame:' + time, time });
const result = (id: number, time: number): ForearmWorkerReply => ({ type: 'result', id,
  observation: { ...source(time), arms: [{ wrist: [0.5, 0.5], elbow: [0.4, 0.8], confidence: 0.9 }], inferenceMs: 12 } });
let now = 0;
beforeEach(() => { workers.length = 0; now = 0; vi.stubGlobal('Worker', FakeWorker); vi.spyOn(performance, 'now').mockImplementation(() => now); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('desktop forearm inference lifecycle', () => {
  it('processes only the newest requested RGB after each inference and caps sampling at 10 Hz', async () => {
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const capture = vi.fn().mockResolvedValue(bitmap); vi.stubGlobal('createImageBitmap', capture);
    const tracker = createForearmTracker(), worker = workers[0];
    tracker.request(image, source(1)); expect(capture).not.toHaveBeenCalled();
    worker.reply({ type: 'ready', delegate: 'GPU' });
    tracker.request(image, source(1)); tracker.request(image, source(2)); tracker.request(image, source(3));
    await Promise.resolve(); expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(image, { resizeWidth: 640, resizeHeight: 360, resizeQuality: 'low' });
    expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ id: 1, key: 'frame:1', time: 1 });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    worker.reply(result(999, 3)); expect(tracker.current()).toBeUndefined();
    worker.reply(result(1, 1)); expect(tracker.current()!.time).toBe(1);
    now = 50; tracker.request(image, source(4)); expect(capture).toHaveBeenCalledTimes(1);
    now = 110; tracker.request(image, source(5)); await Promise.resolve();
    expect(worker.postMessage.mock.calls[1][0]).toMatchObject({ id: 2, key: 'frame:5', time: 5 });
    worker.reply(result(2, 5)); now = 250; tracker.request(image, source(4)); expect(capture).toHaveBeenCalledTimes(2);
    expect(tracker.status()).toBe('MediaPipe Pose · GPU'); tracker.dispose();
  });

  it('closes late bitmaps and ignores results from a disposed connection', async () => {
    let finish!: (bitmap: ImageBitmap) => void;
    vi.stubGlobal('createImageBitmap', vi.fn(() => new Promise<ImageBitmap>(resolve => { finish = resolve; })));
    const tracker = createForearmTracker(), worker = workers[0]; worker.reply({ type: 'ready', delegate: 'CPU' });
    tracker.request(image, source(10)); const receiveLate = worker.onmessage!, errorLate = worker.onerror!;
    tracker.dispose(); const bitmap = { close: vi.fn() } as unknown as ImageBitmap; finish(bitmap); await Promise.resolve();
    receiveLate({ data: result(1, 10) } as MessageEvent<ForearmWorkerReply>); errorLate();
    expect(bitmap.close).toHaveBeenCalledOnce(); expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce(); expect(tracker.current()).toBeUndefined(); expect(tracker.status()).toBe('Forearm overlay off');
  });

  it('delivers timestamped full-body landmarks and clears them when the next frame has no body', async () => {
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const tracker = createForearmTracker(), worker = workers[0]; worker.reply({ type: 'ready', delegate: 'CPU' });
    tracker.request(image, source(1)); await Promise.resolve();
    const body = { ...source(1), inferenceMs: 12,
      landmarks: Array.from({ length: 33 }, (_, index) => ({ x: index / 33, y: .5, z: 0, visibility: .9 })),
      worldLandmarks: Array.from({ length: 33 }, (_, index) => ({ x: index / 33 - .5, y: 0, z: -.1, visibility: .9 })),
    };
    worker.reply({ type: 'result', id: 999, observation: { ...source(1), arms: [], body, inferenceMs: 12 } });
    expect(tracker.current()).toBeUndefined();
    worker.reply({ type: 'result', id: 1, observation: { ...source(1), arms: [], body, inferenceMs: 12 } });
    expect(tracker.current()!.body).toEqual(body);
    now = 110; tracker.request(image, source(2)); await Promise.resolve();
    worker.reply({ type: 'result', id: 2, observation: { ...source(2), arms: [], inferenceMs: 10 } });
    expect(tracker.current()!.time).toBe(2); expect(tracker.current()!.body).toBeUndefined();
    tracker.dispose(); expect(tracker.current()).toBeUndefined();
  });

  it('accepts decoded video frames while retaining the same snapshot and inference bounds', async () => {
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const capture = vi.fn().mockResolvedValue(bitmap); vi.stubGlobal('createImageBitmap', capture);
    const tracker = createForearmTracker(), worker = workers[0]; worker.reply({ type: 'ready', delegate: 'GPU' });
    const video = { readyState: 1, videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;
    tracker.request(video, source(1)); expect(capture).not.toHaveBeenCalled();
    Object.assign(video, { readyState: 2 }); tracker.request(video, source(1)); await Promise.resolve();
    expect(capture).toHaveBeenCalledWith(video, { resizeWidth: 640, resizeHeight: 360, resizeQuality: 'low' });
    expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ key: 'frame:1', time: 1 });
    tracker.dispose();
  });

  it('clears stale output and terminates on a worker error or an inference timeout', async () => {
    vi.useFakeTimers(); const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const tracker = createForearmTracker(), worker = workers[0]; worker.reply({ type: 'ready', delegate: 'GPU' });
    tracker.request(image, source(1)); await Promise.resolve(); worker.reply(result(1, 1)); expect(tracker.current()).toBeDefined();
    worker.reply({ type: 'error', message: 'GPU context lost' });
    expect(tracker.current()).toBeUndefined(); expect(worker.terminate).toHaveBeenCalledOnce(); expect(tracker.status()).toContain('unavailable');
    const stalled = createForearmTracker(), stalledWorker = workers[1]; stalledWorker.reply({ type: 'ready', delegate: 'CPU' });
    stalled.request(image, source(1)); await Promise.resolve(); vi.advanceTimersByTime(15_000);
    expect(stalledWorker.terminate).toHaveBeenCalledOnce(); expect(stalled.status()).toContain('timed out');
  });
});
