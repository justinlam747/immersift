import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMERA_ID, HUMANOID_ID, makeProject, sample, type Vec3 } from '../src/core/project';
import { studio } from '../src/core/store';
import { createPhoneCamera, phoneMappings, registerPhonePovAnchor, type PhoneCameraController } from '../src/scene/phoneCamera';
import type { PovAnchor } from '../src/core/phonePov';
import { registerCameraNavigation } from '../src/scene/cameraNavigation';

class FakeEvents {
  static instances = new Map<string, FakeEvents>();
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeEvents.instances.set(url, this); }
  close() { this.closed = true; }
  send(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
}
const controllers: PhoneCameraController[] = [];
const anchor: PovAnchor = { position: [0, 0, 0], rotation: [0, 0, 0], eyeOffset: [0, 1.7, 0] };
let unregisterAnchor: (() => void) | undefined;
let session = 0;
function controller() { const phone = createPhoneCamera(); controllers.push(phone); return phone; }
function events(phone: PhoneCameraController) { return FakeEvents.instances.get(`/api/phone/${phone.get().pairing!.id}/events`)!; }
function pose(phone: PhoneCameraController, seq = 1, position: Vec3 = [0, 0, 0], tracking = 'normal') {
  events(phone).send({ type: 'pose', version: 1, seq, time: seq / 10, tracking, position, quaternion: [0, 0, 0, 1] });
}
async function pair(phone: PhoneCameraController) {
  await phone.pair(); events(phone).send({ type: 'connection', connected: true }); pose(phone);
}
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
});

describe('phone mappings', () => {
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
});
