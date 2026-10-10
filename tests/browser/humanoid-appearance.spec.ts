import { expect, test, type Page } from '@playwright/test';
import { panoramaPng } from '../fixtures/skybox';

async function project(page: Page) { return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); }); }
async function open(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.selectObject('humanoid'); });
  await expect(page.getByLabel('Humanoid appearance preset')).toBeVisible();
}
test('edits, uploads, saves, reloads and reuses a character appearance independently', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await open(page);
  await page.getByLabel('Humanoid appearance preset').selectOption('graphite');
  await page.getByLabel('Humanoid body color').fill('#c02828');
  await page.getByLabel('Humanoid accent color').fill('#33bb77');
  const colored = (await project(page)).objects[0].appearance;
  expect(colored).toEqual({ preset: 'graphite', bodyColor: '#c02828', accentColor: '#33bb77' });
  await page.getByLabel('Humanoid body texture', { exact: true }).setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: panoramaPng() });
  await expect(page.getByRole('button', { name: 'Remove texture', exact: true })).toBeVisible();
  await expect(page.locator('.humanoid-status')).toHaveCount(0);
  const textured = (await project(page)).objects[0].appearance;
  expect(textured.textureAssetId).toBeTruthy();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await project(page)).objects[0].appearance).toEqual(colored);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await page.getByText('Object details', { exact: true }).click();
  await page.getByRole('button', { name: 'Save object', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save object', exact: true })).toBeEnabled();
  await page.evaluate(async () => { const s = '/src/core/store.ts', a = '/src/core/api.ts'; await (await import(a)).api.saveProject((await import(s)).studio.get().project); });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await project(page)).objects[0].appearance).toEqual(textured);
  await page.evaluate(async () => { const s = '/src/core/store.ts', p = '/src/core/project.ts'; const { studio } = await import(s); studio.spawn({ ...(await import(p)).makeObject('humanoid'), id: 'second-person', name: 'Second person', position: [2, 0, 0] }); });
  await page.getByLabel('Humanoid appearance preset').selectOption('clay');
  expect((await project(page)).objects[0].appearance).toEqual(textured);
  expect((await project(page)).objects[1].appearance).toEqual({ preset: 'clay' });
  await page.screenshot({ path: 'test-results/humanoid-appearance.png' });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.selectObject('humanoid'); studio.removeObject(); });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('library');
  await page.getByLabel('Saved object', { exact: true }).selectOption({ label: 'Mannequin' });
  await page.getByRole('button', { name: 'Add to scene', exact: true }).click();
  expect((await project(page)).objects.at(-1).appearance).toEqual(textured);
  await page.getByRole('button', { name: 'Reset appearance', exact: true }).click();
  expect((await project(page)).objects.at(-1).appearance).toBeUndefined();
  await page.getByLabel('Humanoid body texture', { exact: true }).setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('broken') });
  await expect(page.getByRole('alert')).toBeVisible();
  expect((await project(page)).objects.at(-1).appearance).toBeUndefined();
  expect(errors).toEqual([]);
});

test('renders the texture in Director, project thumbnails and exported video', async ({ page }, testInfo) => {
  await open(page);
  await page.getByLabel('Humanoid body texture', { exact: true }).setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: panoramaPng() });
  await expect(page.getByRole('button', { name: 'Remove texture', exact: true })).toBeVisible();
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

test('a late upload never changes a different character', async ({ page }) => {
  await open(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/assets?role=texture', async route => { await hold; await route.continue(); });
  const requested = page.waitForRequest('**/api/assets?role=texture');
  await page.getByLabel('Humanoid body texture', { exact: true }).setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: panoramaPng() });
  await requested;
  await page.evaluate(async () => { const s = '/src/core/store.ts', p = '/src/core/project.ts'; (await import(s)).studio.spawn({ ...(await import(p)).makeObject('humanoid'), id: 'other' }); });
  const completed = page.waitForResponse('**/api/assets?role=texture'); release(); await completed;
  await expect(page.getByLabel('Humanoid appearance preset')).toHaveValue('mannequin');
  expect((await project(page)).objects.every((object: { appearance?: unknown }) => object.appearance === undefined)).toBe(true);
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
  await page.getByRole('button', { name: 'Reset appearance', exact: true }).click();
  await expect(page.locator('.humanoid-status')).toHaveCount(0);
  const restored = await page.evaluate(async () => { const d = '/src/scene/directorCapture.ts'; return (await import(d)).captureDirectorFrame().image; });
  expect(restored).toMatch(/^data:image\/jpeg/);
});
