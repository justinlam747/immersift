import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneCameraController } from '../src/scene/phoneCamera';
import { bodyPoseFixture } from './fixtures/bodyPose';

const mocks = vi.hoisted(() => ({
  stream: { request: vi.fn(), current: vi.fn() },
  images: { forEpoch: vi.fn(), dispose: vi.fn() },
  tracker: { request: vi.fn(), current: vi.fn() },
  shared: { forEpoch: vi.fn(), dispose: vi.fn() },
}));
vi.mock('../src/scene/sharedHandImageStream', () => ({ acquireHandImageStream: () => mocks.images }));
vi.mock('../src/scene/sharedForearmTracker', () => ({ acquireForearmTracker: () => mocks.shared }));
import { startBodyCaptureStream } from '../src/scene/bodyCaptureStream';

let pending: FrameRequestCallback | undefined, controller: PhoneCameraController;
let epoch: number, age: number, sourceTime: number;
beforeEach(() => {
  vi.clearAllMocks(); epoch = 1; age = 10; sourceTime = 1;
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { pending = callback; return 1; }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn(() => { pending = undefined; }));
  mocks.shared.forEpoch.mockReturnValue(mocks.tracker);
  mocks.images.forEpoch.mockReturnValue(mocks.stream);
  mocks.stream.current.mockImplementation(() => ({ image: {}, source: { key: `rgb-${sourceTime}`, time: sourceTime } }));
  mocks.tracker.current.mockImplementation(() => ({ body: { ...bodyPoseFixture(), key: `body-${sourceTime}`, time: sourceTime } }));
  controller = { handDebug: () => ({ sensorEpoch: epoch, sensors: { videoAgeMs: age,
    video: { seq: sourceTime, time: sourceTime, rgb: { width: 160, height: 90, jpeg: 'fixture' } } } }) } as unknown as PhoneCameraController;
});
afterEach(() => { pending = undefined; vi.unstubAllGlobals(); });
const advance = () => { const callback = pending; pending = undefined; callback?.(0); };

describe('session-owned body processing', () => {
  it('processes fresh captures once, resets source epochs and releases resources on stop', () => {
    const capture = { tick: vi.fn(), resetSource: vi.fn(), observe: vi.fn() };
    const stop = startBodyCaptureStream(controller, capture);
    expect(capture.tick).not.toHaveBeenCalled();
    advance(); expect(capture.observe).toHaveBeenCalledOnce();
    expect(mocks.shared.forEpoch).toHaveBeenCalledWith(1);
    advance(); expect(capture.observe).toHaveBeenCalledOnce();
    age = 800; sourceTime = 2; advance(); expect(capture.observe).toHaveBeenCalledOnce();
    epoch = 2; age = 10; sourceTime = .1; advance();
    expect(capture.resetSource).toHaveBeenCalledOnce(); expect(capture.observe).toHaveBeenCalledTimes(2);
    stop(); stop();
    expect(mocks.shared.dispose).toHaveBeenCalledOnce(); expect(pending).toBeUndefined();
    expect(mocks.images.forEpoch).toHaveBeenCalledWith(1); expect(mocks.images.forEpoch).toHaveBeenLastCalledWith(2);
    expect(mocks.images.dispose).toHaveBeenCalledOnce();
  });

  it('honors a stop during the interruption check before reading a reset source or scheduling again', () => {
    let stop: () => void;
    const capture = { tick: vi.fn(() => stop()), resetSource: vi.fn(), observe: vi.fn() };
    stop = startBodyCaptureStream(controller, capture);
    advance();
    expect(capture.resetSource).not.toHaveBeenCalled(); expect(capture.observe).not.toHaveBeenCalled();
    expect(mocks.shared.forEpoch).not.toHaveBeenCalled(); expect(mocks.images.forEpoch).not.toHaveBeenCalled();
    expect(mocks.stream.request).not.toHaveBeenCalled(); expect(mocks.images.dispose).toHaveBeenCalledOnce();
    expect(mocks.shared.dispose).toHaveBeenCalledOnce(); expect(pending).toBeUndefined();
  });
});
