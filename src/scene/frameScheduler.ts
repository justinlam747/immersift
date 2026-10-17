type FrameDriver = {
  request: (callback: FrameRequestCallback) => number;
  cancel: (id: number) => void;
};

// A dormant viewport does no work. Invalidations coalesce into a frame; its
// callback requests another frame only while animation or controls need one.
export function createFrameScheduler(render: (deltaSeconds: number) => boolean, driver: FrameDriver = {
  request: callback => requestAnimationFrame(callback), cancel: id => cancelAnimationFrame(id),
}) {
  let pending: number | undefined, previous: number | undefined, nextFrameAt: number | undefined;
  const interval = 1000 / 60;
  let enabled = true, disposed = false, invalidated = false;
  function schedule() {
    if (enabled && !disposed && pending === undefined) pending = driver.request(frame);
  }
  function frame(now: number) {
    pending = undefined;
    if (!enabled || disposed) return;
    // High-refresh desktop displays otherwise drive animation and skeleton work
    // at 120–240 Hz. Keep elapsed time accurate while rendering at most ~60 Hz;
    // the first frame after dormancy still responds immediately to an edit.
    if (nextFrameAt !== undefined && now < nextFrameAt - .5) { schedule(); return; }
    invalidated = false;
    const delta = previous === undefined ? 0 : Math.max(0, Math.min((now - previous) / 1000, .1));
    previous = now;
    // Carry the cadence remainder across RAF callbacks, so 75/144 Hz displays
    // still average 60 frames instead of repeatedly rounding to 38/48 frames.
    nextFrameAt = nextFrameAt === undefined ? now + interval
      : nextFrameAt + interval * Math.max(1, Math.floor((now - nextFrameAt) / interval) + 1);
    const continuous = render(delta);
    if (continuous || invalidated) schedule();
    else { previous = undefined; nextFrameAt = undefined; }
  }
  return {
    invalidate() { invalidated = true; schedule(); },
    setEnabled(next: boolean) {
      if (enabled === next || disposed) return;
      enabled = next; previous = undefined; nextFrameAt = undefined;
      if (!enabled && pending !== undefined) { driver.cancel(pending); pending = undefined; }
      if (enabled) { invalidated = true; schedule(); }
    },
    dispose() { disposed = true; if (pending !== undefined) driver.cancel(pending); pending = undefined; previous = undefined; nextFrameAt = undefined; },
  };
}
