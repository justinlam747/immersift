import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';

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
    await expect(feed.getByRole('status')).toHaveText('Live phone feed');
    await expect.poll(async () => { const [r, g, b] = await pixel(); return r > 180 && g < 50 && b < 50; }).toBe(true);
    age = 1000; await expect(feed.getByRole('status')).toHaveText('Phone feed paused');
    age = 5; await expect(feed.getByRole('status')).toHaveText('Live phone feed');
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
