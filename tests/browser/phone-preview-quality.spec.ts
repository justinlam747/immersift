import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { imageSize } from 'image-size';

async function openPanel(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Phone mapping' });
  await expect(panel.getByRole('img', { name: 'iPhone pairing QR code' })).toBeVisible();
  await panel.locator('.phone-bottom-settings > summary').click();
  return panel;
}
async function connect(page: Page) {
  await page.getByRole('button', { name: 'Manual connection', exact: true }).click();
  const code = await page.locator('.phone-pairing strong').innerText();
  const phone = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(phone, 'open');
  await expect(page.getByText('iPhone paired.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Camera view', exact: true }).click();
  return phone;
}

for (const mobile of [false, true]) test(`preview choices are available before pairing and retained per phone${mobile ? ' on mobile' : ''}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const panel = await openPanel(page);
  await expect(page.getByRole('combobox', { name: 'Preview mode', exact: true })).toHaveCount(0);
  await panel.getByRole('combobox', { name: 'Preview quality', exact: true }).selectOption('high');
  await panel.getByRole('combobox', { name: 'Preview frame rate', exact: true }).selectOption('30');
  await panel.getByRole('button', { name: 'New pairing code', exact: true }).click();
  await expect(panel.getByRole('img', { name: 'iPhone pairing QR code' })).toBeVisible();
  await expect(panel.getByRole('combobox', { name: 'Preview quality', exact: true })).toHaveValue('high');
  await expect(panel.getByRole('combobox', { name: 'Preview frame rate', exact: true })).toHaveValue('30');
  const first = await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).inputValue();
  await panel.getByRole('button', { name: 'Add phone', exact: true }).click();
  await expect(panel.getByRole('combobox', { name: 'Mapped phone', exact: true })).not.toHaveValue(first);
  await panel.locator('.phone-bottom-settings > summary').click();
  await expect(panel.getByRole('combobox', { name: 'Preview frame rate', exact: true })).toHaveValue('60');
  await expect(panel.getByRole('combobox', { name: 'Preview quality', exact: true })).toHaveValue('high');
  await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).selectOption(first);
  await panel.locator('.phone-bottom-settings > summary').click();
  await expect(panel.getByRole('combobox', { name: 'Preview frame rate', exact: true })).toHaveValue('30');
  await expect(panel.getByRole('combobox', { name: 'Preview quality', exact: true })).toHaveValue('high');
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: `test-results/phone-preview-quality-${mobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
});

test('JPEG quality changes decoded stream resolution while the phone stays paired', async ({ page }) => {
  await openPanel(page);
  const phone = await connect(page);
  await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('jpeg'); });
  let dimensions: { width?: number; height?: number } = {};
  phone.on('message', (data, binary) => { if (binary) dimensions = imageSize(Buffer.from(data as Buffer)); });
  try {
    for (const [quality, width, height] of [['standard', 480, 270], ['high', 640, 360], ['low', 320, 180]] as const) {
      await page.getByRole('combobox', { name: 'Preview quality', exact: true }).selectOption(quality);
      await expect.poll(() => [dimensions.width, dimensions.height]).toEqual([width, height]);
      await expect(page.getByText('iPhone paired.', { exact: true })).toBeVisible();
    }
  } finally { phone.close(); }
});

test('WebRTC quality and frame rate apply to the negotiated video and switch back to JPEG', async ({ page, browser }) => {
  test.setTimeout(90000);
  await openPanel(page);
  const phone = await connect(page), receiver = await browser.newPage();
  const errors: string[] = [];
  receiver.on('pageerror', error => errors.push(error.message));
  await receiver.exposeFunction('nativeMessage', (message: { type: string }) => {
    phone.send(JSON.stringify(message.type === 'receiver-ready' ? { type: 'preview-ready', version: 1 } : message));
  });
  await receiver.addInitScript(() => {
    Object.assign(window, { webkit: { messageHandlers: { receiver: { postMessage: (value: unknown) => (window as unknown as { nativeMessage(value: unknown): void }).nativeMessage(value) } } } });
  });
  phone.on('message', (data, binary) => {
    const message = binary ? { type: 'jpeg', data: data.toString('base64') } : JSON.parse(data.toString());
    if (['jpeg', 'preview-config', 'signal', 'render-stats'].includes(message.type)) void receiver.evaluate(value => window.receiver.accept(value), message).catch(() => {});
  });
  try {
    await receiver.goto(new URL('/phone-receiver.html', page.url()).href);
    await expect(page.getByRole('combobox', { name: 'Preview mode', exact: true })).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Preview frame rate', exact: true }).selectOption('30');
    for (const [quality, width, height] of [['high', 1280, 720], ['low', 640, 360]] as const) {
      await page.getByRole('combobox', { name: 'Preview quality', exact: true }).selectOption(quality);
      await expect.poll(() => receiver.locator('video').evaluate(element => { const video = element as HTMLVideoElement; return [video.videoWidth, video.videoHeight]; }), { timeout: 20000 }).toEqual([width, height]);
      await expect(page.getByText(`WebRTC · ${width}×${height} · 30 fps target`, { exact: true })).toBeVisible();
      await expect(page.getByText('iPhone paired.', { exact: true })).toBeVisible();
    }
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('jpeg'); });
    await expect(receiver.locator('#video')).toBeHidden();
    await expect.poll(() => receiver.locator('#jpeg').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(320);
    expect(await receiver.locator('video').evaluate(video => (video as HTMLVideoElement).srcObject)).toBeNull();
    expect(errors).toEqual([]);
  } finally { phone.close(); await receiver.close(); }
});
