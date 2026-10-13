import { expect, test, type Page } from '@playwright/test';
import { panoramaHdr, panoramaPng, panoramaExr } from '../fixtures/skybox';

async function state(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); });
}
test('imports, adjusts, captures, persists, replaces and removes panoramas', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
  await expect(page.getByRole('button', { name: 'Add skybox', exact: true })).toBeVisible();
  const file = page.getByLabel('Skybox file');
  await file.setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: panoramaPng() });
  await expect(page.getByText('blue.png', { exact: true })).toBeVisible();
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  await page.getByLabel('Skybox rotation').fill('90');
  await page.getByLabel('Skybox brightness').fill('1.5');
  await page.getByLabel('Light scene', { exact: true }).uncheck();
  await page.getByLabel('Show floor', { exact: true }).check();
  expect((await state(page)).skybox).toMatchObject({ rotation: 90, brightness: 1.5, lighting: false, showFloor: true });
  await page.getByLabel('Show floor', { exact: true }).uncheck();
  // A second renderer must see the same background as the viewport.
  const pixels = await page.evaluate(async () => {
    const path = '/src/scene/directorCapture.ts'; const frame = (await import(path)).captureDirectorFrame();
    const storePath = '/src/core/store.ts', previewPath = '/src/core/projectPreview.ts', renderPath = '/src/scene/projectPreview.ts';
    const project = (await import(storePath)).studio.get().project;
    const thumbnail = await (await import(renderPath)).renderProjectPreview('skybox-test', (await import(previewPath)).projectPreview(project), new AbortController().signal);
    return Promise.all([frame.image, thumbnail].map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0); return Array.from(ctx.getImageData(10, 10, 1, 1).data);
    }));
  });
  for (const pixel of pixels) expect(pixel[2]).toBeGreaterThan(pixel[0] + 30);
  const guide = await page.evaluate(async () => {
    const path = '/src/scene/guideExport.ts'; const result = await (await import(path)).exportGuide();
    const url = URL.createObjectURL(result.blob), video = document.createElement('video'); video.muted = true;
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Guide decode failed')); video.src = url; });
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .2; });
      const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(video, 0, 0);
      return { pixel: Array.from(ctx.getImageData(canvas.width / 2, canvas.height * .2, 1, 1).data), skybox: result.project.skybox };
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
  });
  expect(guide.pixel[2]).toBeGreaterThan(guide.pixel[0] + 30);
  expect(guide.skybox).toEqual((await state(page)).skybox);
  const imported = await state(page);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await state(page)).skybox).toEqual(imported.skybox);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
  await file.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: panoramaPng(4, 4) });
  await expect(page.getByRole('alert')).toContainText('2:1');
  expect((await state(page)).skybox).toEqual(imported.skybox);
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 4; canvas.height = 2;
    canvas.getContext('2d')!.fillRect(0, 0, 4, 2); return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  await file.setInputFiles({ name: 'night.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
  await expect(page.getByText('night.jpg', { exact: true })).toBeVisible();
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  for (const [name, buffer] of [['sun.hdr', panoramaHdr], ['sun.exr', panoramaExr()]] as const) {
    await file.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.locator('.skybox-status')).toHaveCount(0);
  }
  await page.screenshot({ path: 'test-results/skybox.png' });
  await page.getByRole('button', { name: 'Remove skybox', exact: true }).click();
  expect((await state(page)).skybox).toBeUndefined();
  expect(errors).toEqual([]);
});
