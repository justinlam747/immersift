import { test, expect } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });

test('builds, previews, films, saves and reuses a Gaussian filming set', async ({ page }) => {
  test.setTimeout(120000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const pixelRatio = () => page.locator('canvas[aria-label="Interactive 3D character viewport"]').evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.clientWidth);
  await expect.poll(pixelRatio).toBe(2);
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
  await page.getByLabel('Set description').fill('CLARIFY_SET');
  await page.getByRole('button', { name: 'Plan set', exact: true }).click();
  await expect(page.getByText('Should this workshop be modern or rustic?', { exact: true })).toBeVisible();
  await page.getByLabel('Set description').fill('A furnished workshop with an editable workbench');
  await page.getByRole('button', { name: 'Plan set', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Generate set', exact: true })).toBeVisible();
  await page.evaluate(async () => { const s = '/src/core/store.ts'; (await import(s)).studio.object({ name: 'Performer' }); });
  await page.getByRole('button', { name: 'Refresh & review', exact: true }).click();
  await page.getByRole('button', { name: 'Generate set', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Apply set', exact: true })).toBeVisible();
  const project = () => page.evaluate(async () => { const s = '/src/core/store.ts'; return (await import(s)).studio.get().project; });
  expect((await project()).environment).toBeUndefined();
  await page.getByRole('button', { name: 'Preview set', exact: true }).click();
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  expect((await project()).environment).toBeUndefined();
  await page.getByText('Edit transforms', { exact: true }).click();
  await page.getByLabel('Environment position X').fill('0.2');
  await page.getByLabel('Workbench position X').fill('2.4');
  await page.getByRole('button', { name: 'End preview', exact: true }).click();
  await page.getByRole('button', { name: 'Apply set', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove environment', exact: true })).toBeVisible();
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  const original = await project(); expect(original.objects).toHaveLength(2); expect(original.environment.position[0]).toBe(.2); expect(original.objects.find((o: { name: string }) => o.name === 'Workbench').position[0]).toBe(2.4);
  await expect.poll(pixelRatio).toBe(1);
  const captures = await page.evaluate(async () => {
    const d = '/src/scene/directorCapture.ts', s = '/src/core/store.ts', p = '/src/core/projectPreview.ts', r = '/src/scene/projectPreview.ts';
    const studio = (await import(s)).studio; studio.patch({ camera: 'shot' });
    const director = await import(d); await director.prepareDirectorFrame(); const frame = director.captureDirectorFrame();
    const thumb = await (await import(r)).renderProjectPreview('environment-test', (await import(p)).projectPreview(studio.get().project), new AbortController().signal);
    return Promise.all([frame.image, thumb].map(async source => {
      const image = new Image(); image.src = source; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0); return Array.from(ctx.getImageData(image.width * .5, image.height * .2, 1, 1).data);
    }));
  });
  for (const color of captures) expect(color[2]).toBeGreaterThan(color[0] + 30);
  await page.evaluate(async () => { const s = '/src/core/store.ts'; const { studio } = await import(s); const current = studio.get().project; studio.import(JSON.stringify({ ...current, tracks: [{ objectId: '__shot_camera__', target: 'model', channel: 'position', keys: [{ id: 'camera-first', time: 0, value: [0, 1.4, 4], ease: 'linear' }, { id: 'camera-last', time: 5, value: [.5, 1.4, 4], ease: 'linear' }] }] })); });
  const guide = await page.evaluate(async () => {
    const g = '/src/scene/guideExport.ts'; const { blob } = await (await import(g)).exportGuide();
    const video = document.createElement('video'), url = URL.createObjectURL(blob); video.muted = true;
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Guide decode failed')); video.src = url; });
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .3; });
      const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight; const ctx = canvas.getContext('2d')!; ctx.drawImage(video, 0, 0);
      return { color: Array.from(ctx.getImageData(canvas.width * .5, canvas.height * .2, 1, 1).data), width: canvas.width, height: canvas.height };
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
  });
  expect(guide.color[2]).toBeGreaterThan(guide.color[0] + 30);
  expect([guide.width, guide.height]).toEqual([1280, 720]);
  await page.getByLabel('Set name', { exact: true }).fill('Workshop template');
  await page.getByRole('button', { name: 'Save current set', exact: true }).click();
  await expect(page.locator('.saved-set')).toContainText('Workshop template');
  await page.getByRole('region', { name: 'Object preview', exact: true }).scrollIntoViewIfNeeded();
  await page.locator('.objects-content').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: 'test-results/environment-panel-desktop.png' });
  await page.getByRole('button', { name: 'Create shot', exact: true }).click();
  await expect.poll(async () => (await project()).id).not.toBe(original.id);
  const shot = await project(); expect(shot.environment.assetId).toBe(original.environment.assetId); expect(shot.objects[0].id).not.toBe(original.objects[0].id); expect(shot.tracks).toEqual([]);
  await page.getByText('Edit transforms', { exact: true }).click();
  await page.getByLabel('Environment scale').fill('1.2');
  await page.evaluate(async () => { const s = '/src/core/store.ts'; (await import(s)).studio.undo(); });
  expect((await project()).environment.scale).toBe(1);
  await page.evaluate(async () => { const s = '/src/core/store.ts'; (await import(s)).studio.redo(); });
  await page.reload();
  await expect.poll(async () => (await project()).environment.scale).toBe(1.2);
  await page.screenshot({ path: 'test-results/environment-set.png' });
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('region', { name: 'Object preview', exact: true }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/environment-panel-mobile.png' });
  await page.getByRole('button', { name: 'Remove environment', exact: true }).click();
  await expect.poll(pixelRatio).toBe(2);
  expect(errors).toEqual([]);
});
