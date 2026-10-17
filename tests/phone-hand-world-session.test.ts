import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import type { HandSnapshot, PhoneHands } from '../src/core/phoneHands';
import { HUMANOID_ID, makeProject, type Vec3 } from '../src/core/project';
import { studio } from '../src/core/store';
import { createPhoneCamera, registerPhoneHandPose, registerPhonePovAnchor, type PhoneCameraController } from '../src/scene/phoneCamera';
import { reachHandPacket } from './fixtures/reachHands';

class HandWorldEvents {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = new Map<string, HandWorldEvents>();
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  readyState = HandWorldEvents.OPEN;
  constructor(public url: string) { HandWorldEvents.instances.set(url, this); }
  close() { this.readyState = HandWorldEvents.CLOSED; }
  send(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
}

type Camera = { position: Vec3; pitch: number; rawPitch?: number };
const origin: Camera = { position: [0, 0, 0], pitch: 0 };
const localWrist: Vec3 = [-.1, -.08, -.5];
const offsets = reachHandPacket(0, 0).hands[0].worldLandmarks!
  .map(([x, y, z]) => new Vector3(x, -y, -z));
const rotation = (camera: Camera) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), camera.pitch * Math.PI / 180);
let phone: PhoneCameraController | undefined, stream: HandWorldEvents, seq = 0, now = 5000;
let ikHand: HandSnapshot | undefined;
const unregister: (() => void)[] = [];

/** Project a real camera-space or world-space hand, including matching capture-time ARKit depth. */
function handPacket(camera: Camera, wrist: Vec3, space: 'camera' | 'world', captureTime: number): PhoneHands {
  const inverse = rotation(camera).invert();
  const local = new Vector3(...wrist);
  if (space === 'world') local.sub(new Vector3(...camera.position)).applyQuaternion(inverse);
  const geometry = offsets.map(point => space === 'world' ? point.clone().applyQuaternion(inverse) : point.clone());
  const packet = reachHandPacket(seq, captureTime);
  packet.cameraPosition = [...camera.position]; packet.cameraQuaternion = rotation(camera).toArray();
  packet.hands[0] = { side: 'Left', confidence: .95, depth: -local.z, depthQuality: { support: 20, spread: .005 },
    landmarks: geometry.map(offset => {
      const point = local.clone().add(offset);
      return [.5 + point.x / -point.z, .5 - point.y / -point.z, -offset.z] as Vec3;
    }), worldLandmarks: geometry.map(point => [point.x, -point.y, -point.z] as Vec3) };
  return packet;
}

function frames(count: number, camera = origin, options: {
  wrist?: Vec3; space?: 'camera' | 'world'; hands?: boolean; captureCamera?: Camera; latency?: number;
} = {}) {
  for (let frame = 0; frame < count; frame++) {
    const time = ++seq / 30; now = 5000 + time * 1000;
    stream.send({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: camera.position, quaternion: rotation(camera).toArray(),
      ...(camera.rawPitch !== undefined ? { rawQuaternion: rotation({ ...camera, pitch: camera.rawPitch }).toArray() } : {}) });
    if (options.hands !== false) stream.send(handPacket(options.captureCamera ?? { ...camera, pitch: camera.rawPitch ?? camera.pitch }, options.wrist ?? localWrist,
      options.space ?? 'camera', time - (options.latency ?? 0)));
    phone!.handDebug();
  }
}

function observedHand() {
  const hand = phone!.handDebug().hands.find(value => value.side === 'Left')!;
  expect(hand.phase).toBe('visible'); expect(hand.depthSource).toBe('sensor');
  expect(hand.weight).toBeGreaterThan(.95);
  expect(ikHand?.active).toBe(true);
  expect(new Vector3(...ikHand!.target).distanceTo(new Vector3(...hand.target))).toBeLessThan(.005);
  return hand;
}

async function connect(hands = true, camera = origin) {
  phone = createPhoneCamera();
  expect(phone.setMode('pov', HUMANOID_ID)).toBe(true);
  if (hands) phone.setHandTracking(true);
  await phone.pair();
  stream = HandWorldEvents.instances.get(`/api/phone/${phone.get().pairing!.id}/events`)!;
  stream.send({ type: 'connection', connected: true }); frames(1, camera, { hands: false });
  await phone.align(); expect(phone.get().aligned).toBe(true);
}

beforeEach(() => {
  seq = 0; now = 5000; ikHand = undefined; HandWorldEvents.instances.clear();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('EventSource', HandWorldEvents);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/phone/session'
    ? Response.json({ id: 'hand-world-session', code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
    : new Response(null, { status: 204 })));
  studio.openProject(makeProject()); studio.patch({ exporting: false, phoneControl: false });
  // Face the humanoid along camera -Z, so initial physical XYZ matches the scene's eye frame.
  unregister.push(registerPhonePovAnchor(async () => ({ position: [0, 0, 0], rotation: [0, 180, 0], eyeOffset: [0, 1.7, 0] })),
    registerPhoneHandPose((_objectId, pose, hands) => { ikHand = structuredClone(hands[0]); return { ...pose.joints }; }));
});

