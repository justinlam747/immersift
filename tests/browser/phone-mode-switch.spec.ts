import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { PhoneTake } from '../../src/core/phoneProtocol';
import { CAMERA_ID, type Project } from '../../src/core/project';

type StateMessage = {
  type: 'state'; mode?: 'camera' | 'pov' | 'secondary'; aligned: boolean; recording: boolean;
  paused?: boolean; lastTake?: PhoneTake | null; message?: string;
  modeRequestId?: string;
};

async function phoneInfo(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
    return { state: phoneCamera.get(), pose: phoneCamera.pose(), pov: phoneCamera.pov() };
  });
}

async function scene(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}

async function pair(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.duration(10); });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await expect.poll(async () => !!(await phoneInfo(page)).state.pairing).toBe(true);
  const pairing = (await phoneInfo(page)).state.pairing!;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${pairing.code}`);
  const acknowledgments: StateMessage[] = [];
  socket.on('message', (data, binary) => {
    if (!binary) {
      const message = JSON.parse(data.toString());
      if (message.type === 'state') acknowledgments.push(message);
    }
  });
  await once(socket, 'open');
  let sequence = 0, position = [0, 0, 0];
  const timer = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({
      type: 'pose', version: 1, seq: ++sequence, time: sequence / 30,
      tracking: 'normal', position, quaternion: [0, 0, 0, 1],
    }));
  }, 34);
  await expect.poll(async () => (await phoneInfo(page)).state.tracking).toBe('normal');
  return {
    pairing, socket, acknowledgments,
    control: (action: string, takeId?: string) => socket.send(JSON.stringify({ type: 'control', action, ...(takeId ? { takeId } : {}) })),
    mode: (mode: 'camera' | 'pov') => {
      const modeRequestId = crypto.randomUUID();
      socket.send(JSON.stringify({ type: 'settings', mode, modeRequestId }));
      return modeRequestId;
    },
    pose: (next: number[]) => { position = next; },
    close: () => { clearInterval(timer); socket.close(); },
  };
}

test.afterEach(async ({ page }) => {
  await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
});

test('one paired phone switches live Camera to POV and back, releasing alignment and acknowledging the desktop role', async ({ page }) => {
  const sender = await pair(page);
  const role = page.getByRole('combobox', { name: 'Phone role', exact: true });
  const assertConnected = async () => {
    const { state } = await phoneInfo(page);
    expect(state.connected).toBe(true); expect(state.pairing?.id).toBe(sender.pairing.id);
    expect(state.pairing?.code).toBe(sender.pairing.code); expect(sender.socket.readyState).toBe(WebSocket.OPEN);
  };
  try {
    await expect(role).toHaveValue('camera');
    sender.control('align');
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    const cameraStart = (await phoneInfo(page)).pose!;
    sender.pose([0, 0, -.2]);
    await expect.poll(async () => (await phoneInfo(page)).pose?.position).not.toEqual(cameraStart.position);

    const povRequest = sender.mode('pov');
    await expect(role).toHaveValue('pov');
    await expect.poll(() => sender.acknowledgments.find(ack => ack.modeRequestId === povRequest)).toMatchObject({ mode: 'pov', aligned: false, recording: false });
    const switchedPov = await phoneInfo(page), project = (await scene(page)).project as Project;
    expect(switchedPov.state.aligned).toBe(false); expect(switchedPov.pose).toBeUndefined(); expect(switchedPov.pov).toBeUndefined();
    expect((await scene(page)).phoneControl).toBe(false);
    const target = project.objects.find(object => object.id === switchedPov.state.targetId);
    expect(target?.kind).toBe('humanoid'); expect(target?.hidden).not.toBe(true);
    await expect(page.getByRole('combobox', { name: 'POV character', exact: true })).toHaveValue(switchedPov.state.targetId!);
    await assertConnected();

    sender.control('align');
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    await expect.poll(() => sender.acknowledgments.at(-1)).toMatchObject({ mode: 'pov', aligned: true });
    expect((await phoneInfo(page)).pov?.objectId).toBe(switchedPov.state.targetId);
    expect((await scene(page)).objectId).toBe(switchedPov.state.targetId);

    const cameraRequest = sender.mode('camera');
    await expect(role).toHaveValue('camera');
    await expect.poll(() => sender.acknowledgments.find(ack => ack.modeRequestId === cameraRequest)).toMatchObject({ mode: 'camera', aligned: false, recording: false });
    const switchedCamera = await phoneInfo(page);
    expect(switchedCamera.state.targetId).toBe(CAMERA_ID); expect(switchedCamera.pose).toBeUndefined(); expect(switchedCamera.pov).toBeUndefined();
    expect((await scene(page)).phoneControl).toBe(false);
    await assertConnected();
    sender.control('align');
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    await expect.poll(() => sender.acknowledgments.at(-1)).toMatchObject({ mode: 'camera', aligned: true });
    expect((await phoneInfo(page)).pose).toBeDefined(); expect((await scene(page)).objectId).toBe(CAMERA_ID);
    expect((await scene(page)).project.clips ?? []).toHaveLength(0);
    await assertConnected();
  } finally { sender.close(); }
});

test('phone mode requests preserve active and paused capture and the saved take until review is kept', async ({ page }) => {
  const sender = await pair(page);
  const role = page.getByRole('combobox', { name: 'Phone role', exact: true });
  const rejectSwitch = async (expected: Partial<StateMessage>) => {
    const before = sender.acknowledgments.length;
    const message = expected.recording ? 'Stop recording before switching Camera or POV mode.'
      : 'Keep or retake the saved take before switching Camera or POV mode.';
    const modeRequestId = sender.mode('pov');
    await expect.poll(() => sender.acknowledgments.slice(before).find(ack => ack.modeRequestId === modeRequestId)).toMatchObject({ mode: 'camera', message, ...expected });
    expect((await phoneInfo(page)).state).toMatchObject({ mode: 'camera', message, ...expected });
    await expect(role).toHaveValue('camera');
  };
  try {
    sender.control('align');
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    sender.control('record');
    await expect.poll(async () => (await phoneInfo(page)).state.recording).toBe(true);
    await expect.poll(async () => (await phoneInfo(page)).state.elapsed).toBeGreaterThan(.15);
    await rejectSwitch({ aligned: true, recording: true, paused: false });
    sender.control('pause');
    await expect.poll(async () => (await phoneInfo(page)).state.paused).toBe(true);
    const pausedElapsed = (await phoneInfo(page)).state.elapsed;
    await rejectSwitch({ aligned: true, recording: true, paused: true });
    expect((await phoneInfo(page)).state.elapsed).toBe(pausedElapsed);
    sender.control('resume');
    await expect.poll(async () => (await phoneInfo(page)).state.paused).toBe(false);
    await expect.poll(async () => (await phoneInfo(page)).state.elapsed).toBeGreaterThan(pausedElapsed + .8);
    sender.control('stop');
    await expect.poll(async () => (await phoneInfo(page)).state.recording).toBe(false);
    await expect.poll(async () => (await phoneInfo(page)).state.lastTake?.mode).toBe('camera');
    const saved = (await phoneInfo(page)).state.lastTake!;
    const clip = (await scene(page)).project.clips![0];
    await rejectSwitch({ aligned: false, recording: false, lastTake: saved });
    expect((await scene(page)).project.clips).toEqual([clip]);

    sender.control('review-play', saved.id);
    await expect.poll(async () => (await phoneInfo(page)).state.reviewPlaying).toBe(true);
    await rejectSwitch({ aligned: false, recording: false, lastTake: saved });
    expect((await scene(page)).project.clips).toEqual([clip]);
    sender.control('review-keep', saved.id);
    await expect.poll(async () => (await phoneInfo(page)).state.lastTake).toBeNull();
    const modeRequestId = sender.mode('pov');
    await expect(role).toHaveValue('pov');
    await expect.poll(() => sender.acknowledgments.find(ack => ack.modeRequestId === modeRequestId)).toMatchObject({ mode: 'pov', aligned: false, recording: false, lastTake: null });
    expect((await scene(page)).project.clips).toEqual([clip]);
    expect((await phoneInfo(page)).state.pairing?.id).toBe(sender.pairing.id);
    expect((await phoneInfo(page)).state.connected).toBe(true);
    expect(sender.socket.readyState).toBe(WebSocket.OPEN);
  } finally { sender.close(); }
});
