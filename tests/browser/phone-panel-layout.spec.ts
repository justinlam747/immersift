import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';

async function openPanel(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Phone mapping', exact: true });
  await expect(panel.getByRole('img', { name: 'iPhone pairing QR code' })).toBeVisible();
  return panel;
}

for (const mobile of [false, true]) test(`phone sidebar has one top preview, focused capture controls and scrollable settings${mobile ? ' on mobile' : ''}`, async ({ page }, info) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const panel = await openPanel(page), settings = panel.locator('.phone-bottom-settings');
  const preview = panel.getByRole('region', { name: 'Phone preview and pairing', exact: true });
  const previewBox = (await preview.boundingBox())!, pickerBox = (await panel.locator('.phone-mapping-picker').boundingBox())!;
  expect(previewBox.y).toBeLessThan(pickerBox.y);
  await expect(settings).not.toHaveAttribute('open', '');
  await expect(panel.getByRole('combobox', { name: 'Preview quality', exact: true })).toBeHidden();
  await panel.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await expect(panel.getByRole('region', { name: 'Walking settings', exact: true })).toBeVisible();
  await panel.locator('.phone-reach-details > summary').click();
  await expect(panel.getByRole('button', { name: 'Add test cup', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('combobox', { name: 'Grab object', exact: true })).toHaveCount(0);
  await panel.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
  await panel.getByRole('button', { name: 'Motion capture', exact: true }).click();
  await expect(panel.getByRole('region', { name: 'Full-body posing', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Add squishy ball', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('checkbox', { name: 'Hand tracking', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('region', { name: 'Walking settings', exact: true })).toHaveCount(0);
  expect(await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get().handTracking; })).toBe(false);
  await settings.locator('summary').click();
  await expect(panel.getByRole('combobox', { name: 'Preview quality', exact: true })).toHaveValue('high');
  await expect(panel.getByRole('combobox', { name: 'Preview frame rate', exact: true })).toHaveValue('60');
  const scroller = panel.locator('.phone-mapping-scroll');
  await expect(scroller).toHaveCSS('overflow-y', 'auto');
  await expect(scroller).toHaveCSS('scrollbar-width', 'none');
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect(await scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await scroller.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const fonts = await panel.locator('.button').evaluateAll(buttons => buttons.map(button => getComputedStyle(button).fontSize));
  expect(new Set(fonts)).toEqual(new Set(['12px']));
  await scroller.evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: info.outputPath('phone-pairing.png') });
});

test('pairing QR changes to a single live preview and returns when the phone leaves', async ({ page }, info) => {
  let seq = 0;
  await page.route('**/api/phone/*/sensors', async route => {
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
      const context = canvas.getContext('2d')!; context.fillStyle = '#d2140f'; context.fillRect(0, 0, 160, 90);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await route.fulfill({ json: { video: { type: 'sensor-video', version: 1, seq: ++seq, time: seq / 30, rgb: { width: 160, height: 90, jpeg } }, videoAgeMs: 5, segmentation: { state: 'disabled', message: 'Segmentation disabled' } } });
  });
  const panel = await openPanel(page);
  const code = await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get().pairing!.code; });
  const phone = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  try {
    await once(phone, 'open');
    await expect(panel.getByRole('img', { name: 'iPhone pairing QR code' })).toHaveCount(0);
    await expect(panel.getByLabel('Live phone camera feed', { exact: true })).toBeVisible();
    await expect(panel.getByText(/^Phone disconnected/)).toHaveCount(0);
    await expect(panel.locator('canvas')).toHaveCount(1);
    await expect.poll(() => panel.locator('canvas').evaluate((element: HTMLCanvasElement) => {
      const [r, g, b, a] = element.getContext('2d')!.getImageData(80, 45, 1, 1).data;
      return r > 180 && g < 50 && b < 50 && a === 255;
    })).toBe(true);
    await page.screenshot({ path: info.outputPath('phone-connected.png') });
    phone.close(); await once(phone, 'close');
    await expect(panel.getByRole('img', { name: 'iPhone pairing QR code' })).toBeVisible();
    await expect(panel.locator('canvas')).toHaveCount(0);
  } finally {
    phone.close();
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});

test('a paused phone recording can still be stopped and saved from the sidebar', async ({ page }) => {
  const panel = await openPanel(page);
  const state = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get(); });
  const phone = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${(await state()).pairing!.code}`);
  await once(phone, 'open');
  let seq = 0;
  const timer = setInterval(() => {
    if (phone.readyState === WebSocket.OPEN) phone.send(JSON.stringify({ type: 'pose', version: 1, seq: ++seq, time: seq / 30, tracking: 'normal', position: [seq / 100, 0, 0], quaternion: [0, 0, 0, 1] }));
  }, 34);
  try {
    await expect.poll(async () => (await state()).tracking).toBe('normal');
    await panel.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await state()).aligned).toBe(true);
    await panel.getByRole('button', { name: 'Record movement', exact: true }).click();
    await expect.poll(async () => (await state()).elapsed).toBeGreaterThan(.25);
    await panel.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(async () => (await state()).paused).toBe(true);
    const save = panel.getByRole('button', { name: /^Stop & save/ });
    await expect(save).toBeEnabled(); await save.click();
    await expect.poll(async () => (await state()).recording).toBe(false);
    expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.cameraTakes?.length; })).toBe(1);
  } finally {
    clearInterval(timer); phone.close();
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});
