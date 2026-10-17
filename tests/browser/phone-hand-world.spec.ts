import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { Quaternion, Vector3 } from 'three';
import type { Vec3 } from '../../src/core/project';
import type { PhoneHands } from '../../src/core/phoneHands';
import { reachHandPacket } from '../fixtures/reachHands';

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));

async function capture(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts';
    const { phoneCamera, readPhoneHandFrame } = await import(path);
    const pov = phoneCamera.pov();
    return { phone: phoneCamera.get(), hands: phoneCamera.handDebug().hands, pov,
      palm: pov && readPhoneHandFrame(pov.objectId, 'Left', pov.time) };
  });
}

async function openReach(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeProject } = await import(projectPath);
    studio.openProject({ ...makeProject(), duration: 10 });
  });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await page.locator('.phone-reach-details > summary').click();
  const controls = page.getByRole('region', { name: 'Hand tracking', exact: true });
  await controls.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
  await controls.getByRole('combobox', { name: 'Hand smoothing', exact: true }).selectOption('one-euro');
  await expect.poll(async () => !!(await capture(page)).phone.pairing).toBe(true);
  const code = (await capture(page)).phone.pairing!.code;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(socket, 'open');
  return { controls, socket };
}

/** Reconstruct one capture with a known axial range and its matching ARKit pose. */
function handPacket(seq: number, time: number, wrist: Vec3, position: Vec3, rotation: Quaternion, worldAligned = false): PhoneHands {
  const packet = reachHandPacket(seq, time, 0, 'Left', wrist);
  packet.cameraPosition = [...position]; packet.cameraQuaternion = rotation.toArray();
  const hand = packet.hands[0];
  hand.depth = -wrist[2]; hand.depthQuality = { support: 12, spread: .005 };
  if (worldAligned) {
    // A stationary physical hand changes its camera-space orientation as the camera turns.
    const inverse = rotation.clone().invert();
    hand.worldLandmarks = hand.worldLandmarks!.map(([x, y, z]) => {
      const point = new Vector3(x, -y, -z).applyQuaternion(inverse);
      return [point.x, -point.y, -point.z];
    });
    hand.landmarks = hand.worldLandmarks.map(([x, y, z]) => {
      const point = new Vector3(x, -y, -z).add(new Vector3(...wrist));
      return [.5 + point.x / -point.z, .5 - point.y / -point.z, -z];
    });
  }
  return packet;
}

test('looking down with a visible hand lowers the tracked wrist and loaded upper arm in world space', async ({ page }) => {
  const { controls, socket } = await openReach(page);
  let seq = 0, angle = 0;
  const timer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const time = ++seq / 20, quaternion = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), angle);
    socket.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: quaternion.toArray(), rawQuaternion: quaternion.toArray() }));
    socket.send(JSON.stringify(handPacket(seq, time, [-.13, -.1, -.4], [0, 0, 0], quaternion)));
  }, 50);
  try {
    await expect.poll(async () => (await capture(page)).phone.tracking).toBe('normal');
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await capture(page)).hands[0]?.weight).toBeGreaterThan(.99);
    await expect.poll(async () => !!(await capture(page)).palm).toBe(true);
    const before = await capture(page);
    const unchanged = Object.fromEntries(Object.entries(before.pov!.joints!).filter(([joint]) =>
      joint.endsWith('.R') && /^(arm|forearm|hand|finger)\./.test(joint)));
    angle = -35 * Math.PI / 180;
    // The wrist remains in exactly the same image location: capture-time orientation supplies the missing world direction.
    await expect.poll(async () => (await capture(page)).hands[0].target[1] - before.hands[0].target[1]).toBeLessThan(-.16);
    await expect.poll(async () => (await capture(page)).palm!.position[1] - before.palm!.position[1]).toBeLessThan(-.1);
    await expect.poll(async () => distance((await capture(page)).pov!.joints!['arm.L'], before.pov!.joints!['arm.L'])).toBeGreaterThan(5);
    const after = await capture(page);
    expect(after.hands[0].screen).toEqual(before.hands[0].screen);
    expect(after.hands[0].depthSource).toBe('sensor');
    expect(after.hands[1].weight).toBe(0);
    expect(distance(after.pov!.joints!['forearm.L'], before.pov!.joints!['forearm.L'])).toBeGreaterThan(1);
    for (const [joint, rotation] of Object.entries(unchanged)) expect(after.pov!.joints![joint]).toEqual(rotation);
    // The existing idle clip may still breathe through the torso; tracking cannot move the root or opposite arm.
    expect(distance(after.pov!.position, before.pov!.position)).toBeLessThan(.000001);
    expect(distance(after.pov!.quaternion, before.pov!.quaternion)).toBeLessThan(.000001);
  } finally {
    clearInterval(timer); socket.close();
    if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});

test('a stationary world hand stays planted while the camera translates and looks down', async ({ page }) => {
  const { controls, socket } = await openReach(page);
  let seq = 0, moved = false;
  const worldWrist = new Vector3(-.13, -.12, -.4);
  const timer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const time = ++seq / 20;
    const position: Vec3 = moved ? [.025, .12, .025] : [0, 0, 0];
    const quaternion = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), moved ? -25 * Math.PI / 180 : 0);
    const localWrist = worldWrist.clone().sub(new Vector3(...position)).applyQuaternion(quaternion.clone().invert()).toArray() as Vec3;
    socket.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position, quaternion: quaternion.toArray(), rawQuaternion: quaternion.toArray() }));
    socket.send(JSON.stringify(handPacket(seq, time, localWrist, position, quaternion, true)));
  }, 50);
  try {
    await expect.poll(async () => (await capture(page)).phone.tracking).toBe('normal');
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await capture(page)).hands[0]?.weight).toBeGreaterThan(.99);
    await expect.poll(async () => !!(await capture(page)).palm).toBe(true);
    const before = await capture(page);
    moved = true;
    await expect.poll(async () => distance((await capture(page)).hands[0].screen, before.hands[0].screen)).toBeGreaterThan(.1);
    // Wait for several accepted captures, then compare actual loaded-rig palm and world target.
    await expect.poll(async () => (await capture(page)).pov!.time - before.pov!.time).toBeGreaterThan(1.5);
    await expect.poll(async () => distance((await capture(page)).hands[0].target, before.hands[0].target)).toBeLessThan(.03);
    await expect.poll(async () => distance((await capture(page)).palm!.position, before.palm!.position)).toBeLessThan(.04);
    const after = await capture(page);
    expect(after.phone.aligned).toBe(true);
    expect(after.hands[0].depthSource).toBe('sensor');
    expect(after.hands[1].weight).toBe(0);
  } finally {
    clearInterval(timer); socket.close();
    if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});
