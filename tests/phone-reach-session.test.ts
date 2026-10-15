import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/core/releaseFeatures', () => ({ EXPERIMENTAL_OBJECT_INTERACTIONS: true }));
import { makeReachCup } from '../src/core/handGrab';
import { HUMANOID_ID, makeCamera, makeProject, sample, type Vec3 } from '../src/core/project';
import { studio } from '../src/core/store';
import { createPhoneCamera, registerPhoneHandFrame, registerPhoneHandPose, registerPhonePovAnchor, type PhoneCameraController } from '../src/scene/phoneCamera';
import { reachHandPacket } from './fixtures/reachHands';

class ReachEvents {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = new Map<string, ReachEvents>();
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  readyState = ReachEvents.OPEN;
  constructor(public url: string) { ReachEvents.instances.set(url, this); }
  close() { this.readyState = ReachEvents.CLOSED; }
  send(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
}

let phone: PhoneCameraController | undefined, stream: ReachEvents, seq = 0, now = 5000;
let handPosition: Vec3 = [.25, 1.05, -.4];
const unregister: (() => void)[] = [];
const cupPosition: Vec3 = [.25, 1, -.4];
function frames(count: number, curl = 0, options: { latency?: number; alternatingSideScore?: boolean } = {}) {
  for (let frame = 0; frame < count; frame++) {
    const time = ++seq / 30; now = 5000 + time * 1000;
    stream.send({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] });
    const observation = reachHandPacket(seq, time - (options.latency ?? 0), curl);
    if (options.alternatingSideScore) observation.hands[0].confidence = seq % 2 ? .69 : .71;
    stream.send(observation);
  }
}
async function connect() {
  phone = createPhoneCamera();
  expect(phone.setMode('pov', HUMANOID_ID)).toBe(true);
  phone.setHandTracking(true);
  expect(phone.setGrabTarget('cup')).toBe(true);
  await phone.pair();
  stream = ReachEvents.instances.get(`/api/phone/${phone.get().pairing!.id}/events`)!;
  stream.send({ type: 'connection', connected: true }); frames(1);
  await phone.align(); frames(35);
  expect(phone.get().aligned).toBe(true);
  expect(phone.handDebug().hands[0].weight).toBeGreaterThan(.9);
}
function gripAndMove() {
  frames(25, 1.4);
  expect(phone!.get().heldObjectId).toBe('cup');
  handPosition = [.45, 1.3, -.4]; frames(8, 1.4);
  const moved = phone!.objectPoses().find(pose => pose.objectId === 'cup')!;
  expect(moved.position[0]).toBeCloseTo(.45);
  expect(moved.position[1]).toBeCloseTo(1.25);
  return moved;
}

