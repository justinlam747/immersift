import { expect, test, type Page } from '@playwright/test';
import { modelFixture } from '../fixtures/model';
import { panoramaPng } from '../fixtures/skybox';

async function project(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); });
}
async function open(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('object');
}
test('uploads, previews, sizes, adds, reuses and captures a textured object', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await open(page);
  await page.getByLabel('Object image', { exact: true }).setInputFiles({ name: 'Blue cabinet.png', mimeType: 'image/png', buffer: panoramaPng(64, 64) });
  await page.getByRole('button', { name: 'Generate 3D', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add to scene', exact: true })).toBeEnabled();
  await page.getByLabel('Generated object height').fill('1.5');
  await page.getByLabel('Generated object name').fill('Blue cabinet');
  await page.getByRole('button', { name: 'Add to scene', exact: true }).click();
  const generated = (await project(page)).objects.at(-1)!;
  expect(generated.dimensions).toEqual([.75, 1.5, .375]); expect(generated.modelAssetId).toBeTruthy();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect((await project(page)).objects).toHaveLength(1);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.redo(); });
  expect((await project(page)).objects.at(-1)!.modelAssetId).toBe(generated.modelAssetId);
  await page.evaluate(async () => { const s = '/src/core/store.ts', a = '/src/core/api.ts'; await (await import(a)).api.saveObject((await import(s)).studio.get().project.objects.at(-1)); });
  await page.getByRole('button', { name: 'Close objects panel' }).click();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('library');
  await page.getByLabel('Saved object', { exact: true }).selectOption({ label: 'Blue cabinet' });
  await page.getByRole('button', { name: 'Add to scene', exact: true }).click();
  expect((await project(page)).objects).toHaveLength(3);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await project(page)).objects.filter((o: { modelAssetId?: string }) => o.modelAssetId)).toHaveLength(2);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('object');
  await expect(page.getByRole('button', { name: 'Add to scene', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Add to scene', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/object-generation.png' });
  await page.getByRole('button', { name: 'Close objects panel' }).click();
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path), current = studio.get().project;
    const object = { ...current.objects.at(-1), position: [0, 0, 0] };
    studio.import(JSON.stringify({ ...current, duration: 2, objects: [object], tracks: [], camera: { position: [0, 1, 4], rotation: [0, 0, 0] } }));
  });
  await expect(page.locator('.viewport-notice')).toHaveCount(0);
  const captures = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', capturePath = '/src/scene/directorCapture.ts', previewPath = '/src/core/projectPreview.ts', renderPath = '/src/scene/projectPreview.ts', guidePath = '/src/scene/guideExport.ts';
    const state = (await import(storePath)).studio.get().project;
    const director = (await import(capturePath)).captureDirectorFrame();
    const thumbnail = await (await import(renderPath)).renderProjectPreview('model-capture-test', (await import(previewPath)).projectPreview(state), new AbortController().signal);
    const bluePixels = (source: CanvasImageSource, width: number, height: number) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(source, 0, 0, width, height); const data = ctx.getImageData(0, 0, width, height).data;
      let blue = 0; for (let i = 0; i < data.length; i += 4) if (data[i + 2] > data[i] * 1.5 && data[i + 2] > 90) blue++; return blue;
    };
    const values = await Promise.all([director.image, thumbnail].map(async src => { const image = new Image(); image.src = src; await image.decode(); return bluePixels(image, image.width, image.height); }));
    const guide = await (await import(guidePath)).exportGuide();
    const url = URL.createObjectURL(guide.blob), video = document.createElement('video'); video.muted = true;
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Guide decode failed')); video.src = url; });
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .2; });
      values.push(bluePixels(video, video.videoWidth, video.videoHeight));
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    return values;
  });
  captures.forEach((value, index) => expect(value, `capture ${index}`).toBeGreaterThan(100)); expect(errors).toEqual([]);
});

