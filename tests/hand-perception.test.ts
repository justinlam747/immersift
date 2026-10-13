import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandPerception } from '../server/handPerception';
import type { PhoneSensorFrame, SensorAnalysis } from '../src/core/phoneSensors';

const adapters: HandPerception[] = [];
afterEach(() => { adapters.splice(0).forEach(adapter => adapter.close()); vi.unstubAllEnvs(); });
const health = () => Response.json({ state: 'ready', model: 'sam2.1-tiny', device: 'test CUDA' });
const frame = (seq = 1): PhoneSensorFrame => ({
  type: 'sensor-frame', version: 1, seq, time: seq / 30,
  rgb: { width: 2, height: 2, jpeg: '/9j/2Q==' },
  hands: { type: 'hands', version: 1, seq, time: seq / 30, status: 'tracking',
    intrinsics: [1, 1, .5, .5], cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1],
    hands: [{ side: 'Left', confidence: .9, landmarks: Array.from({ length: 21 }, () => [.5, .5, 0]) }] },
});
const analysis = (seq = 1): SensorAnalysis => ({ seq, time: seq / 30, inferenceMs: 20, model: 'sam2.1-tiny',
  masks: [{ side: 'Left', width: 2, height: 2, runs: [1, 2, 1], score: .9 }] });
function adapter(fetch: typeof globalThis.fetch, extra: ConstructorParameters<typeof HandPerception>[0] = {}) {
  const result = new HandPerception({ fetch, ...extra }); adapters.push(result); return result;
}

describe('desktop SAM hand perception', () => {
  it('sends RGB and landmarks from one capture and validates the returned mask', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(health()).mockResolvedValueOnce(Response.json(analysis()));
    const worker = adapter(request); worker.submit(frame());
    await vi.waitFor(() => expect(worker.snapshot().analysis).toEqual(analysis()));
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      seq: 1, time: 1 / 30, rgb: frame().rgb, hands: frame().hands.hands,
    });
    expect(worker.snapshot().segmentation).toMatchObject({ state: 'ready', device: 'test CUDA' });
  });

  it('keeps one in flight and replaces queued captures with the newest', async () => {
    let complete!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(health())
      .mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
      .mockResolvedValueOnce(Response.json(analysis(3)));
    const worker = adapter(request); worker.submit(frame());
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    worker.submit(frame(2)); worker.submit(frame(3)); worker.submit(frame(2));
    expect(request).toHaveBeenCalledTimes(2); complete(Response.json(analysis()));
    await vi.waitFor(() => expect(worker.snapshot().analysis?.seq).toBe(3));
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(request.mock.calls[2][1]?.body)).seq).toBe(3);
  });

  it('rejects masks with a mismatched capture or unexpected hand', async () => {
    for (const bad of [analysis(2), { ...analysis(), masks: [{ ...analysis().masks[0], side: 'Right' }] }]) {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(health()).mockResolvedValueOnce(Response.json(bad));
      const worker = adapter(request); worker.submit(frame());
      await vi.waitFor(() => expect(worker.snapshot().segmentation.state).toBe('unavailable'));
      expect(worker.snapshot().analysis).toBeUndefined();
    }
  });

  it('rejects malformed masks instead of manufacturing a silhouette', async () => {
    const bad = { ...analysis(), masks: [{ ...analysis().masks[0], runs: [0, 5] }] };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(health()).mockResolvedValueOnce(Response.json(bad));
    const worker = adapter(request); worker.submit(frame());
    await vi.waitFor(() => expect(worker.snapshot().segmentation.state).toBe('unavailable'));
    expect(worker.snapshot().analysis).toBeUndefined();
  });

  it('bounds streamed worker response size before parsing masks', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(health())
      .mockResolvedValueOnce(new Response('x'.repeat(800_001)));
    const worker = adapter(request); worker.submit(frame());
    await vi.waitFor(() => expect(worker.snapshot().segmentation.state).toBe('unavailable'));
    expect(worker.snapshot().analysis).toBeUndefined();
    expect(worker.snapshot().segmentation.message).toContain('mask budget');
  });

  it('expires output from capture receipt, including masks that arrive too late', async () => {
    let now = 0, complete!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(health())
      .mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const worker = adapter(request, { now: () => now }); worker.submit(frame());
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    now = 300; complete(Response.json(analysis()));
    await vi.waitFor(() => expect(worker.snapshot().segmentation.state).toBe('ready'));
    expect(worker.snapshot().analysis).toBeUndefined();
  });

  it('times out a stalled worker and backs off before retrying', async () => {
    let now = 0;
    const request = vi.fn<typeof fetch>().mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const worker = adapter(request, { timeoutMs: 15, retryMs: 1000, now: () => now }); worker.submit(frame());
    await vi.waitFor(() => expect(worker.snapshot().segmentation.state).toBe('unavailable'));
    expect(worker.snapshot().segmentation.message).toContain('timed out');
    worker.submit(frame(2)); expect(request).toHaveBeenCalledTimes(1);
    now = 1001; worker.submit(frame(3)); expect(request).toHaveBeenCalledTimes(2);
  });

  it('stops outstanding work when a pairing is closed', async () => {
    let signal: AbortSignal | null | undefined;
    const request = vi.fn<typeof fetch>().mockImplementation((_url, options) => {
      signal = options?.signal;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    });
    const worker = adapter(request); worker.submit(frame()); worker.close();
    expect(signal?.aborted).toBe(true); worker.submit(frame(2));
    expect(request).toHaveBeenCalledTimes(1); expect(worker.snapshot().analysis).toBeUndefined();
  });

  it('reports explicitly disabled mode without calling the worker', () => {
    vi.stubEnv('SAM2_DISABLED', '1'); const request = vi.fn<typeof fetch>();
    const worker = adapter(request); worker.submit(frame());
    expect(worker.snapshot().segmentation.state).toBe('disabled'); expect(request).not.toHaveBeenCalled();
  });

  it('surfaces worker GPU/model readiness diagnostics without fabricating masks', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      state: 'unavailable', model: 'sam2.1-tiny', message: 'CUDA checkpoint missing',
    }, { status: 503 }));
    const worker = adapter(request); worker.submit(frame());
    await vi.waitFor(() => expect(worker.snapshot().segmentation.state).toBe('unavailable'));
    expect(worker.snapshot().segmentation.message).toContain('CUDA checkpoint missing');
    expect(worker.snapshot().analysis).toBeUndefined(); expect(request).toHaveBeenCalledTimes(1);
  });
});
