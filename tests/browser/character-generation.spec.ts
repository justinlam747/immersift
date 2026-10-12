import { expect, test, type Page } from '@playwright/test';
import { makeProject } from '../../src/core/project';

async function project(page: Page) { return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); }); }
async function open(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('character');
  return page.getByRole('region', { name: 'Generate character', exact: true });
}

test('requires Tripo configuration for new characters while allowing saved fal jobs to resume', async ({ page }) => {
  await page.route('**/api/capabilities', async route => {
    const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), characters: false, fal: true } });
  });
  await page.route('**/api/character-jobs?*', route => route.fulfill({ json: [{
    id: 'old-character', projectId: 'project', name: 'Existing character', prompt: 'A human', pipeline: 'fal-tripo-h3.1-meshy',
    stage: 'rig', status: 'failed', recoverable: true, createdAt: new Date().toISOString(), progress: 0, taskIds: { rig: 'task_rig' }, error: 'Download interrupted',
  }] }));
  const panel = await open(page);
  await expect(panel.getByRole('button', { name: 'Generate rigged character', exact: true })).toBeDisabled();
  await expect(panel).toContainText('Add FAL_KEY and TRIPO_API_KEY on the server');
  await expect(panel.getByRole('button', { name: 'Resume character request', exact: true })).toBeEnabled();
});
test('generates a rigged character, preserves animation when replacing, and survives capture, undo and reload', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const panel = await open(page);
  await page.evaluate(async () => { const fixturePath = '/tests/fixtures/project.ts', s = '/src/core/store.ts', p = '/src/core/project.ts'; const { studio } = await import(s); studio.import(JSON.stringify((await import(fixturePath)).seedIdle(studio.get().project))); });
  const original = await project(page);
  await panel.getByLabel('Character name', { exact: true }).fill('Tripo test character');
  await panel.getByRole('button', { name: 'Generate rigged character', exact: true }).click();
  const replace = panel.getByRole('button', { name: 'Use for Mannequin', exact: true });
  await expect(replace).toBeEnabled({ timeout: 30000 });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.selectObject('humanoid'); });
  await expect(page.getByRole('complementary', { name: 'Pose controls' })).toBeVisible();
  await replace.click();
  const updated = await project(page), assetId = updated.objects[0].modelAssetId;
  expect(assetId).toBeTruthy(); expect(updated.tracks).toEqual(original.tracks);
  await expect.poll(async () => page.evaluate(async () => {
    try { const path = '/src/scene/directorCapture.ts'; return !!(await import(path)).captureDirectorFrame().image; } catch { return false; }
  })).toBe(true);
  const captures = await page.evaluate(async () => {
    const s = '/src/core/store.ts', p = '/src/core/projectPreview.ts', r = '/src/scene/projectPreview.ts', d = '/src/scene/directorCapture.ts', g = '/src/scene/guideExport.ts';
    const { studio } = await import(s), project = studio.get().project;
    const thumbnail = await (await import(r)).renderProjectPreview('tripo-character-test', (await import(p)).projectPreview(project), new AbortController().signal);
    const director = (await import(d)).captureDirectorFrame().image;
    const guide = await (await import(g)).exportGuide();
    const redPixels = async (url: string) => {
      const image = new Image(); image.src = url; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, image.width, image.height).data; let red = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 100 && pixels[i] > pixels[i + 1] * 1.7 && pixels[i] > pixels[i + 2] * 1.7) red++;
      return red;
    };
    return { red: await Promise.all([thumbnail!, director].map(redPixels)), guideBytes: guide.blob.size, thumbnail };
  });
  for (const count of captures.red) expect(count).toBeGreaterThan(1000);
  expect(captures.guideBytes).toBeGreaterThan(10000);
  await testInfo.attach('Tripo character thumbnail', { body: Buffer.from(captures.thumbnail!.split(',')[1], 'base64'), contentType: 'image/jpeg' });
  await page.evaluate(async () => { const p = '/src/core/store.ts'; (await import(p)).studio.undo(); });
  expect((await project(page)).objects[0].modelAssetId).toBeUndefined();
  await page.evaluate(async () => { const p = '/src/core/store.ts'; (await import(p)).studio.redo(); });
  expect((await project(page)).objects[0].modelAssetId).toBe(assetId);
  await page.evaluate(async () => { const s = '/src/core/store.ts', a = '/src/core/api.ts'; await (await import(a)).api.saveProject((await import(s)).studio.get().project); });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await project(page)).objects[0].modelAssetId).toBe(assetId);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('character');
  await expect(panel.getByRole('button', { name: 'Add character to scene', exact: true })).toBeEnabled();
  const preview = page.getByRole('region', { name: 'Object preview', exact: true });
  const generatedPreview = await preview.locator('canvas').screenshot();
  await panel.getByRole('button', { name: 'Add character to scene', exact: true }).click();
  expect((await project(page)).objects.filter((object: any) => object.modelAssetId === assetId)).toHaveLength(2);
  await page.getByLabel('Objects section', { exact: true }).selectOption('scene');
  await expect(preview.getByRole('status')).toHaveCount(0);
  const scenePreview = await preview.locator('canvas').screenshot();
  await page.getByRole('button', { name: 'Save to library' }).click();
  await expect(page.locator('.status-message')).toContainText('Object saved');
  await page.getByLabel('Objects section', { exact: true }).selectOption('library');
  await expect(preview.getByRole('status')).toHaveCount(0);
  const libraryPreview = await preview.locator('canvas').screenshot();
  const silhouettes = await page.evaluate(async images => Promise.all(images.map(async base64 => {
    const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let left = canvas.width, right = 0, top = canvas.height, bottom = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      if (pixels[i] > 100 && pixels[i] > pixels[i + 1] * 1.7 && pixels[i] > pixels[i + 2] * 1.7) {
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
    return { width: right - left, height: bottom - top };
  })), [generatedPreview, scenePreview, libraryPreview].map(image => image.toString('base64')));
  expect(silhouettes[0].height).toBeGreaterThan(50);
  // Adding or saving a humanoid must preserve its displayed body proportions.
  expect(silhouettes[1]).toEqual(silhouettes[0]);
  expect(silhouettes[2]).toEqual(silhouettes[0]);
  expect(errors).toEqual([]);
});

