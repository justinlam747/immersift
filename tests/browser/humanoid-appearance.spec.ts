import { expect, test, type Page } from '@playwright/test';
import { panoramaPng } from '../fixtures/skybox';

async function project(page: Page) { return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); }); }
async function open(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.selectObject('humanoid'); });
  await expect(page.getByRole('complementary', { name: 'Pose controls' })).toBeVisible();
}
async function applyTexture(page: Page) {
  const response = await page.request.post('/api/assets?role=texture', { headers: { 'Content-Type': 'image/png' }, data: panoramaPng() });
  expect(response.ok()).toBe(true);
  const asset = await response.json();
  await page.evaluate(async id => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.object({ appearance: { preset: 'graphite', bodyColor: '#ffffff', accentColor: '#33bb77', textureAssetId: id } }); }, asset.id);
}

test('the default humanoid is neutral clay in both rendered and solid views', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
  await expect(viewport).toHaveAttribute('aria-busy', 'false');
  const original = await project(page);
  for (const mode of ['Rendered', 'Solid']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    await expect(viewport).toHaveAttribute('data-render-mode', mode.toLowerCase());
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const screenshot = await page.getByLabel('Interactive 3D character viewport', { exact: true }).screenshot({ path: info.outputPath(`default-clay-${mode.toLowerCase()}.png`) });
    const blue = await page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      // Inspect the centered model, excluding overlaid toolbar text/icons.
      const pixels = context.getImageData(Math.floor(canvas.width * .25), Math.floor(canvas.height * .12), Math.floor(canvas.width * .5), Math.floor(canvas.height * .72)).data;
      let count = 0;
      for (let index = 0; index < pixels.length; index += 4) if (pixels[index + 2] > 80 && pixels[index + 2] > pixels[index] * 1.2 && pixels[index + 2] > pixels[index + 1] * 1.05 && pixels[index + 2] - pixels[index] > 20) count++;
      return count;
    }, `data:image/png;base64,${screenshot.toString('base64')}`);
    expect(blue).toBeLessThan(10);
  }
  expect(await project(page)).toEqual(original); expect(errors).toEqual([]);
});

test('Objects panel edits humanoid colors while preserving its texture', async ({ page }) => {
  await open(page);
  await applyTexture(page);
  const before = (await project(page)).objects[0].appearance;
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Scene objects' });
  await panel.getByLabel('Humanoid body color').fill('#cc5522');
  await panel.getByLabel('Humanoid accent color').fill('#335544');
  expect((await project(page)).objects[0].appearance).toEqual({ ...before, bodyColor: '#cc5522', accentColor: '#335544' });
  await panel.getByLabel('New object type').selectOption('box');
  await panel.getByRole('button', { name: 'Add box', exact: true }).click();
  await expect(panel.getByLabel('Humanoid body color')).toHaveCount(0);
});

test('the compact inspector preserves saved character appearance through reload and reuse', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await open(page);
  const inspector = page.getByRole('complementary', { name: 'Pose controls' });
  await expect(inspector.locator('.object-details')).toBeVisible();
  await expect(inspector.getByLabel('Pose time')).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: /Add key|Update key/ })).toHaveCount(0);
  await expect(inspector.locator('input[type="color"], input[type="file"]')).toHaveCount(0);
  await expect(inspector.getByLabel('Humanoid appearance preset')).toHaveCount(0);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ appearance: { preset: 'graphite', bodyColor: '#c02828', accentColor: '#33bb77' } }); });
  const colored = (await project(page)).objects[0].appearance;
  await applyTexture(page);
  await expect(page.locator('.humanoid-status')).toHaveCount(0);
  const textured = (await project(page)).objects[0].appearance;
  expect(textured.textureAssetId).toBeTruthy();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await project(page)).objects[0].appearance).toEqual(colored);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.locator('.object-details')).toBeVisible();
  await page.getByRole('button', { name: 'Save object', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save object', exact: true })).toBeEnabled();
  await page.evaluate(async () => { const s = '/src/core/store.ts', a = '/src/core/api.ts'; await (await import(a)).api.saveProject((await import(s)).studio.get().project); });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await project(page)).objects[0].appearance).toEqual(textured);
  await page.evaluate(async () => { const s = '/src/core/store.ts', p = '/src/core/project.ts'; const { studio } = await import(s); studio.spawn({ ...(await import(p)).makeObject('humanoid'), id: 'second-person', name: 'Second person', position: [2, 0, 0] }); });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ appearance: { preset: 'clay' } }); });
  expect((await project(page)).objects[0].appearance).toEqual(textured);
  expect((await project(page)).objects[1].appearance).toEqual({ preset: 'clay' });
  await page.screenshot({ path: 'test-results/humanoid-appearance.png' });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.selectObject('humanoid'); studio.removeObject(); });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('library');
  await page.getByLabel('Saved object', { exact: true }).selectOption({ label: 'Mannequin' });
  await page.getByRole('button', { name: 'Add to scene', exact: true }).click();
  expect((await project(page)).objects.at(-1).appearance).toEqual(textured);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ appearance: undefined }); });
  expect((await project(page)).objects.at(-1).appearance).toBeUndefined();
  expect(errors).toEqual([]);
});

