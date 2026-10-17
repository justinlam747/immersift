import { expect, test, type Locator, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { PhoneCameraState } from '../../src/scene/phoneCamera';
import { reachHandPacket } from '../fixtures/reachHands';
import { bodyPoseFixture } from '../fixtures/bodyPose';

async function phoneState(page: Page): Promise<PhoneCameraState> {
  return page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get(); });
}

async function openPhoneFeed(page: Page) {
  await page.goto('/#editor');
  const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
  await expect(viewport).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await page.getByRole('combobox', { name: 'View 1 type', exact: true }).selectOption('phone');
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  return viewport;
}

async function connectPhone(page: Page) {
  await expect.poll(async () => !!(await phoneState(page)).pairing).toBe(true);
  const code = (await phoneState(page)).pairing!.code;
  const address = `ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}`;
  const phone = new WebSocket(`${address}/phone?code=${code}`); await once(phone, 'open');
  await expect.poll(async () => (await phoneState(page)).connected).toBe(true);
  const sensors = new WebSocket(`${address}/sensors?code=${code}`); await once(sensors, 'open');
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 160, 90);
    return canvas.toDataURL('image/jpeg', .85).split(',')[1];
  });
  return { phone, sensors, jpeg };
}

const pixel = (canvas: Locator, x: number, y: number) => canvas.evaluate((element: HTMLCanvasElement, point) =>
  Array.from(element.getContext('2d')!.getImageData(point.x, point.y, 1, 1).data), { x, y });
const white = async (canvas: Locator, x: number, y: number) => (await pixel(canvas, x, y)).slice(0, 3).every(value => value > 240);
const green = async (canvas: Locator, x: number, y: number) => { const [r, g, b] = await pixel(canvas, x, y); return g > 180 && r < 130 && b < 200; };
const amber = async (canvas: Locator, x: number, y: number) => { const [r, g, b] = await pixel(canvas, x, y); return r > 220 && g > 140 && g < 220 && b < 140; };

async function disconnectPhone(page: Page) {
  if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
}

test('Phone feed fills a view, shows live RGB without alignment, resizes and clears on disconnect', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
  await expect(viewport).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  const picker = page.getByRole('combobox', { name: 'View 1 type', exact: true });
  await picker.selectOption('phone');
  const feed = viewport.getByRole('region', { name: 'Phone feed', exact: true });
  await expect(feed).toContainText('Connect your iPhone from Phone mapping');
  const pane = page.locator('.composition-pane[data-view="phone"]');
  expect(await pane.evaluate(element => ({ width: (element as HTMLElement).style.width, height: (element as HTMLElement).style.height }))).toEqual({ width: '100%', height: '100%' });
  await expect(feed.locator('canvas')).toHaveCSS('object-fit', 'cover');
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    const context = canvas.getContext('2d')!; context.fillStyle = '#d2140f'; context.fillRect(0, 0, 320, 180);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  let seq = 0, age = 5;
  await page.route('**/api/phone/*/sensors', route => route.fulfill({ json: {
    video: { type: 'sensor-video', version: 1, seq: ++seq, time: seq / 30, rgb: { width: 320, height: 180, jpeg } }, videoAgeMs: age,
    segmentation: { state: 'disabled', message: 'Segmentation disabled' },
  } }));
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  const pairing = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get().pairing; });
  await expect.poll(async () => !!await pairing()).toBe(true);
  const url = `ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${(await pairing())!.code}`;
  const socket = new WebSocket(url); await once(socket, 'open');
  const pixel = () => feed.locator('canvas').evaluate(element => Array.from((element as HTMLCanvasElement).getContext('2d')!.getImageData(160, 90, 1, 1).data));
  try {
    await expect.poll(async () => { const [r, g, b] = await pixel(); return r > 180 && g < 50 && b < 50; }).toBe(true);
    await expect(feed.getByRole('status')).toHaveCount(0);
    age = 1000; await expect(feed.getByRole('status')).toHaveText('Phone feed paused');
    age = 5; await expect(feed.getByRole('status')).toHaveCount(0);
    await page.getByRole('button', { name: 'Split view 1', exact: true }).focus(); await page.keyboard.press('Enter');
    await expect(viewport.getByRole('region', { name: 'Phone feed', exact: true })).toHaveCount(2);
    await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('editor');
    expect(await pane.evaluate(element => (element as HTMLElement).style.width)).toBe('50%');
    await page.getByRole('button', { name: 'Close view 2', exact: true }).click();
    expect(await pane.evaluate(element => (element as HTMLElement).style.width)).toBe('100%');
    await page.screenshot({ path: test.info().outputPath('phone-feed.png') });
    socket.close(); await once(socket, 'close');
    await expect(feed).toContainText('Connect your iPhone from Phone mapping');
    await expect.poll(async () => (await pixel())[3]).toBe(0);
    await picker.selectOption('editor'); await expect(feed).toHaveCount(0);
    await picker.selectOption('phone'); await expect(feed).toContainText('Connect your iPhone');
    expect(errors).toEqual([]);
  } finally {
    socket.close(); await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});

