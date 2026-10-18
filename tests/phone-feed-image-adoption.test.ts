import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneCameraController } from '../src/scene/phoneCamera';

const hooks = vi.hoisted(() => ({
  effect: undefined as (() => void | (() => void)) | undefined,
  surface: undefined as HTMLCanvasElement | undefined,
}));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => void | (() => void)) => { hooks.effect = effect; },
  useRef: () => ({ current: hooks.surface }),
  useState: () => ['', vi.fn()],
}));
import PhoneFeed from '../src/scene/PhoneFeed';

const images: FakeImage[] = [];
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
  constructor() { images.push(this); }
}
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
const rgb = { width: 160, height: 90, jpeg: 'JPEG' };
const capture = (seq: number) => ({ type: 'sensor-video' as const, version: 1 as const, seq, time: seq / 30, rgb });
function advance() {
  const pending = [...frames.values()]; frames.clear();
  pending.forEach(callback => callback(0));
}
function mount(controller: PhoneCameraController) {
  const context = { drawImage: vi.fn(), clearRect: vi.fn() };
  hooks.surface = { width: 160, height: 90, getContext: () => context } as unknown as HTMLCanvasElement;
  PhoneFeed({ controller });
  const dispose = hooks.effect!();
  if (typeof dispose !== 'function') throw new Error('Phone feed must clean up its drawing loop.');
  return { context, dispose };
}
beforeEach(() => {
  images.length = 0; frames.clear(); nextFrame = 0;
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});
afterEach(() => { frames.clear(); vi.unstubAllGlobals(); });

describe('shared phone feed image adoption', () => {
  it('keeps paused RGB in existing feeds while a stale remount waits for a newly published decode', () => {
    let video: ReturnType<typeof capture> | undefined = capture(1);
    const controller = { get: () => ({ connected: true, handTracking: false, bodyTracking: false, paused: false }),
      handDebug: () => ({ sensorEpoch: 1, sensors: { video, videoAgeMs: video ? 0 : undefined } }) } as unknown as PhoneCameraController;
    const sidebar = mount(controller);
    expect(images).toHaveLength(1); images[0].onload!(); advance();
    expect(sidebar.context.drawImage).toHaveBeenCalledOnce();
    video = undefined; advance();
    // This mounted view intentionally keeps its last complete frame.
    expect(sidebar.context.clearRect).toHaveBeenCalledOnce();
    const remounted = mount(controller);
    try {
      expect(images).toHaveLength(1);
      expect(remounted.context.drawImage).not.toHaveBeenCalled();
      video = capture(2); advance();
      expect(images).toHaveLength(2);
      expect(remounted.context.drawImage).not.toHaveBeenCalled();
      images[1].onload!(); advance();
      expect(sidebar.context.drawImage).toHaveBeenCalledTimes(2);
      expect(remounted.context.drawImage).toHaveBeenCalledOnce();
      expect(remounted.context.drawImage.mock.calls[0][0]).toBe(images[1]);
    } finally { sidebar.dispose(); remounted.dispose(); }
  });
});