test('recovers a lost submission response without another job and fits a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await open(page); let lost = false;
  await page.route('**/api/character-jobs', async route => {
    if (route.request().method() !== 'POST' || lost) return route.continue();
    lost = true; await route.fetch(); await route.abort('failed');
  });
  await panel.getByRole('button', { name: 'Generate rigged character', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Recover character request' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('character');
  await panel.getByRole('button', { name: 'Recover character request' }).click();
  await expect(panel.getByRole('button', { name: 'Add character to scene', exact: true })).toBeEnabled();
  expect(await panel.getByLabel('Recent characters').locator('option').count()).toBe(1);
  const jobCount = await page.evaluate(async () => { const s = '/src/core/store.ts', a = '/src/core/api.ts'; return (await (await import(a)).api.characterJobs((await import(s)).studio.get().project.id)).length; });
  expect(jobCount).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await panel.getByRole('link', { name: 'Download rigged GLB' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/tripo-mobile.png' });
});

test('an obsolete startup model failure cannot disable a successfully replaced character', async ({ page }) => {
  const draft = makeProject(); draft.objects[0].modelAssetId = 'delayed-character';
  await page.addInitScript(value => localStorage.setItem('take-one-scene-v1', JSON.stringify(value)), draft);
  let release!: () => void, requested!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/api/assets/delayed-character/file', async route => { requested(); await pending; await route.abort('failed'); });
  await page.goto('/#editor'); await started;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ modelAssetId: undefined }); });
  await expect.poll(async () => page.evaluate(async () => {
    try { const path = '/src/scene/directorCapture.ts'; return !!(await import(path)).captureDirectorFrame().image; } catch { return false; }
  })).toBe(true);
  release();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Camera view', exact: true })).toBeEnabled();
});