test('scene Phone feed overlays fresh hand and forearm bones, shares tracking in split views and clears stale observations', async ({ page }) => {
  let workers = 0;
  page.on('worker', worker => { if (worker.url().includes('forearmTracking.worker')) workers++; });
  await page.route('**/forearmTracking.worker.ts*', route => route.fulfill({ contentType: 'application/javascript', body: `
    self.postMessage({type:'ready',delegate:'GPU'});
    self.onmessage = ({data}) => {
      data.image.close();
      self.postMessage({type:'result',id:data.id,observation:{key:data.key,time:data.time,
        arms:[{wrist:[.5,.5],elbow:[.75,.8],confidence:.95}],inferenceMs:4}});
    };
  ` }));
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const viewport = await openPhoneFeed(page);
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await page.locator('.phone-reach-details > summary').click();
  const controls = page.getByRole('region', { name: 'Hand tracking', exact: true });
  const tracking = controls.getByRole('checkbox', { name: 'Hand tracking', exact: true });
  await tracking.check();
  const sender = await connectPhone(page);
  let seq = 0, video = true, hands = true, exactFrame = false;
  const timer = setInterval(() => {
    const time = ++seq / 20;
    if (sender.phone.readyState !== WebSocket.OPEN) return;
    sender.phone.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    const packet = reachHandPacket(seq, exactFrame ? time : time - .05, 0, 'Left', [0, 0, -.5]);
    if (exactFrame) packet.hands.push(...reachHandPacket(seq, time, 0, 'Right', [.175, 0, -.5]).hands);
    if (hands) sender.phone.send(JSON.stringify(packet));
    if (video && sender.sensors.readyState === WebSocket.OPEN) sender.sensors.send(JSON.stringify(exactFrame
      ? { type: 'sensor-frame', version: 1, seq, time, hands: packet, rgb: { width: 160, height: 90, jpeg: sender.jpeg } }
      : { type: 'sensor-video', version: 1, seq, time, rgb: { width: 160, height: 90, jpeg: sender.jpeg } }));
  }, 50);
  const canvases = viewport.getByLabel('Live phone camera feed', { exact: true });
  const canvas = canvases.first();
  try {
    await expect.poll(async () => (await phoneState(page)).tracking).toBe('normal');
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneState(page)).aligned).toBe(true);
    await expect.poll(() => green(canvas, 80, 30)).toBe(true);
    await expect.poll(() => amber(canvas, 120, 72)).toBe(true);
    exactFrame = true;
    // An exact RGB packet still contains both native detector hands. The feed
    // must keep the controller's selected identity instead of redrawing both.
    await expect.poll(() => page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; const debug = (await import(path)).phoneCamera.handDebug();
      return !debug.sensors.video && debug.sensors.frame?.hands.hands.length;
    })).toBe(2);
    await expect.poll(() => green(canvas, 80, 30)).toBe(true);
    await expect.poll(() => white(canvas, 136, 30)).toBe(true);
    exactFrame = false;
    const settings = await phoneState(page);
    const beforeSplit = workers;
    await page.getByRole('button', { name: 'Split view 1', exact: true }).focus(); await page.keyboard.press('Enter');
    await expect(canvases).toHaveCount(2);
    await expect.poll(() => green(canvases.nth(1), 80, 30)).toBe(true);
    await expect.poll(() => amber(canvases.nth(1), 120, 72)).toBe(true);
    expect(workers).toBe(beforeSplit);
    await page.getByRole('button', { name: 'Close view 2', exact: true }).click();

    await tracking.uncheck();
    await expect.poll(() => white(canvas, 80, 30)).toBe(true);
    await expect.poll(() => white(canvas, 120, 72)).toBe(true);
    await tracking.check();
    await expect.poll(() => green(canvas, 80, 30)).toBe(true);
    await expect.poll(() => amber(canvas, 120, 72)).toBe(true);
    video = false; hands = false;
    // No replacement RGB arrives: receipt expiry itself must remove every bone.
    await expect.poll(() => white(canvas, 80, 30)).toBe(true);
    await expect.poll(() => white(canvas, 120, 72)).toBe(true);
    const picker = page.getByRole('combobox', { name: 'View 1 type', exact: true });
    await picker.selectOption('editor'); await picker.selectOption('phone');
    // The controller no longer publishes expired RGB to newly mounted feeds.
    await expect.poll(async () => (await pixel(canvas, 80, 30))[3]).toBe(0);
    await expect.poll(async () => (await pixel(canvas, 120, 72))[3]).toBe(0);
    video = true; hands = true;
    await expect.poll(() => green(canvas, 80, 30)).toBe(true);
    await expect.poll(() => amber(canvas, 120, 72)).toBe(true);
    expect(await phoneState(page)).toMatchObject({ aligned: true, mode: 'pov', targetId: settings.targetId,
      handTracking: true, handInput: settings.handInput, trackedHand: settings.trackedHand, handFilter: settings.handFilter });
    sender.phone.close(); await once(sender.phone, 'close');
    await expect.poll(async () => (await pixel(canvas, 80, 30))[3]).toBe(0);
    await expect(viewport.getByRole('region', { name: 'Phone feed', exact: true })).toContainText('Connect your iPhone');
    expect(errors).toEqual([]);
  } finally {
    clearInterval(timer); sender.sensors.close(); sender.phone.close(); await disconnectPhone(page);
  }
});

