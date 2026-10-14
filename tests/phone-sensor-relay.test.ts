import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import express from 'express';
import { WebSocket } from 'ws';
import request from 'supertest';
import { PhoneRelay } from '../server/phoneRelay';
import { AppError } from '../server/storage';
import { MAX_SENSOR_FRAME_BYTES, type PhoneSensorFrame, type PhoneSensorVideoFrame, type SensorAnalysis } from '../src/core/phoneSensors';

const perception = vi.hoisted(() => ({ frames: [] as unknown[], analysis: undefined as SensorAnalysis | undefined, closed: 0, created: 0 }));
vi.mock('../server/handPerception', () => ({ HandPerception: class {
  constructor() { perception.created++; }
  submit(frame: PhoneSensorFrame) { perception.frames.push(frame); }
  snapshot() { return { analysis: perception.analysis, segmentation: { state: 'ready', message: 'Test SAM worker' } }; }
  close() { perception.closed++; }
} }));
const relays: PhoneRelay[] = [];
afterEach(async () => {
  await Promise.all(relays.splice(0).map(relay => relay.close()));
  vi.restoreAllMocks(); perception.frames = []; perception.analysis = undefined; perception.closed = 0; perception.created = 0;
});
async function setup(fusion = true) {
  const relay = new PhoneRelay(); relays.push(relay); const port = await relay.listen(0, '127.0.0.1');
  const app = express(); relay.routes(app);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof AppError ? error.status : 500).json({ error: String(error) });
  });
  const pairing = relay.pair();
  if (fusion) await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false, handInput: 'fused' }).expect(204);
  return { relay, port, app, pairing };
}
function frame(seq = 1): PhoneSensorFrame {
  return { type: 'sensor-frame', version: 1, seq, time: seq / 15,
    hands: { type: 'hands', version: 1, seq, time: seq / 15, status: 'tracking', hands: [],
      intrinsics: [1, 1, .5, .5], cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] },
    rgb: { width: 640, height: 480, jpeg: Buffer.from([255, 216, 255, 217]).toString('base64') } };
}
async function sensorPhone(port: number, code: string) {
  const phone = new WebSocket(`ws://127.0.0.1:${port}/phone?code=${code}`);
  await once(phone, 'open');
  const sensors = new WebSocket(`ws://127.0.0.1:${port}/sensors?code=${code}`);
  const hello = once(sensors, 'message'); await once(sensors, 'open');
  expect(JSON.parse((await hello)[0].toString())).toEqual({ type: 'sensor-connected' });
  return { phone, sensors };
}
async function send(sensors: WebSocket, packet: PhoneSensorFrame | PhoneSensorVideoFrame) {
  const ack = once(sensors, 'message'); sensors.send(JSON.stringify(packet));
  expect(JSON.parse((await ack)[0].toString())).toEqual({ type: packet.type === 'sensor-video' ? 'video-accepted' : 'sensor-accepted', seq: packet.seq });
}
describe('phone sensor channel', () => {
  it('keeps SAM off by default before any desktop state arrives and enables it only for explicit fusion', async () => {
    const { pairing, port, app } = await setup(false); const { sensors } = await sensorPhone(port, pairing.code);
    expect(perception.created).toBe(0);
    await send(sensors, frame(1)); expect(perception.frames).toHaveLength(0);
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false, handInput: 'mediapipe' }).expect(204);
    await send(sensors, frame(2)); expect(perception.frames).toHaveLength(0);
    expect((await request(app).get(`/api/phone/${pairing.id}/sensors`)).body.segmentation).toMatchObject({ state: 'disabled' });
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: false, recording: false, handInput: 'fused' }).expect(204);
    await send(sensors, frame(3)); expect(perception.frames).toHaveLength(1);
  });
  it('requires an active paired pose socket and exposes no images on the LAN HTTP listener', async () => {
    const { pairing, port, app } = await setup();
    const denied = new WebSocket(`ws://127.0.0.1:${port}/sensors?code=${pairing.code}`);
    const failure = once(denied, 'error'); await failure;
    expect((await fetch(`http://127.0.0.1:${port}/api/phone/${pairing.id}/sensors?code=${pairing.code}`)).status).toBe(404);
    expect((await request(app).get(`/api/phone/${pairing.id}/sensors`)).body.segmentation.state).toBe('disabled');
  });
  it('keeps synchronized RGB and depth separate from metadata and paired sessions', async () => {
    const { relay, pairing, port, app } = await setup();
    const { phone, sensors } = await sensorPhone(port, pairing.code);
    await send(sensors, frame());
    expect((await request(app).get(`/api/phone/${pairing.id}/sensors`)).body.frame).toEqual(frame());
    expect(perception.frames).toEqual([frame()]);
    const other = relay.pair();
    expect((await request(app).get(`/api/phone/${other.id}/sensors`)).body.frame).toBeUndefined();
    await send(sensors, frame());
    await send(sensors, frame(0));
    await send(sensors, frame(2));
    expect(perception.frames).toEqual([frame(), frame(2)]);
    const state = once(phone, 'message');
    await request(app).post(`/api/phone/${pairing.id}/state`).send({ aligned: true, recording: false }).expect(204);
    expect(JSON.parse((await state)[0].toString()).type).toBe('state');
  });
  it('pairs completed masks with their original capture and expires both together', async () => {
    const { pairing, port, app } = await setup();
    const { sensors } = await sensorPhone(port, pairing.code);
    const clock = vi.spyOn(Date, 'now'); clock.mockReturnValue(10_000);
    await send(sensors, frame());
    clock.mockReturnValue(10_060); await send(sensors, frame(2));
    perception.analysis = { seq: 1, time: 1 / 15, masks: [], inferenceMs: 8, model: 'sam2.1-tiny' };
    const result = (await request(app).get(`/api/phone/${pairing.id}/sensors`)).body;
    expect(result.frame.seq).toBe(2); expect(result.analysis.seq).toBe(1); expect(result.analysisFrame.seq).toBe(1);
    expect(result.frameAgeMs).toBe(0); expect(result.analysisFrameAgeMs).toBe(60);
    clock.mockReturnValue(10_251);
    const newer = (await request(app).get(`/api/phone/${pairing.id}/sensors`)).body;
    expect(newer.frame.seq).toBe(2); expect(newer.analysis).toBeUndefined();
    clock.mockReturnValue(10_311);
    const expired = (await request(app).get(`/api/phone/${pairing.id}/sensors`)).body;
    expect(expired.frame).toBeUndefined(); expect(expired.analysis).toBeUndefined();
  });
  it('accepts a 30 Hz independent RGB stream without submitting fabricated landmarks or rewinding tracking', async () => {
    const { pairing, port, app } = await setup();
    const { phone, sensors } = await sensorPhone(port, pairing.code);
    const clock = vi.spyOn(Date, 'now'); clock.mockReturnValue(10_000);
    await send(sensors, frame());
    const video = (seq: number): PhoneSensorVideoFrame => ({ type: 'sensor-video', version: 1, seq, time: seq / 30, rgb: frame().rgb });
    for (let seq = 1; seq <= 30; seq++) await send(sensors, video(seq));
    await send(sensors, video(1));
    clock.mockReturnValue(10_100); await send(sensors, frame(2));
    perception.analysis = { seq: 1, time: 1 / 15, masks: [], inferenceMs: 71, model: 'sam2.1-tiny' };
    const snapshot = (await request(app).get(`/api/phone/${pairing.id}/sensors`)).body;
    expect(snapshot.video).toEqual(video(30)); expect(snapshot.videoAgeMs).toBe(100);
    expect(snapshot.frame.seq).toBe(2); expect(snapshot.analysisFrame.seq).toBe(1);
    expect(perception.frames).toEqual([frame(), frame(2)]); expect(phone.readyState).toBe(WebSocket.OPEN);
    clock.mockReturnValue(10_251);
    const expiredVideo = (await request(app).get(`/api/phone/${pairing.id}/sensors`)).body;
    expect(expiredVideo.video).toBeUndefined(); expect(expiredVideo.frame.seq).toBe(2);
  });
  it('invalid sensor data closes its worker without disrupting pose control and clears captures on reconnect', async () => {
    const { pairing, port, app } = await setup();
    const { phone, sensors } = await sensorPhone(port, pairing.code);
    await send(sensors, frame());
    const closed = once(sensors, 'close'); sensors.send(JSON.stringify({ ...frame(2), time: 999 })); await closed;
    expect(phone.readyState).toBe(WebSocket.OPEN); expect(perception.closed).toBe(1);
    expect((await request(app).get(`/api/phone/${pairing.id}/sensors`)).body.frame).toBeUndefined();
    const replacement = new WebSocket(`ws://127.0.0.1:${port}/sensors?code=${pairing.code}`);
    const hello = once(replacement, 'message'); await once(replacement, 'open'); await hello;
    await send(replacement, frame());
    const phoneClosed = once(phone, 'close'), sensorClosed = once(replacement, 'close'); phone.close();
    await Promise.all([phoneClosed, sensorClosed]);
    expect(perception.closed).toBe(2);
    expect((await request(app).get(`/api/phone/${pairing.id}/sensors`)).body.frame).toBeUndefined();
  });
  it('bounds large JPEG payloads on the wire while keeping the pose socket alive', async () => {
    const { pairing, port, app } = await setup();
    const { phone, sensors } = await sensorPhone(port, pairing.code);
    const closed = once(sensors, 'close');
    const packet = frame(); packet.rgb.jpeg = 'A'.repeat(MAX_SENSOR_FRAME_BYTES + 4);
    sensors.send(JSON.stringify(packet)); await closed;
    expect(phone.readyState).toBe(WebSocket.OPEN);
    expect(perception.frames).toEqual([]);
    expect((await request(app).get(`/api/phone/${pairing.id}/sensors`)).body.frame).toBeUndefined();
  });
});