afterEach(() => {
  phone?.dispose(); phone = undefined;
  unregister.splice(0).forEach(dispose => dispose());
  studio.persistNow(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('SLAM-anchored MediaPipe hand session', () => {
  it('retains the original starting pose when hand tracking is enabled after looking down and lowering the phone', async () => {
    await connect(false);
    const camera: Camera = { position: [0, -.22, 0], pitch: -25 };
    frames(12, camera, { hands: false }); phone!.setHandTracking(true); frames(75, camera);
    const hand = observedHand();
    const expected = new Vector3(...localWrist).applyQuaternion(rotation(camera)).add(new Vector3(0, 1.7 - .22, 0));
    expect(new Vector3(...hand.target).distanceTo(expected)).toBeLessThan(.01);
    expect(hand.target[1]).toBeLessThan(1.3);
    expect(phone!.pov()!.position[1]).toBeCloseTo(0);
  });

  it('moves the controlled arm lower and higher in world XYZ when a visible hand stays at the same image position', async () => {
    await connect(); frames(75);
    const baseline = observedHand();
    for (const pitch of [-25, 25]) {
      const camera: Camera = { position: [0, 0, 0], pitch };
      frames(90, camera);
      const hand = observedHand();
      const expected = new Vector3(...localWrist).applyQuaternion(rotation(camera)).add(new Vector3(0, 1.7, 0));
      expect(hand.screen).toEqual(baseline.screen);
      expect(new Vector3(...hand.target).distanceTo(expected)).toBeLessThan(.01);
      expect((hand.target[1] - baseline.target[1]) * Math.sign(pitch)).toBeGreaterThan(.18);
    }
  });

  it('calibrates the hand from the raw optical camera orientation when phone look controls use a different quaternion', async () => {
    const starting: Camera = { position: [.7, .4, -.8], pitch: 0, rawPitch: -20 };
    await connect(true, starting); frames(75, starting);
    const baseline = observedHand();
    expect(new Vector3(...baseline.target).distanceTo(new Vector3(...localWrist).add(new Vector3(0, 1.7, 0)))).toBeLessThan(.01);
    frames(90, { ...starting, rawPitch: -35 });
    const hand = observedHand();
    const expected = new Vector3(...localWrist).applyQuaternion(rotation({ position: [0, 0, 0], pitch: -15 })).add(new Vector3(0, 1.7, 0));
    expect(new Vector3(...hand.target).distanceTo(expected)).toBeLessThan(.01);
    expect(hand.target[1]).toBeLessThan(baseline.target[1] - .1);
    expect(new Quaternion(...phone!.pose()!.quaternion).angleTo(new Quaternion())).toBeLessThan(1e-6);
  });

  it('keeps a stationary real hand fixed through pitch changes and uses its captured camera pose rather than the newer live pose', async () => {
    await connect();
    const stationary: Vec3 = [-.08, -.12, -.55];
    frames(75, origin, { wrist: stationary, space: 'world' });
    const baseline = observedHand();
    const captureCamera: Camera = { position: [0, 0, 0], pitch: 12 };
    frames(90, { position: [0, 0, 0], pitch: -20 }, { wrist: stationary, space: 'world', captureCamera, latency: .05 });
    const hand = observedHand();
    expect(Math.abs(hand.screen[1] - baseline.screen[1])).toBeGreaterThan(.2);
    expect(new Vector3(...hand.target).distanceTo(new Vector3(...baseline.target))).toBeLessThan(.01);
    expect(hand.captureAge).toBeCloseTo(.05);
  });

  it('uses SLAM height for the hand while leaving the body on the floor, then lets an unseen hand fade without following camera tilt', async () => {
    await connect(); frames(75);
    const baseline = observedHand();
    frames(90, { position: [0, -.25, 0], pitch: 0 });
    const lowered = observedHand();
    expect(lowered.target[1] - baseline.target[1]).toBeCloseTo(-.25, 2);
    expect(phone!.pov()!.position[1]).toBeCloseTo(0);
    frames(50, { position: [0, .2, 0], pitch: 30 }, { hands: false });
    const unseen = phone!.handDebug().hands[0];
    expect(unseen.phase).toBe('returning'); expect(unseen.weight).toBeLessThan(.08);
    expect(new Vector3(...unseen.target).distanceTo(new Vector3(...lowered.target))).toBeLessThan(.001);
    expect(phone!.pov()!.position[1]).toBeCloseTo(0);
  });

  it('preserves the original hand reference across pause/resume and replaces it only on explicit alignment', async () => {
    await connect(); frames(75);
    const baseline = observedHand();
    phone!.pause(); expect(phone!.get().paused).toBe(true);
    const camera: Camera = { position: [0, -.2, 0], pitch: 0 };
    frames(15, camera, { hands: false }); phone!.resume(); frames(75, camera);
    const resumed = observedHand();
    expect(phone!.get()).toMatchObject({ aligned: true, paused: false });
    expect(resumed.target[1] - baseline.target[1]).toBeCloseTo(-.2, 2);
    await phone!.align(); frames(75, camera);
    const realigned = observedHand();
    expect(new Vector3(...realigned.target).distanceTo(new Vector3(...baseline.target))).toBeLessThan(.01);
  });
});
