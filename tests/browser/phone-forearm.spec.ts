import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { PhoneCameraState } from '../../src/scene/phoneCamera';
import { reachHandPacket } from '../fixtures/reachHands';

async function phoneState(page: Page): Promise<PhoneCameraState> {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts';
    return (await import(path)).phoneCamera.get();
  });
}

test('desktop MediaPipe Pose worker loads local assets and processes RGB without an elbow', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  const result = await page.evaluate(async () => {
    const path = '/src/scene/forearmTracker.ts';
    const { createForearmTracker } = await import(path);
    const tracker = createForearmTracker();
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 160, 90);
    const image = new Image(); image.src = canvas.toDataURL(); await image.decode();
    try {
      const deadline = performance.now() + 45_000;
      while (!tracker.current() && !tracker.status().includes('unavailable') && performance.now() < deadline) {
        tracker.request(image, { key: 'blank-rgb', time: 1 });
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      return { status: tracker.status(), observation: tracker.current() };
    } finally { tracker.dispose(); }
  });
  expect(result.status).toMatch(/^MediaPipe Pose · (GPU|CPU)$/);
  expect(navigations).toBe(0);
  expect(result.observation).toMatchObject({ key: 'blank-rgb', time: 1, arms: [] });
  expect(result.observation!.inferenceMs).toBeGreaterThanOrEqual(0);
});

test('sidebar forearm overlay follows visible observations and toggles without changing POV mapping', async ({ page }) => {
  await page.route('**/forearmTracking.worker.ts*', route => route.fulfill({ contentType: 'application/javascript', body: `
    self.postMessage({type:'ready',delegate:'GPU'});
    self.onmessage = ({data}) => {
      data.image.close();
      self.postMessage({type:'result',id:data.id,observation:{key:data.key,time:data.time,
        arms:[{wrist:[.5,.5],elbow:[.75,.8],confidence:.95}],inferenceMs:4}});
    };
  ` }));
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
  let seq = 0, observations = true;
  const timer = setInterval(() => {
    const time = ++seq / 20;
    if (phone.readyState !== WebSocket.OPEN) return;
    phone.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    if (!observations) return;
    phone.send(JSON.stringify(reachHandPacket(seq, time - .05, 0, 'Left', [0, 0, -.5])));
    if (sensors.readyState === WebSocket.OPEN) sensors.send(JSON.stringify({ type: 'sensor-video', version: 1, seq, time,
      rgb: { width: 160, height: 90, jpeg } }));
  }, 50);
  const canvas = controls.getByLabel('Live hand camera feed', { exact: true });
  const pixel = () => canvas.evaluate((element: HTMLCanvasElement) => Array.from(element.getContext('2d')!.getImageData(120, 72, 1, 1).data));
  const amber = async () => { const rgb = await pixel(); return rgb[0] > 220 && rgb[1] > 140 && rgb[1] < 220 && rgb[2] < 140; };
  const white = async () => (await pixel()).slice(0, 3).every(value => value > 240);
  try {
    await expect.poll(async () => (await phoneState(page)).tracking).toBe('normal');
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneState(page)).aligned).toBe(true);
    const settings = await phoneState(page);
    const toggle = controls.getByRole('button', { name: 'Forearm tracking', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(amber).toBe(true);
    await expect(controls.getByLabel('Forearm tracking status', { exact: true })).toHaveText('Left forearm detected · MediaPipe Pose');
    await toggle.click(); await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(white).toBe(true);
    await expect(controls.getByLabel('Forearm tracking status', { exact: true })).toHaveText('Forearm tracking off');
    await toggle.click(); await expect.poll(amber).toBe(true);
    observations = false;
    await expect.poll(white).toBe(true);
    await expect(controls.getByLabel('Forearm tracking status', { exact: true })).toHaveText('No confident visible elbow / wrist match');
    expect(await phoneState(page)).toMatchObject({ aligned: true, mode: 'pov', targetId: settings.targetId,
      handTracking: true, handInput: settings.handInput, trackedHand: settings.trackedHand, handFilter: settings.handFilter });
    const mapped = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; return !!(await import(path)).phoneCamera.pov();
    });
    expect(mapped).toBe(true);
  } finally {
    clearInterval(timer); sensors.close(); phone.close();
    if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});
