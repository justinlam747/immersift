import { describe, expect, it, vi } from 'vitest';
import { createFrameScheduler } from '../src/scene/frameScheduler';

function fixture(render: (delta: number) => boolean) {
  const callbacks = new Map<number, FrameRequestCallback>(); let id = 0;
  const scheduler = createFrameScheduler(render, {
    request(callback) { callbacks.set(++id, callback); return id; },
    cancel(id) { callbacks.delete(id); },
  });
  function frame(now: number) {
    const [id, callback] = callbacks.entries().next().value!;
    callbacks.delete(id); callback(now);
  }
  return { scheduler, callbacks, frame };
}

describe('on-demand viewport scheduling', () => {
  it.each([60, 75, 90, 120, 144, 240])('preserves a 60 Hz average on a %i Hz display', hz => {
    const render = vi.fn((_delta: number) => true), { scheduler, frame } = fixture(render);
    scheduler.invalidate();
    for (let tick = 0; tick <= hz; tick++) frame(tick * 1000 / hz);
    expect(render.mock.calls.length).toBeGreaterThanOrEqual(60);
    expect(render.mock.calls.length).toBeLessThanOrEqual(62);
    expect(render.mock.calls.reduce((sum, [delta]) => sum + delta, 0)).toBeCloseTo(1, 2);
  });
  it('coalesces edits and performs no further work once the scene settles', () => {
    const render = vi.fn(() => false), { scheduler, callbacks, frame } = fixture(render);
    scheduler.invalidate(); scheduler.invalidate(); scheduler.invalidate();
    expect(callbacks.size).toBe(1); frame(100);
    expect(render).toHaveBeenCalledExactlyOnceWith(0); expect(callbacks.size).toBe(0);
    scheduler.invalidate(); frame(120000);
    expect(render).toHaveBeenLastCalledWith(0); expect(callbacks.size).toBe(0);
  });
  it('keeps playback and damping moving, caps stalled frames, and resets time on restart', () => {
    let continuous = true;
    const render = vi.fn((_delta: number) => continuous), { scheduler, callbacks, frame } = fixture(render);
    scheduler.invalidate(); frame(1000); frame(1017); frame(2017);
    expect(render.mock.calls.map(call => call[0])).toEqual([0, .017, .1]);
    continuous = false; frame(2034); expect(callbacks.size).toBe(0);
    scheduler.invalidate(); frame(120000); expect(render).toHaveBeenLastCalledWith(0);
  });
  it('retains invalidations during a frame, including asynchronous-load completion work', () => {
    const render = vi.fn(() => { if (render.mock.calls.length === 1) scheduler.invalidate(); return false; });
    const { scheduler, callbacks, frame } = fixture(render);
    scheduler.invalidate(); frame(100); expect(callbacks.size).toBe(1);
    frame(117); expect(render).toHaveBeenCalledTimes(2); expect(callbacks.size).toBe(0);
  });
  it('cancels hidden or exporting viewports and resumes without advancing through hidden time', () => {
    const render = vi.fn(() => true), { scheduler, callbacks, frame } = fixture(render);
    scheduler.invalidate(); frame(100); scheduler.setEnabled(false);
    expect(callbacks.size).toBe(0); scheduler.invalidate(); expect(callbacks.size).toBe(0);
    scheduler.setEnabled(true); frame(120000); expect(render).toHaveBeenLastCalledWith(0);
    scheduler.dispose(); expect(callbacks.size).toBe(0); scheduler.invalidate(); scheduler.setEnabled(true);
    expect(callbacks.size).toBe(0);
  });
  it('caps high-refresh playback work without losing elapsed animation time or pending edits', () => {
    const render = vi.fn((_delta: number) => true), { scheduler, callbacks, frame } = fixture(render);
    scheduler.invalidate(); frame(1000);
    for (const now of [1004, 1008, 1012]) { scheduler.invalidate(); frame(now); }
    expect(render).toHaveBeenCalledExactlyOnceWith(0); expect(callbacks.size).toBe(1);
    frame(1017); frame(1021); frame(1025); frame(1034);
    expect(render.mock.calls.map(call => call[0])).toEqual([0, .017, .017]);
  });
});
