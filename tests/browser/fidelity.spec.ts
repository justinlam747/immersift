import { expect, test } from '@playwright/test';
test.use({ deviceScaleFactor: 2 });

test('preview quality changes the drawing buffer without changing the scene framing', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const quality = page.getByRole('combobox', { name: 'Preview quality', exact: true });
  await expect(quality).toHaveValue('high');
  const canvas = page.locator('.viewport canvas').first();
  const size = () => canvas.evaluate((element: HTMLCanvasElement) => ({ width: element.width, height: element.height, cssWidth: element.clientWidth, cssHeight: element.clientHeight }));
  const high = await size();
  await quality.selectOption('performance');
  await expect.poll(async () => (await size()).width).toBeLessThan(high.width);
  const low = await size();
  expect(low.cssWidth).toBe(high.cssWidth); expect(low.cssHeight).toBe(high.cssHeight);
  await quality.selectOption('high');
  await expect.poll(async () => (await size()).width).toBe(high.width);
});

test('full HD portrait export retains its resolution through server storage', async ({ page }) => {
  test.setTimeout(120000);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const result = await page.evaluate(async () => {
    const projectPath = '/src/core/project.ts', exportPath = '/src/scene/guideExport.ts', apiPath = '/src/core/api.ts';
    const { makeProject, makeCamera } = await import(projectPath);
    const { exportGuide } = await import(exportPath), { api } = await import(apiPath);
    const exported = await exportGuide({ project: { ...makeProject(), camera: makeCamera() }, duration: .5, fps: 24, resolution: '1080p', aspectRatio: '9:16' });
    const url = URL.createObjectURL(exported.blob), video = document.createElement('video');
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Cannot decode full HD export')); video.src = url; video.load(); });
      const asset = await api.upload(exported.blob, 'guide', .5, { fps: 24, aspectRatio: '9:16', resolution: '1080p' });
      return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, savedWidth: asset.width, savedHeight: asset.height };
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
  });
  expect(result).toMatchObject({ width: 1080, height: 1920, savedWidth: 1080, savedHeight: 1920 });
  expect(result.duration).toBeCloseTo(.5, 2);
});