beforeEach(() => {
  seq = 0; now = 5000; handPosition = [.25, 1.05, -.4]; ReachEvents.instances.clear();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('EventSource', ReachEvents);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/phone/session'
    ? Response.json({ id: 'reach-session', code: '12345678', addresses: ['192.168.1.2:3003'], expiresAt: Date.now() + 600000 })
    : new Response(null, { status: 204 })));
  const cup = { ...makeReachCup(cupPosition), id: 'cup' };
  studio.openProject({ ...makeProject(), camera: makeCamera(), duration: 8, objects: [...makeProject().objects, cup] });
  studio.patch({ exporting: false, phoneControl: false });
  unregister.push(registerPhonePovAnchor(async () => ({ position: [0, 0, 0], rotation: [0, 0, 0], eyeOffset: [0, 1.7, 0] })),
    registerPhoneHandPose((_objectId, pose, hands) => ({ ...pose.joints, 'arm.L': [-45 * hands[0].weight, 0, 12] })),
    registerPhoneHandFrame((_objectId, side, time) => side === 'Left' ? { time, position: [...handPosition], quaternion: [0, 0, 0, 1] } : undefined));
});
afterEach(() => {
  phone?.dispose(); phone = undefined;
  unregister.splice(0).forEach(dispose => dispose());
  studio.persistNow(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('MediaPipe reach recording session', () => {
  it('changes reach amplification without losing alignment, hand observations or a held cup', async () => {
    await connect();
    expect(phone!.get().handReachScale).toBe(1);
    const moved = gripAndMove(), before = phone!.handDebug().hands[0];
    stream.send({ type: 'settings', handReachScale: 1.4 });
    expect(phone!.get()).toMatchObject({ handReachScale: 1.4, aligned: true, heldObjectId: 'cup' });
    const unchanged = phone!.handDebug().hands[0];
    expect(unchanged.weight).toBe(before.weight); expect(unchanged.captureAge).toBe(before.captureAge);
    expect(unchanged.articulation).toEqual(before.articulation);
    for (const value of [0, .99, 2.01, NaN, Infinity]) expect(phone!.setHandReachScale(value)).toBe(false);
    frames(20, 1.4);
    expect(phone!.get().heldObjectId).toBe('cup');
    expect(phone!.objectPoses().find(pose => pose.objectId === 'cup')!.position).toEqual(moved.position);
    expect(phone!.handDebug().status).toContain('1.40× reach');
    await vi.waitFor(() => {
      const states = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/state'));
      expect(JSON.parse(states.at(-1)![1]!.body as string).handReachScale).toBe(1.4);
    });
    frames(15, 0); expect(phone!.get().heldObjectId).toBeNull();
  });

  it('locks reach amplification for recording and export while preserving it across pause, hand changes and reconnect', async () => {
    await connect(); expect(phone!.setHandReachScale(1.5)).toBe(true);
    phone!.record(); expect(phone!.get().recording).toBe(true);
    expect(phone!.setHandReachScale(2)).toBe(false);
    stream.send({ type: 'settings', handReachScale: 2 });
    frames(10); phone!.pause(); phone!.resume(); frames(15); phone!.stop();
    expect(phone!.get().handReachScale).toBe(1.5);
    expect(phone!.setTrackedHand('Right')).toBe(true);
    phone!.setHandTracking(false); phone!.setHandTracking(true);
    await phone!.pair();
    expect(phone!.get().handReachScale).toBe(1.5);
    studio.patch({ exporting: true }); expect(phone!.setHandReachScale(2)).toBe(false); studio.patch({ exporting: false });
    expect(phone!.setHandReachScale(2)).toBe(true);
  });

  it('switches smoothing on a live held cup without resetting alignment, hand weight, or grip', async () => {
    await connect();
    expect(phone!.get().handFilter).toBe('kalman');
    const moved = gripAndMove(), before = phone!.handDebug().hands[0];
    for (const filter of ['one-euro', 'kalman', 'one-euro'] as const) {
      expect(phone!.setHandFilter(filter)).toBe(true);
      expect(phone!.get()).toMatchObject({ handFilter: filter, aligned: true, trackedHand: 'Left', heldObjectId: 'cup' });
      const hand = phone!.handDebug().hands[0];
      expect(hand.target).toEqual(before.target);
      expect(hand.weight).toBeCloseTo(before.weight);
      expect(hand.captureAge).toBeCloseTo(before.captureAge!);
      expect(phone!.objectPoses().find(pose => pose.objectId === 'cup')!.position).toEqual(moved.position);
    }
    frames(12, 1.4);
    expect(phone!.get().heldObjectId).toBe('cup');
    frames(20, 0);
    expect(phone!.get().heldObjectId).toBeNull();
  });

  it('acknowledges remote filter changes, locks them during a take, and retains the choice on resume', async () => {
    await connect();
    stream.send({ type: 'settings', handFilter: 'one-euro' });
    expect(phone!.get().handFilter).toBe('one-euro');
    expect(phone!.handDebug().status).toContain('One Euro');
    expect(phone!.setHandFilter('invalid' as never)).toBe(false);
    phone!.record();
    expect(phone!.get().recording).toBe(true);
    expect(phone!.setHandFilter('kalman')).toBe(false);
    stream.send({ type: 'settings', handFilter: 'kalman' });
    expect(phone!.get().handFilter).toBe('one-euro');
    frames(10);
    phone!.pause(); phone!.resume(); frames(15);
    expect(phone!.get().handFilter).toBe('one-euro');
    phone!.stop();
    expect(phone!.setHandFilter('kalman')).toBe(true);
    await vi.waitFor(() => {
      const states = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/state'));
      expect(JSON.parse(states.at(-1)![1]!.body as string).handFilter).toBe('kalman');
    });
  });

  it('resets filter choice with a new project and rejects changes for the legacy fused tracker', async () => {
    await connect();
    expect(phone!.setHandFilter('one-euro')).toBe(true);
    expect(phone!.setHandReachScale(1.5)).toBe(true);
    studio.openProject(makeProject());
    expect(phone!.get()).toMatchObject({ handFilter: 'kalman', handReachScale: 1, aligned: false, handTracking: false });
    const fused = createPhoneCamera('fused-test', 'fused', { legacyHands: true });
    try {
      expect(fused.setHandFilter('one-euro')).toBe(false);
      expect(fused.setHandReachScale(1.5)).toBe(false);
      expect(fused.get().handFilter).toBe('kalman');
    } finally { fused.dispose(); }
  });

  it.each([.2, .26])('keeps continuous observations delayed by %ss stable and allows a deliberate cup grip despite changing side scores', async latency => {
    await connect();
    const delayed = { latency, alternatingSideScore: true };
    // Allow captures older than the previous low-latency stream to catch up first.
    frames(45, 0, delayed);
    for (let tick = 0; tick < 30; tick++) {
      frames(1, 0, delayed);
      const hand = phone!.handDebug().hands[0];
      expect(hand.phase).toBe('visible');
      expect(hand.weight).toBeGreaterThan(.95);
      expect(hand.captureAge).toBeCloseTo(latency);
    }
    phone!.record(); frames(30, 1.4, delayed);
    expect(phone!.get().heldObjectId).toBe('cup');
    frames(15, 0, delayed);
    expect(phone!.get().heldObjectId).toBeNull();
    phone!.stop();
    expect(phone!.get().lastTake).not.toBeNull();
    expect(studio.get().project.clips).toHaveLength(2);
  });

  it('retakes only the recorded interaction and preserves authored character and cup motion outside its window', async () => {
    const project = structuredClone(studio.get().project);
    project.tracks = [
      { objectId: HUMANOID_ID, target: 'arm.R', channel: 'rotation', keys: [{ id: 'authored-arm-start', time: 0, value: [0, 0, -12], ease: 'linear' }, { id: 'authored-arm-end', time: 8, value: [-20, 0, -12], ease: 'linear' }] },
      { objectId: 'cup', target: 'model', channel: 'position', keys: [{ id: 'authored-cup-start', time: 0, value: cupPosition, ease: 'linear' }, { id: 'authored-cup-end', time: 8, value: cupPosition, ease: 'linear' }] },
    ];
    studio.openProject(project); studio.patch({ time: 1 });
    const initial = studio.get().project;
    await connect(); phone!.record(); expect(phone!.get().recording).toBe(true);
    gripAndMove(); frames(12, 0); phone!.stop();
    const saved = studio.get().project, take = phone!.get().lastTake!;
    expect(take).not.toBeNull();
    const main = saved.clips!.find(clip => clip.id === take.id)!;
    const prop = saved.clips!.find(clip => clip.objectId === 'cup' && clip.start === main.start && clip.duration === main.duration)!;
    expect(prop).toBeDefined();
    const preserved = saved.clips!.filter(clip => clip.id !== main.id && clip.id !== prop.id);
    expect(preserved).toHaveLength(4);
    expect(phone!.review('review-retake', take.id)).toBe(true);
    const retaken = studio.get().project;
    expect(retaken.clips).toEqual(preserved);
    expect(retaken.cameraTakes).toEqual([]);
    for (const time of [.5, 6]) {
      expect(sample(retaken, 'arm.R', 'rotation', time, HUMANOID_ID)).toEqual(sample(initial, 'arm.R', 'rotation', time, HUMANOID_ID));
      expect(sample(retaken, 'model', 'position', time, 'cup')).toEqual(sample(initial, 'model', 'position', time, 'cup'));
    }
  });

  it('keeps a moved cup steady across pause and resume and records its held position instead of resetting it', async () => {
    await connect(); phone!.record();
    const moved = gripAndMove();
    phone!.pause(); expect(phone!.get().paused).toBe(true);
    frames(12, 1.4);
    expect(phone!.objectPoses()[0].position).toEqual(moved.position);
    phone!.resume();
    expect(phone!.get()).toMatchObject({ recording: true, paused: false, heldObjectId: null });
    expect(phone!.objectPoses()[0].position).toEqual(moved.position);
    handPosition = [1, 1.6, -.4]; frames(18, 1.4);
    expect(phone!.get().heldObjectId).toBeNull();
    expect(phone!.objectPoses()[0].position).toEqual(moved.position);
    phone!.stop();
    expect(phone!.get().lastTake, phone!.get().message).not.toBeNull();
    const saved = studio.get().project, main = saved.clips!.find(clip => clip.id === phone!.get().lastTake!.id)!;
    const prop = saved.clips!.find(clip => clip.objectId === 'cup')!;
    expect(prop.start).toBe(main.start); expect(prop.duration).toBe(main.duration);
    const positions = prop.tracks.find(track => track.channel === 'position')!.keys;
    expect(positions.at(-1)!.value).toEqual(moved.position);
    expect(positions.filter(key => key.time > 1.2).every(key => key.value.every((value, axis) => Math.abs(value - moved.position[axis]) < 1e-8))).toBe(true);
    expect(main.duration).toBeCloseTo((33 + 18) / 30);
  });

  it('refuses a retake when the related cup recording was edited, leaving both current blocks intact', async () => {
    await connect(); phone!.record(); gripAndMove(); phone!.stop();
    const saved = studio.get().project, take = phone!.get().lastTake!;
    const prop = saved.clips!.find(clip => clip.objectId === 'cup')!;
    studio.transformClip(prop.id, prop.start, prop.duration - 1 / 30);
    const edited = studio.get().project;
    expect(phone!.review('review-retake', take.id)).toBe(false);
    expect(phone!.get().message).toContain('saved take changed');
    expect(studio.get().project).toBe(edited);
    expect(studio.get().project.clips).toHaveLength(2);
    expect(studio.get().project.cameraTakes).toHaveLength(1);
  });
});
