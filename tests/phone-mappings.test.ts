import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMERA_ID, HUMANOID_ID, makeProject, putKey, sample, toQuaternion, type Vec3 } from '../src/core/project';
import { studio } from '../src/core/store';
import { createPhoneCamera, phoneMappings, registerPhonePovAnchor, registerPhoneHandPose, type PhoneCameraController } from '../src/scene/phoneCamera';
import type { PovAnchor } from '../src/core/phonePov';
import { registerCameraNavigation } from '../src/scene/cameraNavigation';
import { defaultCameraLens } from '../src/core/cameraOptics';
import { Euler, Quaternion, Vector3 } from 'three';
import { gazeAngles } from '../src/core/phoneLook';
import { phoneStateSchema } from '../src/core/phoneProtocol';
import { makeCameraLock } from '../src/core/cameraLock';
import { cameraFollowOffset, cameraPoseAt } from '../src/core/cameraPose';
import { sampleCameraTake } from '../src/core/cameraTakes';

class FakeEvents {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = new Map<string, FakeEvents>();
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  readyState = FakeEvents.OPEN;
  closed = false;
  constructor(public url: string) { FakeEvents.instances.set(url, this); }
  close() { this.closed = true; this.readyState = FakeEvents.CLOSED; }
  send(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
  fail(terminal = false) { this.readyState = terminal ? FakeEvents.CLOSED : FakeEvents.CONNECTING; this.onerror?.(); }
  reopen() { this.readyState = FakeEvents.OPEN; this.onopen?.(); }
}
const controllers: PhoneCameraController[] = [];
const anchor: PovAnchor = { position: [0, 0, 0], rotation: [0, 0, 0], eyeOffset: [0, 1.7, 0] };
let unregisterAnchor: (() => void) | undefined;
let session = 0;
function controller() { const phone = createPhoneCamera(undefined, 'fused', { legacyHands: true }); controllers.push(phone); return phone; }
function events(phone: PhoneCameraController) { return FakeEvents.instances.get(`/api/phone/${phone.get().pairing!.id}/events`)!; }
function pose(phone: PhoneCameraController, seq = 1, position: Vec3 = [0, 0, 0], tracking = 'normal') {
  events(phone).send({ type: 'pose', version: 1, seq, time: seq / 10, tracking, position, quaternion: [0, 0, 0, 1] });
}
async function pair(phone: PhoneCameraController) {
  await phone.pair(); events(phone).send({ type: 'connection', connected: true }); pose(phone);
}

it('restores MediaPipe capture while keeping fusion settings from disrupting the current body mapping', async () => {
  const phone = createPhoneCamera(); controllers.push(phone);
  unregisterAnchor = registerPhonePovAnchor(async () => anchor);
  phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align();
  expect(phone.get().aligned).toBe(true);
  phone.setHandTracking(true);
  events(phone).send({ type: 'settings', version: 1, handTracking: true, handMount: 'tripod', handInput: 'mediapipe' });
  expect(phone.get().handTracking).toBe(true);
  expect(phone.get().handMount).toBe('head');
  expect(phone.setHandInput('mediapipe')).toBe(true);
  expect(phone.setHandInput('fused')).toBe(false);
  expect(phone.get().aligned).toBe(true);
  pose(phone, 2, [1, 0, 0]);
  expect(phone.pose()?.position[0]).not.toBe(0);
});
beforeEach(() => {
  FakeEvents.instances.clear(); session = 0;
  vi.stubGlobal('EventSource', FakeEvents);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => init.method === 'POST'
    ? Response.json({ id: `session-${++session}`, code: String(10000000 + session), addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
    : new Response(null, { status: 204 })));
  studio.openProject({ ...makeProject(), camera: { position: [0, 2, 5], rotation: [0, 0, 0] }, cameras: [{ id: 'side-camera', name: 'Side camera', position: [5, 2, 0], rotation: [0, 0, 0] }] });
});
afterEach(() => {
  unregisterAnchor?.(); unregisterAnchor = undefined;
  controllers.splice(0).forEach(phone => phone.dispose());
  phoneMappings.disconnectAll();
  for (const mapping of phoneMappings.get().slice(1)) phoneMappings.remove(mapping.id);
  studio.persistNow(); vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('phone mappings', () => {
  it('keeps body capture and hand tracking mutually exclusive', () => {
    const phone = controller();
    phone.setHandTracking(true);
    expect(phone.get().handTracking).toBe(true);
    expect(phone.setBodyTracking(true)).toBe(true);
    expect(phone.get()).toMatchObject({ bodyTracking: true, handTracking: false });
    phone.setHandTracking(true);
    expect(phone.get().handTracking).toBe(false);
    phone.setBodyTracking(false);
    phone.setHandTracking(true);
    expect(phone.get()).toMatchObject({ bodyTracking: false, handTracking: true });
  });
  it('records the character-locked camera orientation at the captured timeline time', async () => {
    const source = studio.get().project;
    source.camera!.cameraLock = makeCameraLock(HUMANOID_ID);
    source.objects[0].position = [2, 0, 0];
    studio.openProject(putKey(putKey(source, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [4, 0, 0], 'linear'));
    const phone = controller(); await pair(phone); await phone.align();
    const first = cameraPoseAt(studio.get().project, 0)!;
    expect(new Quaternion(...phone.pose()!.quaternion).angleTo(toQuaternion(first.rotation))).toBeCloseTo(0, 7);
    phone.record(); pose(phone, 2, [.1, 0, -.1]); pose(phone, 3, [.2, 0, -.2]);
    const live = phone.pose()!, expected = cameraPoseAt(studio.get().project, .2, CAMERA_ID, { position: live.position, rotation: [0, 0, 0] })!;
    expect(new Vector3(...live.position).distanceTo(new Vector3(...expected.position))).toBeLessThan(1e-7);
    expect(new Quaternion(...live.quaternion).angleTo(toQuaternion(expected.rotation))).toBeCloseTo(0, 7);
    phone.stop();
    const saved = studio.get().project.cameraTakes![0], final = sampleCameraTake(saved, saved.duration);
    expect(new Quaternion(...final.quaternion).angleTo(new Quaternion(...live.quaternion))).toBeCloseTo(0, 7);
    expect(saved.startingTransform.cameraLock).toBeUndefined();
  });
  it('aims a camera phone at another phone’s live character root including its actual model scale', async () => {
    const source = studio.get().project; source.camera!.cameraLock = { ...makeCameraLock(HUMANOID_ID), mode: 'orbit' }; studio.openProject(source);
    const body = controller(); body.setMode('pov', HUMANOID_ID);
    unregisterAnchor = registerPhonePovAnchor(async () => ({ ...anchor, scale: [2, 2, 2] }));
    await pair(body); await body.align();
    const camera = controller(); await pair(camera); await camera.align();
    pose(body, 2, [1, 0, 0]); pose(camera, 2, [.1, 0, 0]);
    const liveBody = body.pov()!, live = camera.pose()!;
    const target = new Vector3(0, 1.25, 0).multiply(new Vector3(...liveBody.scale)).applyQuaternion(new Quaternion(...liveBody.quaternion)).add(new Vector3(...liveBody.position));
    const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...live.quaternion));
    expect(forward.distanceTo(target.sub(new Vector3(...live.position)).normalize())).toBeLessThan(1e-7);
  });
  it('keeps a camera phone at its fixed offset from another phone’s live character while allowing turns', async () => {
    const source = studio.get().project; source.camera!.cameraLock = makeCameraLock(HUMANOID_ID); studio.openProject(source);
    const body = controller(); body.setMode('pov', HUMANOID_ID);
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    await pair(body); await body.align();
    const camera = controller(); await pair(camera); await camera.align();
    const start = camera.pose()!;
    pose(camera, 2, [10, 5, 3]);
    expect(camera.pose()!.position).toEqual(start.position);
    pose(body, 2, [1, 0, 0]);
    const turn = [0, Math.sin(.4), 0, Math.cos(.4)];
    events(camera).send({ type: 'pose', version: 1, seq: 3, time: .3, tracking: 'normal', position: [20, 10, 6], quaternion: turn });
    const liveBody = body.pov()!, live = camera.pose()!;
    const target = new Vector3(0, 1.25, 0).multiply(new Vector3(...liveBody.scale)).applyQuaternion(new Quaternion(...liveBody.quaternion)).add(new Vector3(...liveBody.position));
    const offset = cameraFollowOffset(studio.get().project, CAMERA_ID, source.camera!.cameraLock!);
    expect(new Vector3(...live.position).sub(target).distanceTo(new Vector3(...offset))).toBeLessThan(1e-7);
    expect(new Quaternion(...live.quaternion).angleTo(new Quaternion(...start.quaternion))).toBeGreaterThan(.3);
  });
  it('switches to a direct left-hand baseline, ignores extra evidence, and restores fusion explicitly', async () => {
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone);
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    expect(phone.setHandInput('mediapipe')).toBe(true); expect(phone.get().trackedHand).toBe('Left');
    expect(phone.setTrackedHand('Both')).toBe(false); expect(phone.setHandMount('tripod')).toBe(false); expect(phone.startHandCalibration('Left', .3, .6)).toBe(false);
    phone.setHandTracking(true); await phone.align();
    events(phone).send({ type: 'hands', version: 1, seq: 1, time: .1, status: 'tracking',
      intrinsics: [1, 1, .5, .5], cameraPosition: [30, 20, 40], cameraQuaternion: [0, 0, 0, 1], hands: [
        { side: 'Right', confidence: .95, depth: 1.8, forearm: { elbow: [.1, .2], confidence: 1 },
          landmarks: Array.from({ length: 21 }, () => [.5, .5, 0]) }] });
    const [left, right] = phone.handDebug().hands;
    // An opposite-hand detection cannot drive the selected arm, even with extra range evidence.
    expect(left.weight).toBe(0); expect(left.fusion).toBeUndefined();
    expect(left.forearm).toBeUndefined(); expect(right.weight).toBe(0);
    phone.record(); expect(phone.setHandInput('fused')).toBe(false); phone.stop();
    expect(phone.setHandInput('fused')).toBe(true); expect(phone.setTrackedHand('Both')).toBe(true);
    expect(phone.handDebug().hands.every(hand => hand.weight === 0)).toBe(true);
    phone.setHandMount('tripod'); await phone.align(); expect(phone.get().aligned).toBe(true);
    phone.setHandInput('mediapipe'); expect(phone.get().handMount).toBe('head'); expect(phone.get().aligned).toBe(false);
  });
  it('keeps camera RGB available before alignment and during pause without enabling humanoid hands', async () => {
    vi.useFakeTimers();
    let videoSequence = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith('/sensors')
      ? Response.json({ video: { type: 'sensor-video', version: 1, seq: ++videoSequence, time: videoSequence / 30,
        rgb: { width: 320, height: 180, jpeg: Buffer.from([255, 216, 255, 217]).toString('base64') } }, videoAgeMs: 0,
        segmentation: { state: 'disabled', message: 'Hand tracking off' } })
      : init?.method === 'POST' ? Response.json({ id: `session-${++session}`, code: String(10000000 + session), addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 }));
    const phone = controller(); await pair(phone);
    await vi.advanceTimersByTimeAsync(34);
    expect(phone.get()).toMatchObject({ mode: 'camera', aligned: false, handTracking: false });
    expect(phone.handDebug().sensors.video?.seq).toBe(1);
    expect(phone.handDebug().hands.every(hand => hand.weight === 0)).toBe(true);
    await phone.align(); phone.pause(); expect(phone.get().paused).toBe(true);
    await vi.advanceTimersByTimeAsync(34);
    expect(phone.handDebug().sensors.video?.seq).toBe(2);
    expect(phone.handDebug().hands.every(hand => hand.weight === 0)).toBe(true);
  });
  it('uses live RGB optics only for eyes POV and falls back to fresh hand intrinsics without an image', async () => {
    vi.useFakeTimers();
    const intrinsics: [number, number, number, number] = [.8, 1.4, .44, .55];
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith('/sensors')
      ? Response.json({ video: { type: 'sensor-video', version: 1, seq: 1, time: .1,
        rgb: { width: 640, height: 480, jpeg: Buffer.from([255, 216, 255, 217]).toString('base64') },
        camera: { intrinsics, cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] } }, videoAgeMs: 0,
        segmentation: { state: 'disabled', message: 'Hand tracking off' } })
      : init?.method === 'POST' ? Response.json({ id: `session-${++session}`, code: String(10000000 + session), addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 }));
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone);
    expect(phone.povOptics()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(34);
    expect(phone.povOptics()).toEqual({ intrinsics, aspect: 4 / 3 });
    phone.setHandMount('tripod'); expect(phone.povOptics()).toBeUndefined();
    phone.setHandMount('head'); phone.setHandTracking(true); await phone.align();
    // Alignment clears stale imagery. Fresh metadata still gives the optical ray projection.
    events(phone).send({ type: 'hands', version: 1, seq: 1, time: .1, status: 'tracking', intrinsics,
      cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1],
      hands: [{ side: 'Left', confidence: .95, landmarks: Array.from({ length: 21 }, () => [.5, .5, 0]) }] });
    expect(phone.povOptics()).toEqual({ intrinsics, aspect: 1.4 / .8 });
    phone.disconnect(); expect(phone.povOptics()).toBeUndefined();
  });
  it('retains optical calibration through sensor dropout while poses stay fresh, then updates it from a new RGB capture', async () => {
    vi.useFakeTimers();
    let now = 100, imagery = true, sequence = 1;
    vi.stubGlobal('performance', { now: () => now });
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).endsWith('/sensors')
      ? imagery ? Response.json({ video: { type: 'sensor-video', version: 1, seq: sequence, time: sequence / 10,
        rgb: { width: 640, height: sequence === 1 ? 480 : 360, jpeg: Buffer.from([255, 216, 255, 217]).toString('base64') },
        camera: { intrinsics: sequence === 1 ? [.8, 1.4, .44, .55] : [.95, 1.65, .46, .53], cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] } }, videoAgeMs: 0,
        segmentation: { state: 'disabled', message: 'Hand tracking off' } }) : new Response(null, { status: 204 })
      : init?.method === 'POST' ? Response.json({ id: `session-${++session}`, code: String(10000000 + session), addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 }));
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align();
    await vi.advanceTimersByTimeAsync(34);
    const optics = phone.povOptics(); expect(optics?.aspect).toBe(4 / 3);
    imagery = false; now += 1000; pose(phone, 2); await vi.advanceTimersByTimeAsync(34);
    expect(phone.get()).toMatchObject({ aligned: true, connected: true, tracking: 'normal' });
    expect(phone.handDebug().sensors.video).toBeUndefined(); expect(phone.povOptics()).toEqual(optics);
    expect(phone.handDebug().hands.every(hand => hand.weight === 0)).toBe(true);
    imagery = true; sequence = 2; await vi.advanceTimersByTimeAsync(34);
    expect(phone.povOptics()).toEqual({ intrinsics: [.95, 1.65, .46, .53], aspect: 16 / 9 });
    phone.stop(); await phone.align(); expect(phone.povOptics()?.aspect).toBe(16 / 9);
    phone.stop(); phone.setMode('camera'); phone.setMode('pov', HUMANOID_ID); expect(phone.povOptics()).toBeUndefined();
  });
  it('retains pairing through a transient event-stream outage and saves the captured take without replaying stale poses', async () => {
    const phone = controller(); await pair(phone); await phone.align(); phone.record();
    pose(phone, 2, [0, 0, -.1]); pose(phone, 3, [0, 0, -.2]);
    const pairing = phone.get().pairing!, stream = events(phone);
    stream.fail(); stream.fail();
    expect(phone.get()).toMatchObject({ pairing, connected: false, aligned: false, recording: false, tracking: 'waiting' });
    expect(phone.get().message).toContain('Reconnecting automatically');
    expect(phone.pose()).toBeUndefined(); expect(phone.positionDiagnostics()).toEqual({ received: null, mapped: null });
    expect(phone.handDebug().hands.every(hand => hand.weight === 0 && hand.landmarks.length === 0)).toBe(true); expect(phone.previewDue()).toBe(false);
    expect(stream.closed).toBe(false); expect(studio.get().project.clips).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === `/api/phone/${pairing.id}` && init?.method === 'DELETE')).toBe(false);
    stream.reopen();
    const expiresAt = Date.now() + 3_600_000;
    stream.send({ type: 'connection', connected: true, expiresAt }); pose(phone, 1);
    expect(phone.get()).toMatchObject({ connected: true, aligned: false, pairing: { id: pairing.id, expiresAt } });
    await phone.align(); expect(phone.get().aligned).toBe(true);
    expect(studio.get().project.clips).toHaveLength(1);
  });
  it('bounds only transport recovery and clears retry callbacks on explicit disconnect or a terminal stream', async () => {
    vi.useFakeTimers();
    const phone = controller(); await pair(phone);
    const stream = events(phone); stream.fail();
    await vi.advanceTimersByTimeAsync(3_599_999);
    expect(phone.get().pairing).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(phone.get().pairing).toBeNull(); expect(stream.closed).toBe(true);
    await pair(phone);
    const terminal = events(phone); terminal.fail(true);
    expect(phone.get().pairing).toBeNull(); expect(terminal.closed).toBe(true);
    await pair(phone);
    const interrupted = events(phone); interrupted.fail(); phone.disconnect();
    const snapshot = phone.get();
    interrupted.reopen(); interrupted.send({ type: 'connection', connected: true }); interrupted.fail();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(phone.get()).toBe(snapshot); expect(interrupted.closed).toBe(true);
  });
  it('clears the recovery deadline when the stream returns without imposing a lifetime limit', async () => {
    vi.useFakeTimers();
    const phone = controller(); await pair(phone);
    const stream = events(phone); stream.fail(); stream.reopen();
    stream.send({ type: 'connection', connected: true });
    await vi.advanceTimersByTimeAsync(3_600_001);
    expect(phone.get().pairing).not.toBeNull(); expect(phone.get().connected).toBe(true); expect(stream.closed).toBe(false);
    stream.send({ type: 'ended', reason: 'expired' });
    expect(phone.get().pairing).toBeNull(); expect(stream.closed).toBe(true);
  });
  it('refreshes code lifetime metadata without interrupting a live aligned phone', async () => {
    const phone = controller(); await pair(phone); await phone.align();
    const expiresAt = Date.now() + 3_600_000, mapped = phone.pose();
    events(phone).send({ type: 'pairing', expiresAt });
    expect(phone.get()).toMatchObject({ connected: true, aligned: true, pairing: { expiresAt } });
    expect(phone.pose()).toBe(mapped);
  });
  it('clears project-specific phone settings and in-flight state when switching scenes during recovery', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align();
    phone.setHandTracking(true); phone.setTrackedHand('Left'); phone.setTranslationScale(2);
    expect(phone.startHandCalibration('Left', .3, .65)).toBe(true);
    const stream = events(phone), oldPairing = phone.get().pairing!;
    stream.fail();
    const nextProject = makeProject(); studio.openProject(nextProject);
    expect(phone.get()).toMatchObject({ mode: 'camera', targetId: CAMERA_ID, pairing: null, connected: false, aligned: false, recording: false, elapsed: 0,
      translationScale: 5, handTracking: false, trackedHand: 'Both', handCalibration: { step: 'idle', profiles: {} }, lastTake: null });
    expect(phone.pose()).toBeUndefined(); expect(phone.pov()).toBeUndefined(); expect(phone.handDebug().hands.every(hand => hand.weight === 0 && hand.landmarks.length === 0)).toBe(true);
    expect(phone.positionDiagnostics()).toEqual({ received: null, mapped: null }); expect(stream.closed).toBe(true);
    stream.reopen(); stream.send({ type: 'settings', handTracking: true, mode: 'pov' });
    await pair(phone);
    expect(phone.get().pairing!.id).not.toBe(oldPairing.id); expect(phone.get().mode).toBe('camera'); expect(phone.get().handTracking).toBe(false);
    expect(studio.get().project.id).toBe(nextProject.id); expect(studio.get().project.clips ?? []).toEqual([]);
  });
  it('aborts stale state sends on disconnect and sends fresh state immediately for a new pairing', async () => {
    const pending: { session: string; signal: AbortSignal; resolve: () => void; value: { translationScale: number } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/state')) return new Promise<Response>(resolve => pending.push({ session: url, signal: init.signal as AbortSignal,
        resolve: () => resolve(new Response(null, { status: 204 })), value: JSON.parse(init.body as string) }));
      return url === '/api/phone/session' ? Response.json({ id: `pending-${++session}`, code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 });
    }));
    const phone = controller(); await pair(phone); phone.setTranslationScale(2);
    expect(pending).toHaveLength(1); phone.disconnect();
    expect(pending[0].signal.aborted).toBe(true);
    await pair(phone); expect(pending).toHaveLength(2);
    expect(pending[1].session).not.toBe(pending[0].session);
    phone.setTranslationScale(3); pending[0].resolve();
    await Promise.resolve(); await Promise.resolve();
    expect(pending).toHaveLength(2);
    pending[1].resolve(); await vi.waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2].value.translationScale).toBe(3); pending[2].resolve();
  });
  it('switches a paired phone between live camera and character POV and remembers both targets', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); await pair(phone); await phone.align();
    const pairing = phone.get().pairing, project = studio.get().project;
    events(phone).send({ type: 'settings', mode: 'pov', translationScale: 1.5 });
    expect(phone.get()).toMatchObject({ mode: 'pov', targetId: HUMANOID_ID, aligned: false, connected: true, translationScale: 1.5 });
    expect(phone.get().pairing).toBe(pairing);
    expect(phone.pose()).toBeUndefined(); expect(studio.get().phoneControl).toBe(false);
    expect(studio.get().project).toBe(project);
    pose(phone, 2); await phone.align(); expect(phone.pov()?.objectId).toBe(HUMANOID_ID);
    events(phone).send({ type: 'settings', mode: 'camera' });
    expect(phone.get()).toMatchObject({ mode: 'camera', targetId: CAMERA_ID, aligned: false, translationScale: 5 });
    expect(phone.pov()).toBeUndefined(); expect(phone.get().pairing).toBe(pairing);
    events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get()).toMatchObject({ mode: 'pov', targetId: HUMANOID_ID, aligned: false, translationScale: 1 });
  });
  it('treats the secondary role as Camera without losing its live target and restores it after POV', async () => {
    const phone = controller(); phone.setMode('secondary', 'side-camera'); await pair(phone); await phone.align();
    const live = phone.pose(); phone.setTranslationScale(2);
    events(phone).send({ type: 'settings', mode: 'camera' });
    expect(phone.get()).toMatchObject({ mode: 'secondary', targetId: 'side-camera', aligned: true, translationScale: 2 });
    expect(phone.pose()).toBe(live);
    events(phone).send({ type: 'settings', mode: 'pov' });
    events(phone).send({ type: 'settings', mode: 'camera' });
    expect(phone.get()).toMatchObject({ mode: 'secondary', targetId: 'side-camera', aligned: false, translationScale: 5 });
  });
  it('rejects mode changes during recording and saved-take review without changing settings or releasing ownership', async () => {
    const phone = controller(); await pair(phone); await phone.align(); phone.record();
    events(phone).send({ type: 'settings', mode: 'pov', translationScale: 1 });
    expect(phone.get()).toMatchObject({ mode: 'camera', targetId: CAMERA_ID, aligned: true, recording: true, translationScale: 5 });
    expect(phone.get().message).toContain('Stop recording');
    pose(phone, 2); pose(phone, 3); phone.stop();
    const take = phone.get().lastTake;
    events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get()).toMatchObject({ mode: 'camera', targetId: CAMERA_ID, aligned: false });
    expect(phone.get().message).toContain('Keep or retake');
    expect(phone.get().lastTake).toBe(take); expect(phone.reviewing()?.targetId).toBe(CAMERA_ID);
    phone.review('review-keep', take!.id);
    events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get().mode).toBe('pov');
  });
  it('leaves active control intact when the requested mode has no existing target', async () => {
    const phone = controller(); await pair(phone); await phone.align();
    studio.patch({ project: { ...studio.get().project, objects: studio.get().project.objects.map(object => ({ ...object, hidden: true })) } });
    const project = studio.get().project, live = phone.pose();
    events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get()).toMatchObject({ mode: 'camera', targetId: CAMERA_ID, aligned: true });
    expect(phone.get().message).toContain('Add a visible humanoid');
    expect(phone.pose()).toBe(live); expect(studio.get().project).toBe(project);
    expect(studio.get().phoneControl).toBe(true);
  });
  it('skips occupied characters and returns to an available camera when the remembered camera is unavailable', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    studio.patch({ project: { ...studio.get().project, objects: [...studio.get().project.objects,
      { ...studio.get().project.objects.find(object => object.id === HUMANOID_ID)!, id: 'other-character', name: 'Other character' }] } });
    const owner = controller(), phone = controller(); owner.setMode('pov', HUMANOID_ID); phone.setMode('secondary', 'side-camera');
    await pair(owner); await pair(phone); await owner.align(); await phone.align();
    events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get()).toMatchObject({ mode: 'pov', targetId: 'other-character', aligned: false });
    expect(owner.get().aligned).toBe(true);
    owner.stop(); owner.setMode('secondary', 'side-camera'); pose(owner, 2); await owner.align();
    events(phone).send({ type: 'settings', mode: 'camera' });
    expect(phone.get()).toMatchObject({ mode: 'camera', targetId: CAMERA_ID, aligned: false });
    expect(owner.get()).toMatchObject({ mode: 'secondary', targetId: 'side-camera', aligned: true });
  });
  it('keeps the current camera live if every character is owned and rejects switching when another phone records', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const owner = controller(), phone = controller(); owner.setMode('pov', HUMANOID_ID);
    await pair(owner); await pair(phone); await owner.align(); await phone.align();
    events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get()).toMatchObject({ mode: 'camera', aligned: true });
    expect(phone.get().message).toContain('Every character');
    owner.record(); events(phone).send({ type: 'settings', mode: 'pov' });
    expect(phone.get()).toMatchObject({ mode: 'camera', aligned: true });
    expect(phone.get().message).toContain('Stop recording');
    expect(owner.get().recording).toBe(true);
  });
  it('invalidates pending POV alignment even when a mode round trip restores the same character', async () => {
    let resolveAnchor!: (value: PovAnchor) => void;
    unregisterAnchor = registerPhonePovAnchor(() => new Promise(resolve => { resolveAnchor = resolve; }));
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone);
    const pending = phone.align();
    events(phone).send({ type: 'settings', mode: 'camera' });
    events(phone).send({ type: 'settings', mode: 'pov' });
    resolveAnchor(anchor); await pending;
    expect(phone.get()).toMatchObject({ mode: 'pov', targetId: HUMANOID_ID, aligned: false });
    expect(phone.pose()).toBeUndefined(); expect(studio.get().phoneControl).toBe(false);
  });
  it('does not create a scene camera for a remote mode request and keeps a live POV intact on failure', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align();
    studio.patch({ project: { ...studio.get().project, camera: undefined, cameras: [] } });
    const project = studio.get().project;
    events(phone).send({ type: 'settings', mode: 'camera' });
    expect(phone.get()).toMatchObject({ mode: 'pov', targetId: HUMANOID_ID, aligned: true });
    expect(phone.get().message).toContain('Add a scene camera');
    expect(studio.get().project).toBe(project); expect(phone.pov()).toBeDefined();
  });
  it('acknowledges each remote settings packet once with its complete result, including no-op and rejected changes', async () => {
    const sent: Record<string, unknown>[] = [], pending: ((response: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/state')) {
        sent.push(JSON.parse(init.body as string));
        return new Promise<Response>(resolve => pending.push(resolve));
      }
      return url === '/api/phone/session' ? Response.json({ id: 'settings-session', code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 });
    }));
    const settle = async () => {
      while (pending.length) {
        pending.shift()!(new Response(null, { status: 204 }));
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    };
    const phone = controller(); await pair(phone); await phone.align(); await settle(); sent.length = 0;
    events(phone).send({ type: 'settings', translationScale: 2, horizontalAssist: false, recordingOptions: { intervalFrames: 6, ease: 'smooth' },
      preview: { quality: 'high', fps: 30 }, handTracking: true, trackedHand: 'Right', locomotion: { stride: 1.1 },
      lens: { ...defaultCameraLens, focalLength: 70 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ translationScale: 2, horizontalAssist: false, recordingOptions: { intervalFrames: 6, ease: 'smooth' },
      preview: { quality: 'high', fps: 30 }, handTracking: true, trackedHand: 'Right', locomotion: { stride: 1.1 },
      lens: { focalLength: 70 } });
    await settle(); expect(sent).toHaveLength(1);
    for (const settings of [{ horizontalAssist: false }, { translationScale: 11 }, { locomotion: { idleThreshold: .5, jogThreshold: .3 } }]) {
      sent.length = 0;
      events(phone).send({ type: 'settings', ...settings });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ translationScale: 2, horizontalAssist: false, locomotion: { idleThreshold: .08, jogThreshold: 1.8 } });
      await settle(); expect(sent).toHaveLength(1);
    }
    phone.record(); await settle(); sent.length = 0;
    events(phone).send({ type: 'settings', horizontalAssist: true, recordingOptions: { intervalFrames: 30 }, preview: { quality: 'low' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ recording: true, horizontalAssist: false, recordingOptions: { intervalFrames: 6 }, preview: { quality: 'low' } });
    await settle(); expect(sent).toHaveLength(1);
    sent.length = 0;
    events(phone).send({ type: 'settings', preview: { fps: 60 } });
    events(phone).send({ type: 'settings', handTracking: false, preview: { quality: 'high' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ handTracking: true, preview: { quality: 'low', fps: 60 } });
    await settle(); expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ handTracking: true, preview: { quality: 'high', fps: 60 } });
  });
  it('applies partial phone settings, rebases movement and echoes the complete settings back', async () => {
    const phone = controller(); await pair(phone); await phone.align(); pose(phone, 2, [.1, 0, -.1]);
    const held = phone.pose()!;
    events(phone).send({ type: 'settings', translationScale: .8, horizontalAssist: false,
      recordingOptions: { intervalFrames: 6 }, preview: { mode: 'jpeg', quality: 'high', fps: 30 },
      handTracking: true, trackedHand: 'Right', locomotion: { stride: .9, playback: { walk: 1.2 } } });
    pose(phone, 3, [.1, 0, -.1]);
    expect(phone.pose()!.position).toEqual(held.position);
    expect(phone.get()).toMatchObject({ translationScale: .8, horizontalAssist: false, recordingOptions: { intervalFrames: 6, ease: 'linear' },
      preview: { mode: 'jpeg', quality: 'high', fps: 30 }, handTracking: true, trackedHand: 'Right',
      locomotion: { stride: .9, playback: { walk: 1.2, jog: 1, idle: 1, run: 1 } } });
    events(phone).send({ type: 'settings', recordingOptions: { ease: 'smooth' }, locomotion: { playback: { run: 1.5 } } });
    expect(phone.get()).toMatchObject({ recordingOptions: { intervalFrames: 6, ease: 'smooth' }, locomotion: { playback: { walk: 1.2, run: 1.5 } } });
    await vi.waitFor(() => {
      const states = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/state'));
      const value = JSON.parse(states.at(-1)![1]!.body as string);
      expect(phoneStateSchema.safeParse(value).success).toBe(true);
      expect(value).toMatchObject({ horizontalAssist: false, trackedHand: 'Right', recordingOptions: { intervalFrames: 6, ease: 'smooth' },
        preview: { mode: 'jpeg', quality: 'high', fps: 30 }, locomotion: { playback: { run: 1.5 } } });
    });
  });
  it('locks capture settings during recording while allowing preview changes and rejects invalid merged walking ranges', async () => {
    const phone = controller(); await pair(phone); await phone.align();
    events(phone).send({ type: 'settings', recordingOptions: { intervalFrames: 3, ease: 'ease-out' } });
    phone.record(); expect(phone.get().recording).toBe(true);
    events(phone).send({ type: 'settings', translationScale: 10, horizontalAssist: false, handTracking: true, trackedHand: 'Right',
      recordingOptions: { intervalFrames: 30, ease: 'smooth' }, locomotion: { stride: 1.2 }, preview: { quality: 'low', fps: 30 } });
    expect(phone.get()).toMatchObject({ translationScale: 5, horizontalAssist: true, handTracking: false, trackedHand: 'Both',
      recordingOptions: { intervalFrames: 3, ease: 'ease-out' }, locomotion: { stride: .85 }, preview: { quality: 'low', fps: 30 } });
    for (let seq = 2; seq <= 5; seq++) pose(phone, seq, [0, 0, -seq / 10]);
    phone.stop();
    const cameraTrack = studio.get().project.clips![0].tracks.find(track => track.channel === 'position')!;
    expect(cameraTrack.keys.every(key => key.ease === 'ease-out')).toBe(true);
    expect(cameraTrack.keys).toHaveLength(5);
    events(phone).send({ type: 'settings', locomotion: { idleThreshold: .5, jogThreshold: .3 } });
    expect(phone.get().locomotion.idleThreshold).toBe(.08);
    events(phone).send({ type: 'settings', preview: { quality: 'high', unknown: true } });
    expect(phone.get().preview.quality).toBe('low');
  });
  it('routes only the free left hand to arm control when the detector reports both hands', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align(); phone.setHandTracking(true); phone.setTrackedHand('Left');
    const driven: string[][] = [];
    const unregister = registerPhoneHandPose((_id, value, targets) => { driven.push(targets.map(target => target.side)); return value.joints!; });
    try {
      events(phone).send({ type: 'hands', version: 1, seq: 1, time: .1, status: 'tracking', intrinsics: [1, 1, .5, .5],
        cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: ['Left', 'Right'].map(side => ({
          side, confidence: .95, landmarks: Array.from({ length: 21 }, () => [.4, .5, 0]),
        })) });
      pose(phone, 2);
      expect(driven).toEqual([['Left']]);
      expect(phone.handDebug().hands[1]).toMatchObject({ side: 'Right', phase: 'resting', weight: 0, landmarks: [] });
    } finally { unregister(); }
  });
  it('drives both arms independently by default and accepts the two-hand setting from the phone', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align(); phone.setHandTracking(true);
    expect(phone.get().trackedHand).toBe('Both');
    phone.setTrackedHand('Left'); events(phone).send({ type: 'settings', trackedHand: 'Both' });
    expect(phone.get().trackedHand).toBe('Both');
    const driven: string[][] = [];
    const unregister = registerPhoneHandPose((_id, value, targets) => { driven.push(targets.map(target => target.side)); return value.joints!; });
    try {
      events(phone).send({ type: 'hands', version: 1, seq: 1, time: .1, status: 'tracking', intrinsics: [1, 1, .5, .5],
        cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: ['Left', 'Right'].map((side, index) => ({
          side, confidence: .95, landmarks: Array.from({ length: 21 }, () => [.3 + index * .4, .3 + index * .3, 0]),
        })) });
      pose(phone, 2);
      expect(driven).toEqual([['Left', 'Right']]);
      const targets = phone.handDebug().hands;
      expect(targets.every(hand => hand.weight > 0 && hand.phase === 'visible')).toBe(true);
      expect(targets[0].target[0]).toBeLessThan(targets[1].target[0]);
      expect(targets[0].target[1]).toBeGreaterThan(targets[1].target[1]);
      phone.record(); expect(phone.get().recording).toBe(true);
      expect(phone.setTrackedHand('Left')).toBe(false);
      events(phone).send({ type: 'settings', trackedHand: 'Right' });
      expect(phone.get().trackedHand).toBe('Both');
    } finally { unregister(); }
  });
  it('calibrates physical hands separately without leaving two-hand tracking', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align(); phone.setHandTracking(true);
    let seq = 1;
    const hold = (leftSpan: number, rightSpan: number) => {
      for (let index = 0; index < 12; index++) {
        seq++; pose(phone, seq);
        events(phone).send({ type: 'hands', version: 1, seq, time: seq / 10, status: 'tracking', intrinsics: [1, 1, .5, .5],
          cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: ['Left', 'Right'].map((side, handIndex) => {
            const x = handIndex === 0 ? .35 : .65, span = handIndex === 0 ? leftSpan : rightSpan;
            const landmarks = Array.from({ length: 21 }, () => [x, .5, 0]);
            landmarks[5] = [x + span / 2, .5, 0]; landmarks[17] = [x - span / 2, .5, 0];
            for (const tip of [8, 12, 16, 20]) { landmarks[tip - 2] = [x, .45, 0]; landmarks[tip] = [x, .3, 0]; }
            return { side, confidence: .95, landmarks };
          }) });
      }
    };
    expect(phone.startHandCalibration('Both' as 'Left', .3, .65)).toBe(false);
    expect(phone.startHandCalibration('Left', .3, .65)).toBe(true);
    expect(phone.get()).toMatchObject({ trackedHand: 'Both', handCalibration: { side: 'Left', step: 'rest' } });
    hold(.16, .12); expect(phone.get().handCalibration.step).toBe('reach');
    hold(.08, .12); expect(phone.get().handCalibration.step).toBe('test');
    expect(phone.saveHandCalibration()).toBe(true);
    const leftProfile = phone.get().handCalibration.profiles.Left;
    expect(phone.startHandCalibration('Right', .25, .6)).toBe(true);
    hold(.16, .12); expect(phone.get().handCalibration.step).toBe('reach');
    hold(.16, .06); expect(phone.get().handCalibration.step).toBe('test');
    expect(phone.saveHandCalibration()).toBe(true);
    expect(phone.get().trackedHand).toBe('Both');
    expect(phone.get().handCalibration.profiles).toMatchObject({ Left: leftProfile, Right: { restDistance: .25, reachDistance: .6 } });
    hold(.16, .12);
    expect(phone.handDebug().hands.every(hand => hand.weight > 0)).toBe(true);
  });
  it('clears old hand targets on selection, binds calibration to the selected hand and locks selection in a take', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(), other = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align(); phone.setHandTracking(true);
    const report = (seq: number) => {
      events(phone).send({ type: 'hands', version: 1, seq, time: seq / 10, status: 'tracking', intrinsics: [1, 1, .5, .5],
        cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: ['Left', 'Right'].map(side => ({
          side, confidence: .95, landmarks: Array.from({ length: 21 }, () => [.4, .5, 0]),
        })) });
      pose(phone, seq + 1);
    };
    report(1); expect(phone.handDebug().hands[0].weight).toBeGreaterThan(0);
    expect(phone.setTrackedHand('Right')).toBe(true);
    expect(phone.handDebug().hands.every(hand => hand.weight === 0)).toBe(true);
    expect(other.get().trackedHand).toBe('Both');
    report(2); expect(phone.handDebug().hands[0]).toMatchObject({ phase: 'resting', weight: 0 });
    expect(phone.handDebug().hands[1].weight).toBeGreaterThan(0);
    expect(phone.startHandCalibration('Left', .3, .65)).toBe(true);
    expect(phone.get()).toMatchObject({ trackedHand: 'Left', handCalibration: { side: 'Left', step: 'rest' } });
    expect(phone.setTrackedHand('Right')).toBe(true);
    expect(phone.get().handCalibration.step).toBe('idle');
    expect(phone.setTrackedHand('Neither' as 'Left')).toBe(false);
    report(3); phone.record(); expect(phone.get().recording).toBe(true);
    expect(phone.setTrackedHand('Left')).toBe(false);
    expect(phone.startHandCalibration('Left', .3, .65)).toBe(false);
    expect(phone.get().trackedHand).toBe('Right');
    phone.pause(); expect(phone.setTrackedHand('Left')).toBe(false);
  });
  it('enables assistance per phone, changes it without a pose jump, and locks it during recording', async () => {
    const phone = controller(), other = controller(); await pair(phone); await phone.align();
    expect(phone.get().horizontalAssist).toBe(true);
    const sendTurn = (seq: number, yaw: number, pitch: number) => events(phone).send({ type: 'pose', version: 1, seq, time: seq / 10, tracking: 'normal', position: [0, 0, 0],
      quaternion: new Quaternion().setFromEuler(new Euler(pitch * Math.PI / 180, yaw * Math.PI / 180, 0, 'YXZ')).toArray() });
    sendTurn(2, 20, 4);
    expect(gazeAngles(new Quaternion(...phone.pose()!.quaternion)).pitch).toBeCloseTo(0);
    const held = phone.pose()!;
    expect(phone.setHorizontalAssist(false)).toBe(true);
    sendTurn(3, 20, 4);
    expect(new Quaternion(...phone.pose()!.quaternion).angleTo(new Quaternion(...held.quaternion))).toBeLessThan(1e-7);
    expect(phone.get().horizontalAssist).toBe(false); expect(other.get().horizontalAssist).toBe(true);
    sendTurn(4, 25, 6);
    expect(Math.abs(gazeAngles(new Quaternion(...phone.pose()!.quaternion)).pitch)).toBeGreaterThan(.01);
    phone.record();
    expect(phone.setHorizontalAssist(true)).toBe(false);
    expect(phone.get().horizontalAssist).toBe(false);
  });
  it.each(['review-keep', 'review-retake'] as const)('reserves a saved camera target through paused and playing review until %s', async releaseAction => {
    const owner = controller(), waiting = controller();
    await pair(owner); await pair(waiting); await owner.align(); owner.record();
    pose(owner, 2, [0, 0, -.1]); pose(owner, 3, [0, 0, -.2]); owner.stop();
    const clip = studio.get().project.clips![0];
    expect(owner.reviewing()?.targetId).toBe(CAMERA_ID);
    await waiting.align();
    expect(waiting.get().aligned).toBe(false);
    expect(waiting.get().message).toContain('reviewing its take');
    expect(waiting.setLens({ ...defaultCameraLens, focalLength: 70 })).toBe(false);
    expect(owner.review('review-play', clip.id)).toBe(true);
    await waiting.align(); pose(waiting, 2, [10, 0, 0]);
    expect(waiting.pose()).toBeUndefined();
    expect(owner.review('review-pause', clip.id)).toBe(true);
    expect(owner.review(releaseAction, clip.id)).toBe(true);
    await waiting.align();
    expect(waiting.get().aligned).toBe(true);
    expect(waiting.setLens({ ...defaultCameraLens, focalLength: 70 })).toBe(true);
    expect(studio.get().project.clips?.some(value => value.id === clip.id)).toBe(releaseAction === 'review-keep');
  });
  it('reserves the target on automatic recording completion and releases it on disconnect', async () => {
    const owner = controller(), waiting = controller();
    await pair(owner); await pair(waiting); await owner.align(); owner.record();
    for (let seq = 2; seq <= 51; seq++) pose(owner, seq, [0, 0, -seq / 100]);
    expect(owner.get().recording).toBe(false);
    expect(owner.get().lastTake?.duration).toBe(5);
    pose(waiting, 2); await waiting.align();
    expect(waiting.get().aligned).toBe(false);
    owner.disconnect(); await waiting.align();
    expect(waiting.get().aligned).toBe(true);
  });
  it('reserves a character during POV review and allows a different target to remain live', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const owner = controller(), waiting = controller(), independent = controller();
    owner.setMode('pov', HUMANOID_ID); waiting.setMode('pov', HUMANOID_ID); independent.setMode('secondary', 'side-camera');
    await pair(owner); await pair(waiting); await pair(independent); await owner.align(); owner.record();
    pose(owner, 2, [0, 0, -.1]); pose(owner, 3, [0, 0, -.2]); owner.stop();
    await waiting.align(); await independent.align();
    expect(waiting.get().aligned).toBe(false);
    expect(independent.get().aligned).toBe(true);
    expect(owner.review('review-play', owner.get().lastTake!.id)).toBe(true);
    expect(owner.setMode('secondary', 'side-camera')).toBe(true);
    await waiting.align(); expect(waiting.get().aligned).toBe(true);
  });
  it('keeps another phone’s review playing when an idle or different-target phone disconnects', async () => {
    const owner = controller(), idle = controller(), independent = controller();
    independent.setMode('secondary', 'side-camera');
    await pair(owner); await pair(idle); await pair(independent); await owner.align(); owner.record();
    pose(owner, 2); pose(owner, 3); owner.stop();
    const clip = owner.get().lastTake!;
    await independent.align();
    expect(owner.review('review-play', clip.id)).toBe(true);
    idle.disconnect(); expect(owner.get().reviewPlaying).toBe(true);
    independent.disconnect(); expect(owner.get().reviewPlaying).toBe(true);
    expect(studio.get().playing).toBe(true);
  });
  it('rechecks ownership when a pending alignment resumes after another phone saves a take', async () => {
    let releasePending!: () => void, calls = 0;
    const unregister = registerCameraNavigation(() => ++calls === 1 ? new Promise<void>(resolve => { releasePending = resolve; }) : Promise.resolve());
    try {
      const owner = controller(), pending = controller(); await pair(owner); await pair(pending);
      const aligning = pending.align(); await owner.align(); owner.record();
      pose(owner, 2); pose(owner, 3); owner.stop();
      releasePending(); await aligning;
      expect(owner.reviewing()?.targetId).toBe(CAMERA_ID);
      expect(pending.get().aligned).toBe(false);
      expect(pending.get().message).toContain('reviewing its take');
    } finally { unregister(); }
  });
  it('coalesces state while the network is slow and sends only the latest settings afterward', async () => {
    const pending: (() => void)[] = [], sent: { translationScale: number }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/state')) {
        sent.push(JSON.parse(init.body as string));
        return new Promise<Response>(resolve => pending.push(() => resolve(new Response(null, { status: 204 }))));
      }
      return url === '/api/phone/session' ? Response.json({ id: 'slow-session', code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 });
    }));
    const phone = controller(); await pair(phone);
    for (let gain = .5; gain <= 10; gain += .5) phone.setTranslationScale(gain);
    expect(sent).toHaveLength(1);
    pending.shift()!();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].translationScale).toBe(10);
    pending.shift()!();
    await Promise.resolve(); await Promise.resolve();
  });
  it('preserves each correlated mode result ahead of newer progress when state delivery is slow', async () => {
    const pending: (() => void)[] = [], sent: { mode: string; modeRequestId?: string; recording: boolean; translationScale: number; message: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/state')) {
        sent.push(JSON.parse(init.body as string));
        return new Promise<Response>(resolve => pending.push(() => resolve(new Response(null, { status: 204 }))));
      }
      return url === '/api/phone/session' ? Response.json({ id: 'mode-session', code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 });
    }));
    const first = '13a17e1f-29c5-433a-a63a-02fd7ef4fd01', second = '13a17e1f-29c5-433a-a63a-02fd7ef4fd02', rejected = '13a17e1f-29c5-433a-a63a-02fd7ef4fd03';
    const phone = controller(); await pair(phone); await phone.align();
    events(phone).send({ type: 'settings', mode: 'pov', modeRequestId: first });
    phone.setTranslationScale(3);
    events(phone).send({ type: 'settings', mode: 'camera', modeRequestId: second });
    await phone.align(); phone.record();
    events(phone).send({ type: 'settings', mode: 'pov', modeRequestId: rejected });
    phone.setLens(defaultCameraLens);
    expect(phone.get()).toMatchObject({ mode: 'camera', recording: true });
    expect(sent).toHaveLength(1);
    for (let count = 2; count <= 5; count++) {
      pending.shift()!();
      await vi.waitFor(() => expect(sent).toHaveLength(count));
    }
    expect(sent[1]).toMatchObject({ mode: 'pov', modeRequestId: first, recording: false, translationScale: 1 });
    expect(sent[2]).toMatchObject({ mode: 'camera', modeRequestId: second, recording: false, translationScale: 5 });
    expect(sent[3]).toMatchObject({ mode: 'camera', modeRequestId: rejected, recording: true });
    expect(sent[3].message).toContain('Stop recording before switching');
    expect(sent[4]).toMatchObject({ mode: 'camera', recording: true });
    expect(sent[4]).not.toHaveProperty('modeRequestId');
    pending.shift()!();
  });
  it('clears queued mode acknowledgments when the phone pairing ends', async () => {
    const pending: { resolve: () => void; signal: AbortSignal }[] = [], sent: { modeRequestId?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/state')) {
        sent.push(JSON.parse(init.body as string));
        return new Promise<Response>(resolve => pending.push({ resolve: () => resolve(new Response(null, { status: 204 })), signal: init.signal as AbortSignal }));
      }
      return url === '/api/phone/session' ? Response.json({ id: `mode-session-${++session}`, code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
        : new Response(null, { status: 204 });
    }));
    const phone = controller(); await pair(phone);
    events(phone).send({ type: 'settings', mode: 'pov', modeRequestId: '13a17e1f-29c5-433a-a63a-02fd7ef4fd01' });
    phone.disconnect(); await pair(phone);
    expect(pending[0].signal.aborted).toBe(true);
    pending[0].resolve();
    await Promise.resolve(); await Promise.resolve();
    expect(sent).toHaveLength(2);
    expect(sent.every(value => value.modeRequestId === undefined)).toBe(true);
    pending[1].resolve();
  });
  it('persists lens settings on the selected camera and freezes captured settings during a real take', async () => {
    const secondary = controller(); secondary.setMode('secondary', 'side-camera');
    await pair(secondary); await secondary.align();
    const lens = { focalLength: 70, aperture: 1.4, exposure: 1, focusDistance: .5 };
    events(secondary).send({ type: 'settings', lens });
    expect(secondary.get().lensAvailable).toBe(true);
    expect(secondary.get().lens).toEqual(lens);
    expect(studio.get().project.cameras?.find(camera => camera.id === 'side-camera')?.lens).toEqual(lens);
    expect(studio.get().project.camera?.lens).toBeUndefined();
    secondary.setTranslationScale(.5); secondary.record();
    expect(secondary.setLens(defaultCameraLens)).toBe(false);
    pose(secondary, 2, [0, 0, -.1]); pose(secondary, 3, [0, 0, -.2]); secondary.stop();
    const clip = studio.get().project.clips![0];
    expect(clip.lens).toEqual(lens);
    expect(secondary.get().lastTake).toMatchObject({ id: clip.id, duration: clip.duration, lens, mode: 'camera', translationScale: .5 });
    expect(secondary.setLens(defaultCameraLens)).toBe(false);
    secondary.review('review-keep', clip.id);
    expect(secondary.get().lastTake).toBeNull();
    expect(secondary.setLens(defaultCameraLens)).toBe(true);
    expect(studio.get().project.clips![0].lens).toEqual(lens);
  });
  it('reviews the actual saved clip and retakes only the matching unmodified take with undo', async () => {
    const phone = controller(); await pair(phone); await phone.align(); phone.record();
    pose(phone, 2, [0, 0, -.1]); pose(phone, 3, [0, 0, -.2]); phone.stop();
    const clip = studio.get().project.clips![0], snapshot = structuredClone(studio.get().project);
    expect(phone.review('review-play', 'wrong-take')).toBe(false);
    expect(phone.review('review-seek', clip.id, clip.duration / 2)).toBe(true);
    expect(studio.get().time).toBeCloseTo(clip.start + clip.duration / 2);
    expect(phone.get().reviewTime).toBeCloseTo(clip.duration / 2);
    expect(phone.review('review-play', clip.id)).toBe(true);
    studio.tick(.05);
    expect(phone.get().reviewPlaying).toBe(true);
    expect(phone.get().reviewTime).toBeGreaterThan(clip.duration / 2);
    expect(phone.review('review-pause', clip.id)).toBe(true);
    expect(phone.get().reviewPlaying).toBe(false);
    expect(phone.review('review-retake', clip.id)).toBe(true);
    expect(studio.get().project.clips).toEqual([]);
    expect(phone.get().lastTake).toBeNull();
    expect(studio.get().loop).toBe(true);
    studio.undo(); expect(studio.get().project).toEqual(snapshot);
  });
  it('does not let a stale review delete an edited take or expose lens controls in POV', async () => {
    const phone = controller(); await pair(phone); await phone.align(); phone.record();
    pose(phone, 2); pose(phone, 3); phone.stop();
    const clip = studio.get().project.clips![0];
    studio.transformClip(clip.id, 1, clip.duration);
    expect(phone.get().lastTake).toBeNull();
    expect(phone.review('review-retake', clip.id)).toBe(false);
    expect(studio.get().project.clips![0].start).toBe(1);
    phone.setMode('pov', HUMANOID_ID);
    expect(phone.get().lensAvailable).toBe(false);
    expect(phone.setLens(defaultCameraLens)).toBe(false);
  });
  it('reports a camera creation failure without an unhandled alignment rejection', async () => {
    const main = controller();
    const unregister = registerCameraNavigation(async () => { throw new Error('A scene supports up to 16 cameras.'); });
    try {
      await pair(main);
      await expect(main.align()).resolves.toBeUndefined();
      expect(main.get().aligned).toBe(false);
      expect(main.get().message).toContain('up to 16 cameras');
    } finally { unregister(); }
  });
  it('requires an explicit camera target for the secondary role', async () => {
    const secondary = controller(); secondary.setMode('secondary');
    expect(secondary.setMode('secondary', CAMERA_ID)).toBe(false);
    await pair(secondary); await secondary.align();
    expect(secondary.get().targetId).toBeNull(); expect(secondary.get().aligned).toBe(false);
    expect(secondary.get().message).toContain('Select an additional scene camera');
  });
  it('moves separate cameras independently and retains live control when one phone stops', async () => {
    const main = controller(), secondary = controller();
    secondary.setMode('secondary', 'side-camera');
    await pair(main); await pair(secondary);
    await main.align(); await secondary.align();
    pose(main, 2, [1, 0, 0]); pose(secondary, 2, [0, 0, -1]);
    expect(main.pose()!.position).toEqual([5, 2, 5]);
    expect(secondary.pose()!.position).toEqual([5, 2, -5]);
    secondary.pause(); pose(secondary, 3, [0, 0, -2]);
    expect(secondary.pose()!.position).toEqual([5, 2, -5]);
    secondary.stop();
    expect(main.get().aligned).toBe(true); expect(studio.get().phoneControl).toBe(true);
    main.stop(); expect(studio.get().phoneControl).toBe(false);
  });
  it('pairs a POV phone beside a secondary camera and rejects a second phone on the same character', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const pov = controller(), duplicate = controller(), secondary = controller();
    pov.setMode('pov', HUMANOID_ID); duplicate.setMode('pov', HUMANOID_ID); secondary.setMode('secondary', 'side-camera');
    await pair(pov); await pair(duplicate); await pair(secondary);
    await pov.align(); await secondary.align(); await duplicate.align();
    expect(pov.pov()!.objectId).toBe(HUMANOID_ID); expect(secondary.get().aligned).toBe(true);
    expect(duplicate.get().aligned).toBe(false); expect(duplicate.get().message).toContain('already controls this target');
    pov.stop(); await duplicate.align(); expect(duplicate.get().aligned).toBe(true);
  });
  it('records a selected secondary camera and refuses simultaneous recording', async () => {
    const main = controller(), secondary = controller();
    secondary.setMode('secondary', 'side-camera');
    await pair(main); await pair(secondary); await main.align(); await secondary.align();
    secondary.record(); main.record();
    expect(main.get().recording).toBe(false); expect(main.get().message).toContain('Another phone is recording');
    pose(secondary, 2, [0, 0, -.1]); pose(secondary, 3, [0, 0, -.2]); secondary.stop();
    const project = studio.get().project, clip = project.clips![0];
    expect(clip.objectId).toBe('side-camera'); expect(clip.tracks.every(track => track.objectId === 'side-camera')).toBe(true);
    expect(sample(project, 'model', 'position', clip.duration, 'side-camera')).toEqual([5, 2, -1]);
    expect(project.camera!.position).toEqual([0, 2, 5]); expect(main.get().aligned).toBe(true); expect(studio.get().phoneControl).toBe(true);
  });
  it('renewing or losing one phone does not interrupt another', async () => {
    const main = controller(), secondary = controller(); secondary.setMode('secondary', 'side-camera');
    await pair(main); await pair(secondary); await main.align(); await secondary.align();
    const original = main.get().pairing!.id, other = secondary.get().pairing!.id;
    await main.pair();
    expect(main.get().pairing!.id).not.toBe(original); expect(secondary.get().pairing!.id).toBe(other);
    expect(secondary.get().aligned).toBe(true); expect(studio.get().phoneControl).toBe(true);
    events(main).send({ type: 'connection', connected: true }); pose(main); await main.align();
    pose(main, 2, [0, 0, 0], 'limited');
    expect(main.get().aligned).toBe(false); expect(secondary.get().aligned).toBe(true); expect(studio.get().phoneControl).toBe(true);
  });
  it('cancels pending calibration and disconnects sessions when another project opens', async () => {
    let resolveAnchor!: (value: PovAnchor) => void;
    unregisterAnchor = registerPhonePovAnchor(() => new Promise(resolve => { resolveAnchor = resolve; }));
    const pov = controller(), camera = controller(); pov.setMode('pov', HUMANOID_ID);
    await pair(pov); await pair(camera); await camera.align();
    const calibrating = pov.align(); studio.openProject(makeProject()); resolveAnchor(anchor); await calibrating;
    expect(pov.get().aligned).toBe(false); expect(camera.get().aligned).toBe(false);
    expect(pov.get().pairing).toBeNull(); expect(camera.get().pairing).toBeNull(); expect(studio.get().phoneControl).toBe(false);
  });
  it('publishes stable snapshots and bounds the phone list', () => {
    const initial = phoneMappings.get(), listener = vi.fn(), unsubscribe = phoneMappings.subscribe(listener);
    expect(phoneMappings.get()).toBe(initial);
    const added = phoneMappings.add('Camera operator')!;
    expect(phoneMappings.get()).not.toBe(initial); expect(phoneMappings.get().at(-1)!.name).toBe('Camera operator');
    const snapshot = phoneMappings.get(); added.controller.setMode('secondary', 'side-camera');
    expect(phoneMappings.get()).not.toBe(snapshot); expect(listener).toHaveBeenCalledTimes(2);
    for (let index = phoneMappings.get().length; index < 8; index++) phoneMappings.add();
    expect(phoneMappings.add()).toBeNull(); expect(phoneMappings.remove(added.id)).toBe(true);
    expect(phoneMappings.get().some(mapping => mapping.id === added.id)).toBe(false); unsubscribe();
  });
  it('reuses an available default name after a middle phone is removed', () => {
    const second = phoneMappings.add()!, third = phoneMappings.add()!;
    phoneMappings.remove(second.id);
    const replacement = phoneMappings.add()!;
    expect(replacement.name).toBe(second.name); expect(replacement.name).not.toBe(third.name);
    const names = phoneMappings.get().map(mapping => mapping.name); expect(new Set(names).size).toBe(names.length);
  });
  it('keeps the camera-to-eye hand frame across selection and resets, including reduced head response', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align();
    let targets: import('../src/core/phoneHands').HandSnapshot[] = [];
    const unregister = registerPhoneHandPose((_id, performance, hands) => { targets = hands; return performance.joints!; });
    const look = (seq: number, pitch: number, response = 1) => events(phone).send({ type: 'pose', version: 1, seq, time: seq / 10,
      tracking: 'normal', position: [0, 0, 0], quaternion: new Quaternion().setFromEuler(new Euler(pitch * response, 0, 0)).toArray(),
      rawQuaternion: new Quaternion().setFromEuler(new Euler(pitch, 0, 0)).toArray() });
    const detect = (seq: number, pitch: number) => events(phone).send({ type: 'hands', version: 1, seq, time: seq / 10,
      status: 'tracking', cameraPosition: [0, 0, 0], cameraQuaternion: new Quaternion().setFromEuler(new Euler(pitch, 0, 0)).toArray(),
      intrinsics: [1, 1, .5, .5], hands: [{ side: 'Left', confidence: .95, landmarks: Array.from({ length: 21 }, () => [.5, .5, 0]) }] });
    try {
      look(2, -.8); phone.setHandTracking(true); look(3, -.8); detect(3, -.8); look(4, -.8);
      expect(targets[0].target[1]).toBeLessThan(1.45);
      phone.setHandTracking(false); look(5, .7); phone.setHandTracking(true); look(6, .7); detect(6, .7); look(7, .7);
      expect(targets[0].target[1]).toBeGreaterThan(1.95);
      phone.setTrackedHand('Right'); phone.setTrackedHand('Left'); detect(7, .7); look(8, .7);
      expect(targets[0].target[1]).toBeGreaterThan(1.95);
      phone.setHandTracking(false); look(9, -.6, 0); phone.setHandTracking(true); look(10, -.6, 0); detect(10, -.6); look(11, -.6, 0);
      // A camera-centered wrist stays centered in the avatar's level eyes when head response holds that gaze.
      expect(targets[0].target[1]).toBeCloseTo(phone.pov()!.view.position[1]);
      expect(phone.pov()!.position).toEqual(anchor.position);
    } finally { unregister(); }
  });
  it('keeps a tripod body reference separate from camera movement and locks its calibration during a take', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone);
    expect(phone.get()).toMatchObject({ handMount: 'head', handCameraOffset: [0, 0, 0], handCameraYaw: 0 });
    expect(phone.setHandMount('tripod')).toBe(true);
    expect(phone.setHandCameraOffset([.1, -.1, .8])).toBe(true); expect(phone.setHandCameraYaw(Math.PI)).toBe(true);
    phone.setHandTracking(true); await phone.align();
    const starting = structuredClone(phone.pov()!);
    let targets: import('../src/core/phoneHands').HandSnapshot[] = [];
    const unregister = registerPhoneHandPose((_id, performance, hands) => { targets = hands; return performance.joints!; });
    try {
      const palm: Vec3[] = [[0, 0, 0], [-.03, -.02, 0], [-.06, -.04, 0], [-.09, -.06, 0], [-.12, -.08, 0],
        [-.05, -.08, 0], [-.05, -.13, 0], [-.05, -.18, 0], [-.05, -.22, 0],
        [0, -.09, 0], [0, -.15, 0], [0, -.2, 0], [0, -.24, 0],
        [.04, -.08, 0], [.04, -.13, 0], [.04, -.18, 0], [.04, -.22, 0],
        [.07, -.06, 0], [.07, -.1, 0], [.07, -.14, 0], [.07, -.18, 0]];
      events(phone).send({ type: 'hands', version: 1, seq: 1, time: .1, status: 'tracking', intrinsics: [1, 1, .5, .5],
        cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1], hands: ['Left', 'Right'].map((side, index) => ({
          side, confidence: .95, depth: .4, landmarks: palm.map(point => [point[0] + .4 + index * .2, point[1] + .6, point[2]]),
        })) });
      pose(phone, 2); expect(targets).toHaveLength(2);
      const first = targets.map(target => [...target.target]);
      expect(first[0][1]).toBeCloseTo(1.56, 2); expect(first[0][2]).toBeCloseTo(.4, 2);
      events(phone).send({ type: 'pose', version: 1, seq: 3, time: .3, tracking: 'normal', position: [.4, .3, -.2],
        quaternion: new Quaternion().setFromEuler(new Euler(.4, .7, 0)).toArray() });
      expect(phone.pov()!.position).toEqual(starting.position); expect(phone.pov()!.view.quaternion).toEqual(starting.view.quaternion);
      for (let index = 0; index < targets.length; index++) targets[index].target.forEach((value, axis) => expect(value).toBeCloseTo(first[index][axis], 5));
      phone.record(); expect(phone.get().recording).toBe(true);
      expect(phone.setHandMount('head')).toBe(false); expect(phone.setHandCameraOffset([0, 0, 0])).toBe(false); expect(phone.setHandCameraYaw(0)).toBe(false);
      events(phone).send({ type: 'settings', handMount: 'head', handCameraOffset: [0, 0, 0], handCameraYaw: 0 });
      expect(phone.get()).toMatchObject({ handMount: 'tripod', handCameraOffset: [.1, -.1, .8], handCameraYaw: Math.PI, aligned: true, recording: true });
    } finally { unregister(); }
  });
  it('requires a new alignment after hand reference changes, including an alignment already awaiting a body anchor', async () => {
    unregisterAnchor = registerPhonePovAnchor(async () => anchor);
    const phone = controller(); phone.setMode('pov', HUMANOID_ID); await pair(phone); await phone.align();
    events(phone).send({ type: 'settings', handMount: 'tripod', handCameraOffset: [0, -.2, .8], handCameraYaw: Math.PI });
    expect(phone.get()).toMatchObject({ aligned: false, connected: true, handMount: 'tripod', handCameraOffset: [0, -.2, .8] });
    expect(phone.pov()).toBeUndefined(); expect(studio.get().phoneControl).toBe(false);
    unregisterAnchor(); let resolve!: (value: PovAnchor) => void;
    unregisterAnchor = registerPhonePovAnchor(() => new Promise(done => { resolve = done; }));
    const pending = phone.align(); phone.setHandCameraOffset([0, -.1, .8]); resolve(anchor); await pending;
    expect(phone.get().aligned).toBe(false);
    expect(phone.setHandCameraOffset([0, 4, 0])).toBe(false); expect(phone.setHandCameraYaw(Infinity)).toBe(false);
  });
});