test('scene Phone feed shows full-body bones only during fresh enabled body tracking without starting scene control', async ({ page }) => {
  const body = bodyPoseFixture();
  await page.route('**/forearmTracking.worker.ts*', route => route.fulfill({ contentType: 'application/javascript', body: `
    const body = ${JSON.stringify(body)};
    self.postMessage({type:'ready',delegate:'GPU'});
    self.onmessage = ({data}) => {
      data.image.close();
      self.postMessage({type:'result',id:data.id,observation:{key:data.key,time:data.time,arms:[],inferenceMs:4,
        body:{...body,key:data.key,time:data.time}}});
    };
  ` }));
  const viewport = await openPhoneFeed(page), sender = await connectPhone(page);
  let seq = 0, video = true;
  const timer = setInterval(() => {
    const time = ++seq / 20;
    if (sender.phone.readyState !== WebSocket.OPEN) return;
    sender.phone.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    if (video && sender.sensors.readyState === WebSocket.OPEN) sender.sensors.send(JSON.stringify({ type: 'sensor-video', version: 1, seq, time,
      rgb: { width: 160, height: 90, jpeg: sender.jpeg } }));
  }, 50);
  const canvas = viewport.getByLabel('Live phone camera feed', { exact: true });
  const setBody = (enabled: boolean) => page.evaluate(async enabled => {
    const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.setBodyTracking(enabled);
  }, enabled);
  try {
    await expect.poll(() => white(canvas, 91, 21)).toBe(true);
    expect((await phoneState(page)).bodyTracking).toBe(false);
    expect(await setBody(true)).toBe(true);
    await expect.poll(() => amber(canvas, 91, 21)).toBe(true);
    video = false;
    await expect.poll(() => white(canvas, 91, 21)).toBe(true);
    video = true; await expect.poll(() => amber(canvas, 91, 21)).toBe(true);
    expect(await setBody(false)).toBe(true);
    await expect.poll(() => white(canvas, 91, 21)).toBe(true);
    expect(await phoneState(page)).toMatchObject({ aligned: false, mode: 'camera', handTracking: false, bodyTracking: false });
    const editor = await page.evaluate(async () => { const path = '/src/core/store.ts'; const state = (await import(path)).studio.get(); return { preview: state.preview, phoneControl: state.phoneControl }; });
    expect(editor).toEqual({ preview: null, phoneControl: false });
  } finally {
    clearInterval(timer); sender.sensors.close(); sender.phone.close(); await disconnectPhone(page);
  }
});
