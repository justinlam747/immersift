import { afterEach, describe, expect, it, vi } from 'vitest';
import { guideFrameTiming, renderGuideFrames, type GuideFrameEncoder } from '../src/scene/guideFrames';

afterEach(() => vi.unstubAllGlobals());

describe('deterministic guide frame rendering', () => {
  it('renders 300 frames for ten seconds with exact timestamps and no realtime playback', async () => {
    const samples: { timestamp: number; duration: number }[] = [], closed: number[] = [], draws: number[] = [];
    vi.stubGlobal('VideoFrame', class {
      constructor(_: HTMLCanvasElement, public timing: { timestamp: number; duration: number }) { samples.push(timing); }
      close() { closed.push(this.timing.timestamp); }
    });
    const add = vi.fn(async () => {}), finish = vi.fn(async () => new Blob(['valid guide'])), dispose = vi.fn(), progress = vi.fn();
    const blob = await renderGuideFrames({} as HTMLCanvasElement, 10, time => { draws.push(time); }, { add, finish, dispose }, { onProgress: progress });
    expect(blob.size).toBeGreaterThan(0); expect(draws).toHaveLength(300); expect(draws[0]).toBe(0); expect(draws.at(-1)).toBe(299 / 30);
    expect(samples[0]).toEqual({ timestamp: 0, duration: 33333 });
    expect(samples.at(-1)).toEqual({ timestamp: 9966667, duration: 33333 });
    expect(samples.reduce((total, frame) => total + frame.duration, 0)).toBe(10_000_000);
    expect(closed).toHaveLength(300); expect(add).toHaveBeenCalledTimes(300); expect(finish).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenCalledWith({ stage: 'rendering', completed: 300, total: 300 });
    expect(progress).toHaveBeenLastCalledWith({ stage: 'encoding', completed: 1, total: 1 });
  });

  it('respects encoder backpressure and releases a frame and encoder when encoding fails', async () => {
    const close = vi.fn(), dispose = vi.fn(), draw = vi.fn();
    vi.stubGlobal('VideoFrame', class { close = close; });
    let release!: () => void;
    const add = vi.fn(() => new Promise<void>(resolve => { release = resolve; })).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; })).mockRejectedValueOnce(new Error('codec failed'));
    const encoder: GuideFrameEncoder = { add, finish: vi.fn(), dispose };
    const work = renderGuideFrames({} as HTMLCanvasElement, 1, draw, encoder);
    const rejected = expect(work).rejects.toThrow('codec failed');
    await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
    expect(draw).toHaveBeenCalledOnce(); release(); await rejected;
    expect(draw).toHaveBeenCalledTimes(2); expect(close).toHaveBeenCalledTimes(2); expect(dispose).toHaveBeenCalledOnce(); expect(encoder.finish).not.toHaveBeenCalled();
  });

  it('stops rendering after cancellation and truncates a partial final frame to the exact duration', async () => {
    expect(guideFrameTiming(1, .05)).toEqual({ time: 1 / 30, timestamp: 33333, duration: 16667 });
    const controller = new AbortController(), close = vi.fn(), dispose = vi.fn(), draw = vi.fn();
    vi.stubGlobal('VideoFrame', class { close = close; });
    const encoder: GuideFrameEncoder = { add: vi.fn(async () => { controller.abort(); }), finish: vi.fn(), dispose };
    await expect(renderGuideFrames({} as HTMLCanvasElement, 1, draw, encoder, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(draw).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce(); expect(encoder.finish).not.toHaveBeenCalled();
  });
});
