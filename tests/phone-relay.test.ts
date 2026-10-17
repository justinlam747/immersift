import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { networkInterfaces, type NetworkInterfaceInfoIPv4 } from 'node:os';
import express from 'express';
import { WebSocket } from 'ws';
import request from 'supertest';
import { connect } from 'node:net';
import { PhoneRelay } from '../server/phoneRelay';
import { AppError } from '../server/storage';
import { defaultCameraLens } from '../src/core/cameraOptics';

const relays: PhoneRelay[] = [];
vi.mock('node:os', async importOriginal => {
  const original = await importOriginal<typeof import('node:os')>();
  return { ...original, networkInterfaces: vi.fn(original.networkInterfaces) };
});
afterEach(async () => {
  await Promise.all(relays.splice(0).map(relay => relay.close()));
  vi.mocked(networkInterfaces).mockImplementation((await vi.importActual<typeof import('node:os')>('node:os')).networkInterfaces);
});
async function setup() {
  const relay = new PhoneRelay(); relays.push(relay); const port = await relay.listen(0, '127.0.0.1');
  const app = express(); relay.routes(app);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof AppError ? error.status : 500).json({ error: String(error) });
  });
  return { relay, port, app, pairing: relay.pair() };
}
describe('phone relay', () => {
  it('offers Wi-Fi before WSL and refreshes addresses after changing networks', async () => {
    const net = (address: string): NetworkInterfaceInfoIPv4 => ({ address, family: 'IPv4', internal: false,
      netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: `${address}/24` });
    vi.mocked(networkInterfaces).mockReturnValue({
      'vEthernet (WSL (Hyper-V firewall))': [net('172.23.224.1')],
      'USB Ethernet': [net('169.254.20.144')],
      'Wi-Fi': [net('172.20.10.3')],
    });
    const { relay, port, pairing } = await setup();
    expect(pairing.addresses).toEqual([`172.20.10.3:${port}`, `169.254.20.144:${port}`, `172.23.224.1:${port}`]);
    vi.mocked(networkInterfaces).mockReturnValue({ 'Wi-Fi': [net('10.0.0.159')] });
    expect(relay.pair().addresses).toEqual([`10.0.0.159:${port}`]);
  });
  it('serves only the paired receiver on the LAN listener and revokes it on re-pairing', async () => {
    const { relay, pairing, port } = await setup();
    const url = `http://127.0.0.1:${port}`;
    expect((await fetch(`${url}/receiver?code=00000000`)).status).toBe(404);
    expect((await fetch(`${url}/api/projects?code=${pairing.code}`)).status).toBe(404);
    const response = await fetch(`${url}/receiver?code=${pairing.code}`);
    expect(response.status).toBe(200); expect(await response.text()).toContain('Run 20 latency pulses');
    expect((await fetch(`${url}/receiver?code=${pairing.code}`, { headers: { Origin: 'https://foreign.example' } })).status).toBe(404);
    relay.pair(pairing.id); expect((await fetch(`${url}/receiver?code=${pairing.code}`)).status).toBe(404);
  });
  it('relays bounded preview configuration and SDP only for the active session', async () => {
    const { pairing, port, app, relay } = await setup();
    const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`);
    await once(phone, 'open');
    const config = { type: 'preview-config', version: 1, streamId: 'de346203-e0f9-4a58-8af8-8469b0193206', mode: 'webrtc', fps: 60 };
    const received = once(phone, 'message');
    await request(app).post(`/api/phone/${pairing.id}/signal`).send(config).expect(204);
    expect(JSON.parse((await received)[0].toString())).toEqual(config);
    await request(app).post(`/api/phone/${pairing.id}/signal`).send({ ...config, fps: 500 }).expect(400);
    await request(app).post(`/api/phone/${pairing.id}/signal`).send({ type: 'signal', version: 1, streamId: config.streamId, kind: 'offer', sdp: 'a'.repeat(64001) }).expect(400);
    await request(app).post('/api/phone/wrong/signal').send(config).expect(404);
    relay.pair(pairing.id); await request(app).post(`/api/phone/${pairing.id}/signal`).send(config).expect(404);
  });
  it('accepts a paired native sender and returns only desktop preview/state data', async () => {
    const { pairing, port, app } = await setup();
    const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`);
    const hello = once(phone, 'message'); await once(phone, 'open');
    expect(JSON.parse((await hello)[0].toString()).type).toBe('connected');
    const preview = once(phone, 'message');
    await request(app).post(`/api/phone/${pairing.id}/preview`).set('Content-Type', 'image/jpeg').send(Buffer.from([255, 216, 255, 217])).expect(204);
    expect((await preview)[1]).toBe(true);
    const state = once(phone, 'message');
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: true, recording: true }).expect(204);
    expect(JSON.parse((await state)[0].toString())).toEqual({ type: 'state', aligned: true, recording: true });
    const paused = once(phone, 'message');
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: true, recording: true, paused: true, translationScale: 5.5 }).expect(204);
    expect(JSON.parse((await paused)[0].toString())).toEqual({ type: 'state', aligned: true, recording: true, paused: true, translationScale: 5.5 });
    const review = once(phone, 'message');
    const completed = { aligned: false, recording: false, elapsed: .2, lens: defaultCameraLens, lensAvailable: true, cameraName: 'Camera',
      lastTake: { id: 'saved-clip', duration: .2, lens: defaultCameraLens, mode: 'camera', name: 'Phone camera take', translationScale: .5 }, reviewPlaying: false, reviewTime: 0 };
    await request(app).post(`/api/phone/${pairing.id}/state`).send(completed).expect(204);
    expect(JSON.parse((await review)[0].toString())).toEqual({ type: 'state', ...completed });
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: true, recording: false, paused: 'yes' }).expect(400);
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: true, recording: false, translationScale: 11 }).expect(400);
    const closed = once(phone, 'close');
    phone.send(JSON.stringify({ type: 'pose', version: 1, seq: 1, time: 1, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 8] }));
    expect((await closed)[0]).toBe(1008);
  });
  it('rejects wrong codes and browser origins, and revokes old sessions on re-pairing', async () => {
    const { relay, pairing, port } = await setup();
    for (const options of [{ code: '00000000' }, { code: pairing.code, origin: 'https://example.com' }]) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${options.code}`, options.origin ? { origin: options.origin } : {});
      const error = await new Promise<Error>(resolve => socket.once('error', resolve));
      expect(error.message).toContain('403');
    }
    const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`); await once(phone, 'open');
    const closed = once(phone, 'close'); const next = relay.pair(pairing.id); await closed;
    expect(next.id).not.toBe(pairing.id);
  });
  it('rejects malformed WebSocket URLs without taking down the listener', async () => {
    const { port, pairing } = await setup();
    const socket = connect(port, '127.0.0.1'); await once(socket, 'connect');
    const response = once(socket, 'data');
    socket.write('GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    expect((await response)[0].toString()).toContain('400 Bad Request'); socket.destroy();
    const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`); await once(phone, 'open'); phone.close();
  });
  it('keeps multiple phones paired and renews or removes only the selected session', async () => {
    const { relay, pairing: first, port, app } = await setup();
    const second = relay.pair();
    const phones = [first, second].map(pairing => new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`));
    await Promise.all(phones.map(phone => once(phone, 'open')));
    const url = `http://127.0.0.1:${port}`;
    for (const pairing of [first, second]) expect((await fetch(`${url}/receiver?code=${pairing.code}`)).status).toBe(200);
    const states = phones.map(phone => once(phone, 'message'));
    await request(app).post(`/api/phone/${first.id}/state`).send({ aligned: true, recording: false, mode: 'pov' }).expect(204);
    await request(app).post(`/api/phone/${second.id}/state`).send({ aligned: true, recording: false, mode: 'secondary' }).expect(204);
    expect((await Promise.all(states)).map(message => JSON.parse(message[0].toString()).mode)).toEqual(['pov', 'secondary']);
    const duplicate = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${second.code}`);
    expect((await new Promise<Error>(resolve => duplicate.once('error', resolve))).message).toContain('403');
    const firstClosed = once(phones[0], 'close');
    const renewed = relay.pair(first.id); await firstClosed;
    expect((await fetch(`${url}/receiver?code=${first.code}`)).status).toBe(404);
    expect((await fetch(`${url}/receiver?code=${second.code}`)).status).toBe(200);
    expect(phones[1].readyState).toBe(WebSocket.OPEN);
    await request(app).delete(`/api/phone/${renewed.id}`).expect(204);
    const preview = once(phones[1], 'message');
    await request(app).post(`/api/phone/${second.id}/preview`).set('Content-Type', 'image/jpeg').send(Buffer.from([255, 216, 255, 217])).expect(204);
    expect((await preview)[1]).toBe(true);
  });
  it('isolates each pose and preview signal to its paired desktop stream', async () => {
    const { relay, pairing: first, port, app } = await setup();
    const second = relay.pair();
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address() as { port: number };
    const abort = new AbortController();
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    try {
      for (const pairing of [first, second]) {
        const response = await fetch(`http://127.0.0.1:${address.port}/api/phone/${pairing.id}/events`, { signal: abort.signal });
        readers.push(response.body!.getReader());
      }
      const nextEvent = readers.map(reader => {
        let buffer = '';
        return async () => {
          while (!buffer.includes('\n\n')) buffer += new TextDecoder().decode((await reader.read()).value);
          const boundary = buffer.indexOf('\n\n'), message = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          return JSON.parse(message.replace(/^data: /, ''));
        };
      });
      expect(await Promise.all(nextEvent.map(next => next()))).toMatchObject([{ type: 'connection', connected: false }, { type: 'connection', connected: false }]);
      const phones = [first, second].map(pairing => new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`));
      await Promise.all(phones.map(phone => once(phone, 'open')));
      expect(await Promise.all(nextEvent.map(next => next()))).toMatchObject([{ type: 'connection', connected: true }, { type: 'connection', connected: true }]);
      const poses = phones.map((_phone, index) => ({ type: 'pose', version: 1, seq: 1, time: 1, tracking: 'normal', position: [index + 1, 0, 0], quaternion: [0, 0, 0, 1] }));
      phones.forEach((phone, index) => phone.send(JSON.stringify(poses[index])));
      expect(await Promise.all(nextEvent.map(next => next()))).toEqual(poses);
      const handPackets = phones.map((_phone, index) => ({ type: 'hands', version: 1, seq: 1, time: 1,
        status: 'tracking', intrinsics: [1, 1, .5, .5], cameraPosition: [index, 0, 0], cameraQuaternion: [0, 0, 0, 1],
        hands: [{ side: index ? 'Right' : 'Left', confidence: .95, landmarks: Array.from({ length: 21 }, () => [.4, .2, 0]),
          ...(index ? { worldLandmarks: Array.from({ length: 21 }, () => [.01, .02, -.03]) } : {}),
        }] }));
      phones.forEach((phone, index) => phone.send(JSON.stringify(handPackets[index])));
      expect(await Promise.all(nextEvent.map(next => next()))).toEqual(handPackets);
      // Duplicate hand packets cannot block subsequent AR poses or escape session isolation.
      phones[0].send(JSON.stringify(handPackets[0]));
      phones[0].send(JSON.stringify({ ...poses[0], seq: 2, time: 2 }));
      expect(await nextEvent[0]()).toEqual({ ...poses[0], seq: 2, time: 2 });
      phones[1].send(JSON.stringify({ ...handPackets[1], seq: 2, time: 2, hands: [] }));
      expect(await nextEvent[1]()).toEqual({ ...handPackets[1], seq: 2, time: 2, hands: [] });
      const streamId = 'de346203-e0f9-4a58-8af8-8469b0193206';
      const answer = { type: 'signal', version: 1, streamId, kind: 'answer', sdp: 'phone-two' };
      phones[1].send(JSON.stringify(answer)); expect(await nextEvent[1]()).toEqual(answer);
      phones[0].send(JSON.stringify({ type: 'settings', translationScale: 2 }));
      expect(await nextEvent[0]()).toEqual({ type: 'settings', translationScale: 2 });
      phones[1].send(JSON.stringify({ type: 'settings', mode: 'pov' }));
      expect(await nextEvent[1]()).toEqual({ type: 'settings', mode: 'pov' });
      phones[1].send(JSON.stringify({ type: 'settings', mode: 'camera' }));
      expect(await nextEvent[1]()).toEqual({ type: 'settings', mode: 'camera' });
    } finally {
      abort.abort(); readers.forEach(reader => { void reader.cancel().catch(() => {}); });
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  it('bounds concurrent sessions and releases a slot when one is removed', async () => {
    const { relay, pairing, app } = await setup();
    for (let index = 1; index < 8; index++) relay.pair();
    await request(app).post('/api/phone/session').expect(409);
    await request(app).delete(`/api/phone/${pairing.id}`).expect(204);
    await request(app).post('/api/phone/session').expect(201);
  });
  it('expires idle sessions independently', async () => {
    const clock = vi.spyOn(Date, 'now');
    const at = 1000000; clock.mockReturnValue(at);
    try {
      const { relay, pairing: first, app } = await setup();
      clock.mockReturnValue(at + 5 * 60000); const second = relay.pair();
      clock.mockReturnValue(at + 11 * 60000);
      await request(app).get(`/api/phone/${first.id}/events`).expect(404);
      await request(app).post(`/api/phone/${second.id}/state`).send({ aligned: false, recording: false }).expect(204);
    } finally { clock.mockRestore(); }
  });
  it('keeps an active phone beyond one hour and allows return from suspension until explicitly revoked', async () => {
    const clock = vi.spyOn(Date, 'now'), at = 1_000_000;
    clock.mockReturnValue(at);
    const { relay, pairing, port, app } = await setup();
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const abort = new AbortController();
    try {
      const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`);
      await once(phone, 'open');
      clock.mockReturnValue(at + 61 * 60_000);
      await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false }).expect(204);
      const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/phone/${pairing.id}/events`, { signal: abort.signal });
      const reader = response.body!.getReader(); await reader.read();
      const closed = once(phone, 'close'); phone.close(); await closed;
      clock.mockReturnValue(at + 4 * 60 * 60_000);
      let renewal = '';
      while (!renewal.includes('"type":"pairing"')) renewal += new TextDecoder().decode((await reader.read()).value);
      expect(renewal).toContain(`"expiresAt":${at + 5 * 60 * 60_000}`);
      const returning = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`);
      await once(returning, 'open');
      const revoked = once(returning, 'close');
      await request(app).delete(`/api/phone/${pairing.id}`).expect(204); await revoked;
      expect((await fetch(`http://127.0.0.1:${port}/receiver?code=${pairing.code}`)).status).toBe(404);
      await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false }).expect(404);
      const next = relay.pair(); expect(next.id).not.toBe(pairing.id); expect(next.code).not.toBe(pairing.code);
      await reader.cancel();
    } finally {
      abort.abort(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); clock.mockRestore();
    }
  });
  it('releases a stale phone socket after a missed heartbeat so the same pairing can reconnect', async () => {
    const clock = vi.spyOn(Date, 'now'), at = 1_000_000;
    clock.mockReturnValue(at);
    try {
      const { pairing, port } = await setup();
      const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`, { autoPong: false });
      await once(phone, 'open');
      const ping = once(phone, 'ping'); clock.mockReturnValue(at + 30_000); await ping;
      const closed = once(phone, 'close'); clock.mockReturnValue(at + 60_000); await closed;
      const returning = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`);
      await once(returning, 'open'); returning.close();
    } finally { clock.mockRestore(); }
  });
  it('expires a used pairing after the reconnect grace when both sides have left', async () => {
    const clock = vi.spyOn(Date, 'now'), at = 1_000_000;
    clock.mockReturnValue(at);
    try {
      const { pairing, port, app } = await setup();
      const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${pairing.code}`);
      await once(phone, 'open');
      const closed = once(phone, 'close'); phone.close(); await closed;
      // Let the relay receive the close before advancing its wall clock.
      await request(app).post(`/api/phone/${pairing.id}/signal`).send({ type: 'preview-config', version: 1,
        streamId: 'de346203-e0f9-4a58-8af8-8469b0193206', mode: 'webrtc', fps: 60 }).expect(409);
      clock.mockReturnValue(at + 59 * 60_000);
      await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false }).expect(204);
      clock.mockReturnValue(at + 61 * 60_000);
      await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false }).expect(404);
      expect((await fetch(`http://127.0.0.1:${port}/receiver?code=${pairing.code}`)).status).toBe(404);
    } finally { clock.mockRestore(); }
  });
});
