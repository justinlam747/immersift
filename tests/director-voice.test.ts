import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorVoice } from '../src/core/directorVoice';

describe('native Google Live playback', () => {
  afterEach(() => vi.unstubAllGlobals());
  async function setup() {
    const sources: { buffer?: { duration: number }; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; onended?: () => void }[] = [];
    const samples: Float32Array[] = [];
    const track = { enabled: true, stop: vi.fn(), addEventListener: vi.fn() };
    const close = vi.fn().mockResolvedValue(undefined);
    class Audio {
      currentTime = 1; destination = {}; audioWorklet = { addModule: async () => {} };
      resume = async () => {}; close = close;
      createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
      createBuffer(_channels: number, length: number, rate: number) {
        const data = new Float32Array(length); samples.push(data);
        return { duration: length / rate, getChannelData: () => data };
      }
      createBufferSource() {
        const source = { connect() {}, disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: undefined };
        sources.push(source); return source;
      }
    }
    class Worklet { port = { onmessage: null }; connect() {} disconnect() {} }
    class Socket {
      static OPEN = 1; readyState = 1; bufferedAmount = 0;
      onopen?: () => void; onmessage?: (event: { data: string }) => void;
      send = vi.fn(); close = vi.fn();
      constructor() { socket = this; }
    }
    let socket!: Socket;
    vi.stubGlobal('window', { isSecureContext: true, AudioWorkletNode: Worklet });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
    vi.stubGlobal('AudioContext', Audio); vi.stubGlobal('AudioWorkletNode', Worklet); vi.stubGlobal('WebSocket', Socket);
    const status = vi.fn(), error = vi.fn();
    const voice = new DirectorVoice(() => {}, value => { status(value); voice.setInputLocked(value === 'speaking'); }, error);
    await voice.start({ sessionId: 'test', messages: [], context: '{}' });
    const send = (value: unknown) => socket.onmessage?.({ data: JSON.stringify(value) });
    send({ type: 'ready' });
    const audio = (bytes: number[] = [0, 128, 255, 127]) => send({ type: 'audio', mimeType: 'audio/pcm;rate=24000', data: Buffer.from(bytes).toString('base64') });
    return { voice, status, error, send, audio, samples, sources, track, close };
  }
  it('decodes signed little-endian PCM, schedules chunks in order and waits for the playback tail', async () => {
    const test = await setup(); test.audio(); test.audio([0, 64]);
    expect(Array.from(test.samples[0])).toEqual([-1, 32767 / 32768]);
    expect(test.samples[1][0]).toBe(.5);
    expect(test.sources[1].start.mock.calls[0][0]).toBeCloseTo(test.sources[0].start.mock.calls[0][0] + 2 / 24000, 8);
    expect(test.track.enabled).toBe(false);
    test.send({ type: 'turn-complete' });
    test.sources[0].onended?.(); expect(test.status).toHaveBeenLastCalledWith('speaking');
    test.sources[1].onended?.(); expect(test.status).toHaveBeenLastCalledWith('listening');
    expect(test.track.enabled).toBe(true); test.voice.stop();
  });
  it('keeps playback running while muted and clears all queued audio when stopped', async () => {
    const test = await setup(); test.audio(); test.audio(); test.voice.setMicrophoneMuted(true);
    expect(test.sources.every(source => !source.stop.mock.calls.length)).toBe(true);
    test.voice.stop();
    expect(test.sources.every(source => source.stop.mock.calls.length === 1)).toBe(true);
    expect(test.track.stop).toHaveBeenCalledOnce(); expect(test.close).toHaveBeenCalledOnce();
    test.audio(); expect(test.sources).toHaveLength(2); expect(test.status).toHaveBeenLastCalledWith('off');
  });
  it('fails cleanly on an invalid PCM chunk and releases the microphone', async () => {
    const test = await setup(); test.audio([0]);
    expect(test.error).toHaveBeenCalledOnce(); expect(test.track.stop).toHaveBeenCalledOnce();
    expect(test.status).toHaveBeenLastCalledWith('off');
  });
  it('keeps input locked across reconnect until the buffered reply finishes, even without turn-complete', async () => {
    const test = await setup(); test.audio(); test.audio();
    test.send({ type: 'reconnecting' }); expect(test.status).toHaveBeenLastCalledWith('speaking');
    test.send({ type: 'ready' }); expect(test.track.enabled).toBe(false);
    test.sources[0].onended?.(); expect(test.status).toHaveBeenLastCalledWith('speaking');
    test.sources[1].onended?.(); expect(test.status).toHaveBeenLastCalledWith('listening');
    expect(test.track.enabled).toBe(true); test.voice.stop();
  });
});