test('renders the texture in Director, project thumbnails and exported video', async ({ page }, testInfo) => {
  await open(page);
  await applyTexture(page);
  await page.evaluate(async () => {
    const s = '/src/core/store.ts'; const { studio } = await import(s), current = studio.get().project;
    studio.import(JSON.stringify({ ...current, duration: 2, camera: { position: [0, 1, 4], rotation: [0, 0, 0] } }));
    studio.patch({ camera: 'shot', selectionActive: false });
  });
  await expect(page.locator('.humanoid-status')).toHaveCount(0);
  const counts = await page.evaluate(async () => {
    const s = '/src/core/store.ts', d = '/src/scene/directorCapture.ts', p = '/src/core/projectPreview.ts', r = '/src/scene/projectPreview.ts', g = '/src/scene/guideExport.ts';
    const project = (await import(s)).studio.get().project;
    const director = (await import(d)).captureDirectorFrame();
    const thumbnail = await (await import(r)).renderProjectPreview('humanoid-texture-test', (await import(p)).projectPreview(project), new AbortController().signal);
    const bluePixels = (source: CanvasImageSource, width: number, height: number) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(source, 0, 0, width, height); const pixels = ctx.getImageData(0, 0, width, height).data;
      let count = 0; for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 2] > pixels[i] * 1.7 && pixels[i + 2] > 100) count++; return count;
    };
    const values = await Promise.all([director.image, thumbnail].map(async src => { const image = new Image(); image.src = src; await image.decode(); return bluePixels(image, image.width, image.height); }));
    const guide = await (await import(g)).exportGuide();
    const url = URL.createObjectURL(guide.blob), video = document.createElement('video'); video.muted = true;
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Guide decode failed')); video.src = url; });
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .2; });
      values.push(bluePixels(video, video.videoWidth, video.videoHeight));
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    return { values, director: director.image, thumbnail };
  });
  await testInfo.attach('Director frame', { body: Buffer.from(counts.director.split(',')[1], 'base64'), contentType: 'image/jpeg' });
  await testInfo.attach('Project thumbnail', { body: Buffer.from(counts.thumbnail.split(',')[1], 'base64'), contentType: 'image/jpeg' });
  for (const count of counts.values) expect(count, JSON.stringify(counts.values)).toBeGreaterThan(1000);
});

test('missing textures block captures until the appearance is reset', async ({ page }) => {
  await open(page);
  await page.route('**/api/assets/missing-skin/file', route => route.fulfill({ status: 404, body: 'Missing texture' }));
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ appearance: { preset: 'clay', textureAssetId: 'missing-skin' } }); });
  await expect(page.locator('.humanoid-status')).toContainText('could not load');
  const errors = await page.evaluate(async () => {
    const d = '/src/scene/directorCapture.ts', g = '/src/scene/guideExport.ts';
    const errors: string[] = [];
    try { (await import(d)).captureDirectorFrame(); } catch (error) { errors.push((error as Error).message); }
    try { await (await import(g)).exportGuide(); } catch (error) { errors.push((error as Error).message); }
    return errors;
  });
  expect(errors).toHaveLength(2); for (const error of errors) expect(error).toContain('could not load');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ appearance: undefined }); });
  await expect(page.locator('.humanoid-status')).toHaveCount(0);
  const restored = await page.evaluate(async () => { const d = '/src/scene/directorCapture.ts'; return (await import(d)).captureDirectorFrame().image; });
  expect(restored).toMatch(/^data:image\/jpeg/);
});
