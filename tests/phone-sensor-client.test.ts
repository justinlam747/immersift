import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhoneSensors } from '../src/scene/phoneSensors';
import type { PhoneSensorFrame, PhoneSensorVideoFrame } from '../src/core/phoneSensors';

const frame: PhoneSensorFrame = { type: 'sensor-frame', version: 1, seq: 1, time: 1,
  rgb: { width: 320, height: 180, jpeg: Buffer.from([255, 216, 255, 217]).toString('base64') },
  hands: { type: 'hands', version: 1, seq: 1, time: 1, status: 'tracking', hands: [],
    intrinsics: [1, 1, .5, .5], cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] } };
const snapshot = { frame, frameAgeMs: 10, segmentation: { state: 'ready', message: 'SAM ready' } };
afterEach(() => vi.unstubAllGlobals());

describe('phone sensor client', () => {
  it('delivers raw and matched SAM once, expires image evidence and never overlaps requests', async () => {
    let time = 100, body: unknown = snapshot;
    vi.stubGlobal('performance', { now: () => time });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)));
    const observe = vi.fn(), client = new PhoneSensors(observe);
    await Promise.all([client.poll('a'), client.poll('a')]);
    expect(fetch).toHaveBeenCalledTimes(1); expect(observe).toHaveBeenCalledTimes(1);
    await client.poll('a'); expect(observe).toHaveBeenCalledTimes(1);
    body = { ...snapshot, analysis: { seq: 1, time: 1, masks: [], model: 'sam2.1-tiny', inferenceMs: 12 } };
    await client.poll('a'); expect(observe).toHaveBeenCalledTimes(2);
    body = snapshot; await client.poll('a'); expect(observe).toHaveBeenCalledTimes(2);
    time += 241; expect(client.snapshot().frame).toBeUndefined();
  });

  it('rejects masks from a different capture and malformed sensor data', async () => {
    const observe = vi.fn(), client = new PhoneSensors(observe);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...snapshot,
      analysis: { seq: 2, time: 2, masks: [], model: 'sam2.1-tiny', inferenceMs: 12 } })));
    await client.poll('a'); expect(observe).not.toHaveBeenCalled();
    expect(client.snapshot().segmentation).toMatchObject({ state: 'unavailable', message: 'Segmentation capture does not match RGB' });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...snapshot, frame: { ...frame, time: 2 } })));
    await client.poll('a'); expect(observe).not.toHaveBeenCalled();
  });

  it('retries a capture that arrives before its landmark observation without double-applying it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(snapshot)));
    const observe = vi.fn().mockReturnValueOnce(false).mockReturnValue(true), client = new PhoneSensors(observe);
    await client.poll('a'); await client.poll('a'); await client.poll('a');
    expect(observe).toHaveBeenCalledTimes(2);
  });

  it('invalidates an in-flight capture on disconnect before the next session polls', async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(done => { resolve = done; })));
    const observe = vi.fn(), client = new PhoneSensors(observe), request = client.poll('old');
    client.reset(); resolve(Response.json(snapshot)); await request;
    expect(observe).not.toHaveBeenCalled(); expect(client.snapshot().frame).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(snapshot)));
    await client.poll('new'); expect(observe).toHaveBeenCalledTimes(1);
  });

  it('keeps live RGB monotonic while a previous capture completes segmentation and expires the signals independently', async () => {
    let time = 100;
    const newer: PhoneSensorFrame = { ...frame, seq: 2, time: 2, hands: { ...frame.hands, seq: 2, time: 2 } };
    const video: PhoneSensorVideoFrame = { type: 'sensor-video', version: 1, seq: 30, time: 3, rgb: frame.rgb };
    let body: unknown = { ...snapshot, frame: newer, video, videoAgeMs: 5 };
    vi.stubGlobal('performance', { now: () => time });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)));
    const observe = vi.fn(), client = new PhoneSensors(observe);
    await client.poll('a'); expect(observe).toHaveBeenCalledTimes(1);
    body = { ...snapshot, frame: newer, analysisFrame: frame, analysisFrameAgeMs: 100, video,
      analysis: { seq: 1, time: 1, masks: [], model: 'sam2.1-tiny', inferenceMs: 71 } };
    await client.poll('a');
    expect(client.snapshot().frame?.seq).toBe(2); expect(client.snapshot().analysisFrame?.seq).toBe(1);
    expect(client.snapshot().video?.seq).toBe(30); expect(observe).toHaveBeenCalledTimes(2);
    // A subsequent RGB-only capture changes the preview without correcting the tracking state again.
    body = { ...snapshot, frame: newer, video: { ...video, seq: 31, time: 3.1 }, videoAgeMs: 0 };
    await client.poll('a'); expect(observe).toHaveBeenCalledTimes(2);
    time += 10;
    body = { ...snapshot, frame, video, videoAgeMs: 0 };
    await client.poll('a');
    expect(client.snapshot().frame?.seq).toBe(2); expect(client.snapshot().video?.seq).toBe(31);
    time += 240; expect(client.snapshot().frame).toBeUndefined(); expect(client.snapshot().video).toBeUndefined();
    body = { ...snapshot, video, videoAgeMs: 0 };
    await client.poll('a'); expect(client.snapshot().frame).toBeUndefined(); expect(client.snapshot().video).toBeUndefined();
    client.reset(); await client.poll('a'); expect(client.snapshot().video?.seq).toBe(30);
  });

  it('renders independent RGB even without a landmark frame and never delivers it as hand evidence', async () => {
    const video: PhoneSensorVideoFrame = { type: 'sensor-video', version: 1, seq: 4, time: 4, rgb: frame.rgb };
    let body: unknown = { video, videoAgeMs: 0, segmentation: snapshot.segmentation };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)));
    const observe = vi.fn(), client = new PhoneSensors(observe);
    await client.poll('a'); expect(client.snapshot().video).toEqual(video); expect(observe).not.toHaveBeenCalled();
    body = { ...snapshot, analysisFrame: { ...frame, seq: 2, hands: { ...frame.hands, seq: 2 } },
      analysis: { seq: 1, time: 1, masks: [], model: 'sam2.1-tiny', inferenceMs: 12 } };
    await client.poll('a'); expect(observe).not.toHaveBeenCalled();
    expect(client.snapshot().segmentation.message).toBe('Segmentation capture does not match RGB');
  });

  it('resumes video after a sensor-only reconnect while the pose session remains connected', async () => {
    let time = 100;
    const video = (seq: number, captureTime: number): PhoneSensorVideoFrame => ({ type: 'sensor-video', version: 1,
      seq, time: captureTime, rgb: frame.rgb });
    let body: unknown = { video: video(300, 10), videoAgeMs: 0, segmentation: snapshot.segmentation };
    vi.stubGlobal('performance', { now: () => time });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)));
    const observe = vi.fn(), client = new PhoneSensors(observe);
    await client.poll('same-pose-session'); expect(client.snapshot().video?.seq).toBe(300);
    const originalEpoch = client.captureEpoch;
    time += 5000;
    body = { segmentation: { state: 'starting', message: 'Sensor socket reconnecting' } };
    await client.poll('same-pose-session'); expect(client.snapshot().video).toBeUndefined();
    // Native retains this counter across its independent socket retry; no pose disconnect resets the client.
    body = { video: video(301, 15), videoAgeMs: 0, segmentation: snapshot.segmentation };
    await client.poll('same-pose-session'); expect(client.snapshot().video?.seq).toBe(301);
    expect(client.captureEpoch).toBe(originalEpoch);
    expect(observe).not.toHaveBeenCalled();
    client.reset(); body = { video: video(1, 20), videoAgeMs: 0, segmentation: snapshot.segmentation };
    expect(client.captureEpoch).toBeGreaterThan(originalEpoch);
    await client.poll('new-pose-session'); expect(client.snapshot().video?.seq).toBe(1);
  });
});
