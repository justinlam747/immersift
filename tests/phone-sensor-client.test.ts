import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhoneSensors } from '../src/scene/phoneSensors';
import type { PhoneSensorFrame } from '../src/core/phoneSensors';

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
});