test('reviews text concepts before conversion and recovers a lost submission response', async ({ page }) => {
  await open(page);
  await page.getByLabel('Object source', { exact: true }).selectOption('text');
  await page.getByLabel('Object description').fill('A blue ceramic vase');
  let submissions = 0;
  await page.route('**/api/object-jobs', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    submissions++; const response = await route.fetch();
    if (submissions === 1) await route.abort('failed'); else await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Generate concept', exact: true }).click();
  await expect(page.getByAltText('Object source image')).toBeVisible();
  expect(submissions).toBe(1); expect((await project(page)).objects).toHaveLength(1);
  await page.getByRole('button', { name: 'Recover request' }).click();
  await page.getByRole('button', { name: 'Generate 3D', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add to scene', exact: true })).toBeEnabled();
  await page.reload(); await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('object');
  await expect(page.getByRole('button', { name: 'Add to scene', exact: true })).toBeEnabled();
  expect((await project(page)).objects).toHaveLength(1);
});

test('shows missing model errors and prevents incomplete guide exports', async ({ page }) => {
  await open(page); await page.getByRole('button', { name: 'Close objects panel' }).click();
  await page.evaluate(async () => {
    const s = '/src/core/store.ts', p = '/src/core/project.ts', { studio } = await import(s), { makeObject } = await import(p);
    studio.spawn({ ...makeObject('box'), modelAssetId: 'missing-model-browser-test' });
  });
  await expect(page.locator('.viewport-notice')).toBeVisible();
  await expect(page.locator('.viewport-notice')).toContainText('could not be loaded');
  const failure = await page.evaluate(async () => { const path = '/src/scene/guideExport.ts'; try { await (await import(path)).exportGuide(); return ''; } catch (error) { return (error as Error).message; } });
  expect(failure).toContain('could not be loaded');
});

test('restores an unsent request after reload without submitting it automatically', async ({ page }) => {
  await open(page); let submissions = 0;
  await page.route('**/api/object-jobs', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    submissions++; if (submissions === 1) return route.abort('failed'); return route.continue();
  });
  await page.getByLabel('Object source', { exact: true }).selectOption('text');
  await page.getByLabel('Object description').fill('A brass lamp');
  await page.getByRole('button', { name: 'Generate concept', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Recover request' })).toBeVisible();
  const before = await project(page);
  await page.reload(); await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('object');
  await expect(page.getByRole('button', { name: 'Recover request' })).toBeVisible();
  expect((await project(page)).id).toBe(before.id); expect(submissions).toBe(1);
  await page.getByRole('button', { name: 'Recover request' }).click();
  await expect(page.getByAltText('Object source image')).toBeVisible(); expect(submissions).toBe(2);
});

test('keeps a late generation response in its original project', async ({ page }) => {
  await open(page); const original = await project(page);
  let release: () => void = () => {}, received = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/object-jobs', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch(); received = true; await gate; await route.fulfill({ response });
  });
  await page.getByLabel('Object source', { exact: true }).selectOption('text');
  await page.getByLabel('Object description').fill('A wooden side table');
  await page.getByRole('button', { name: 'Generate concept', exact: true }).click();
  await expect.poll(() => received).toBe(true);
  await page.evaluate(async () => { const path = '/src/core/projectSession.ts'; await (await import(path)).createProject('Another scene'); });
  release();
  await expect(page.getByLabel('Recent object generations')).toHaveCount(0);
  expect((await project(page)).id).not.toBe(original.id);
  await page.evaluate(async id => { const path = '/src/core/projectSession.ts'; await (await import(path)).openSavedProject(id); }, original.id);
  await expect(page.getByAltText('Object source image')).toBeVisible();
  expect((await project(page)).objects).toHaveLength(1);
});


test('previews elongated models and keeps controls usable on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await open(page);
  await page.route('**/api/assets/*/file', async route => {
    const response = await route.fetch();
    if (response.headers()['content-type']?.includes('model/gltf-binary')) return route.fulfill({ response, body: modelFixture(true, [100, 1, 1]) });
    return route.fulfill({ response });
  });
  await page.getByLabel('Object image', { exact: true }).setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: panoramaPng(64, 64) });
  await page.getByRole('button', { name: 'Generate 3D', exact: true }).click();
  await expect(page.getByLabel('Generated object height')).toBeVisible();
  await page.getByLabel('Generated object height').fill('0.1');
  await expect(page.getByRole('button', { name: 'Add to scene', exact: true })).toBeEnabled();
  await page.locator('.object-model-preview').scrollIntoViewIfNeeded();
  const screenshot = await page.locator('.object-model-preview canvas').screenshot();
  const pixels = await page.evaluate(async base64 => {
    const source = new Image(); source.src = `data:image/png;base64,${base64}`; await source.decode();
    const copy = document.createElement('canvas'); copy.width = source.width; copy.height = source.height;
    const ctx = copy.getContext('2d')!; ctx.drawImage(source, 0, 0); const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
    let count = 0; for (let i = 0; i < data.length; i += 4) if (data[i + 2] > data[i] * 1.5 && data[i + 2] > 90) count++; return count;
  }, screenshot.toString('base64'));
  expect(pixels).toBeGreaterThan(5);
  await page.getByRole('button', { name: 'Add to scene', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/object-generation-mobile.png' });
  const panel = await page.getByRole('complementary', { name: 'Scene objects' }).boundingBox(); expect(panel!.x).toBeGreaterThanOrEqual(0); expect(panel!.x + panel!.width).toBeLessThanOrEqual(391);
});
