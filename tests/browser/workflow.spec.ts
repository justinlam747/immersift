import { expect, test, type Page } from '@playwright/test';

async function scene(page: Page) {
  return page.evaluate(async () => { const module = '/src/core/store.ts'; const { studio } = await import(module); return structuredClone(studio.get().project); });
}
async function ready(page: Page) { await page.goto('/#editor'); await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false'); }

async function openOutput(page: Page) {
  const output = page.getByRole('button', { name: 'Output', exact: true });
  if (!await output.isVisible()) await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await output.click();
}

test('multiple objects edit and animate independently, survive save/reopen, and deletion is undoable', async ({ page }) => {
  await ready(page);
  await page.evaluate(async () => { const module = '/src/core/store.ts'; (await import(module)).studio.rename('Object persistence test'); });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Add box', exact: true }).click(); await page.getByRole('button', { name: 'Add box', exact: true }).click();
  await page.getByLabel('Selected object', { exact: true }).selectOption({ label: 'Box 1' }); await page.getByRole('button', { name: 'Edit transforms', exact: true }).click();
  await page.getByRole('button', { name: 'Edit position keys', exact: true }).click();
  const x = page.getByRole('spinbutton', { name: 'position X', exact: true }); await x.fill('0'); await x.press('Enter');
  await page.getByRole('spinbutton', { name: 'Pose time', exact: true }).fill('5'); await x.fill('3'); await x.press('Enter');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click(); await page.getByLabel('Selected object', { exact: true }).selectOption({ label: 'Box 2' }); await page.getByRole('button', { name: 'Edit transforms', exact: true }).click();
  await expect(x).toHaveValue('2.75');
  await page.getByRole('button', { name: 'Rotate', exact: true }).click();
  const rotation = page.getByRole('spinbutton', { name: 'rotation Y', exact: true }); await rotation.fill('90'); await rotation.press('Enter');
  await page.getByText('Object details', { exact: true }).click();
  const width = page.getByRole('spinbutton', { name: 'Width', exact: true }); await width.fill('2'); await width.press('Tab');
  const before = await scene(page); expect(before.objects).toHaveLength(3); expect(before.tracks).toHaveLength(2);
  expect(before.tracks[0].objectId).not.toBe(before.tracks[1].objectId);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await expect(page.locator('.status-message')).toContainText('Project saved');
  await page.getByRole('button', { name: 'Delete object', exact: true }).click(); expect((await scene(page)).objects).toHaveLength(2);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Undo', exact: true }).click(); expect(await scene(page)).toEqual(before);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Open saved project', exact: true }).click();
  await page.getByRole('button', { name: /Object persistence test/ }).click(); await expect.poll(() => scene(page)).toEqual(before);
});

test('Delete removes only the selected key; saved scaled objects spawn at the same size with no motion', async ({ page }) => {
  await ready(page); await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click(); await page.getByRole('button', { name: 'Add box', exact: true }).click();
  await page.getByLabel('Selected object', { exact: true }).selectOption({ label: 'Box 1' }); await page.getByRole('button', { name: 'Edit transforms', exact: true }).click(); await page.getByRole('button', { name: 'Scale', exact: true }).click();
  const scale = page.getByRole('spinbutton', { name: 'scale X', exact: true }); await scale.fill('2'); await scale.press('Enter');
  await page.getByText('Object details', { exact: true }).click(); await page.getByRole('button', { name: 'Save object', exact: true }).click();
  await expect(page.locator('.status-message')).toContainText('Object saved');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  const key = page.getByRole('button', { name: 'Scale key at 0.00 seconds' }); await key.focus(); await key.press('Enter'); await key.press('Delete');
  expect((await scene(page)).objects).toHaveLength(2); expect((await scene(page)).tracks).toHaveLength(0);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click(); await page.getByLabel('Objects section', { exact: true }).selectOption('library'); await page.getByLabel('Saved object', { exact: true }).selectOption({ label: 'Box 1' }); await page.getByRole('button', { name: 'Add to scene', exact: true }).click();
  const spawned = await scene(page); expect(spawned.objects.at(-1).scale).toEqual([2, 1, 1]); expect(spawned.tracks).toHaveLength(0);
});

test('mocked Director → generated objects → movement → actual guide capture → mocked Seedance → download', async ({ page }) => {
  test.setTimeout(120000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page); const original = await scene(page);
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  const director = page.getByRole('complementary', { name: 'Director', exact: true });
  const proposal = director.getByRole('region', { name: 'Director proposal' });
  await page.getByRole('textbox', { name: 'Message director' }).fill('Generate a detailed helmet and a rigged astronaut, then pose the astronaut');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(proposal).toContainText('Tripo/Meshy');
  expect(await scene(page)).toEqual(original);
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible({ timeout: 30000 });
  const generated = await scene(page), helmet = generated.objects.find((object: { id: string }) => object.id === 'director-helmet');
  expect(generated.objects).toHaveLength(3); expect(helmet.modelAssetId).toBeTruthy(); expect(helmet.referenceAssetIds).toHaveLength(1);
  await page.getByRole('textbox', { name: 'Message director' }).fill('Move the generated astronaut to the left and lower its arm');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(proposal).toContainText('replace its arm motion');
  await proposal.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText('Suggestion preview · not applied')).toBeVisible(); expect(await scene(page)).toEqual(generated);
  await proposal.getByRole('button', { name: 'End preview', exact: true }).click();
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  const animated = await scene(page); expect(animated.clips).toHaveLength(1); expect(animated.clips[0].name).toBe('Lower left arm');
  expect(animated.objects.find((object: { id: string }) => object.id === 'director-actor').position).toEqual([-2, 0, 0]);
  await director.getByRole('button', { name: 'Undo', exact: true }).click(); expect(await scene(page)).toEqual(generated);
  await page.getByRole('button', { name: 'Director', exact: true }).focus(); await page.keyboard.press('Control+Shift+Z'); expect(await scene(page)).toEqual(animated);
  await page.screenshot({ path: 'test-results/director-workflow-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Close director', exact: true }).click();
  await openOutput(page);
  await expect(page.locator('video')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Natural oak, afternoon light');
  await page.getByRole('button', { name: /^Generate video/ }).click(); await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 20000 });
  const downloadPromise = page.waitForEvent('download'); await page.getByRole('link', { name: 'Download video', exact: true }).click(); const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/output-.*\.mp4/); await download.saveAs('test-results/mock-generated-video.mp4');
  const finished = await scene(page); expect(finished.generation.outputAssetId).toBeTruthy();
  const guideAsset = await (await page.request.get(`/api/assets/${finished.generation.guideAssetId}`)).json();
  expect(guideAsset.width).toBe(1280); expect(guideAsset.height).toBe(720); expect(guideAsset.duration).toBeCloseTo(5, 2);
  await page.getByRole('button', { name: 'Close Output' }).click();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Undo', exact: true }).click(); expect((await scene(page)).generation).toEqual(finished.generation);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Redo', exact: true }).click(); expect((await scene(page)).generation).toEqual(finished.generation);
  await page.reload(); await openOutput(page); await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible();
  expect((await scene(page)).objects.find((object: { id: string }) => object.id === 'director-helmet').referenceAssetIds).toEqual(helmet.referenceAssetIds);
  for (const id of helmet.referenceAssetIds) expect((await page.request.get(`/api/assets/${id}`)).ok()).toBe(true);
  await page.getByRole('button', { name: 'Close Output' }).click();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.duration(10); });
  await openOutput(page);
  await expect(page.getByText('Generated from an earlier composition.', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Video resolution' })).toHaveValue('480p');
  const previousJob = await (await page.request.get(`/api/jobs/${finished.generation.jobId}`)).json();
  expect(previousJob.duration).toBe(5);
  await expect(page.locator('video')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/video-panel-desktop.png', fullPage: true }); expect(errors).toEqual([]);
});

test('invalid Director actions cannot preview scene mutations and the mobile Director fits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await ready(page); const before = await scene(page);
  await page.route('**/api/director/turns', async route => {
    const response = await route.fetch(), result = await response.json();
    // A valid action before the malformed animation must also remain unapplied.
    result.proposal.actions.push({ kind: 'animate', objectId: 'humanoid', name: 'Invalid motion', start: 0, duration: 2, tracks: [] });
    await route.fulfill({ json: result });
  });
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message director' })).toBeInViewport();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Frame the character with the camera');
  await page.getByRole('button', { name: 'Send to director' }).click();
  const proposal = page.getByRole('region', { name: 'Director proposal' });
  await expect(proposal.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport();
  await proposal.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('tracks'); expect(await scene(page)).toEqual(before);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().preview; })).toBeNull();
  const panel = await page.getByRole('complementary', { name: 'Director', exact: true }).boundingBox();
  expect(panel!.y).toBeGreaterThanOrEqual(0); expect(panel!.width).toBe(390); expect(panel!.y + panel!.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/director-workflow-mobile.png', fullPage: true });
});

test('a lost generation response survives reload without a second paid submission', async ({ page }) => {
  await ready(page); await openOutput(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Lost-response recovery test');

  const submitted: string[] = [];
  await page.route('**/api/jobs', async route => { submitted.push(route.request().postDataJSON().id); await route.fetch(); await route.abort('failed'); });
  await page.getByRole('button', { name: /^Generate video/ }).click();
  await expect.poll(() => submitted.length, { timeout: 30000 }).toBe(1);
  const id = (await scene(page)).generation.jobId; expect(id).toBe(submitted[0]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('take-one-scene-v1')!).generation.jobId)).toBe(id);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
  expect(submitted).toEqual([id]); expect((await scene(page)).generation.jobId).toBe(id);
});

test('switching projects during submission keeps the request in the original saved project', async ({ page }) => {
  await ready(page);
  await page.evaluate(async () => { const module = '/src/core/store.ts'; const { studio } = await import(module); studio.rename('Submission recovery'); });
  await openOutput(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Project-switch recovery test');
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  const submitted: string[] = [];
  await page.route('**/api/jobs', async route => {
    const response = await route.fetch(); submitted.push(route.request().postDataJSON().id);
    await held; await route.fulfill({ response });
  });
  await page.getByRole('button', { name: /^Generate video/ }).click();
  await expect.poll(() => submitted.length, { timeout: 30000 }).toBe(1);
  const original = await scene(page);
  await page.evaluate(async () => { const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts'; const { studio } = await import(storePath), { makeProject } = await import(projectPath); studio.import(JSON.stringify(makeProject())); studio.persistNow(); });
  expect((await scene(page)).id).not.toBe(original.id);
  const response = page.waitForResponse(result => result.url().endsWith('/api/jobs') && result.request().method() === 'POST');
  release(); await response;
  const saved = await (await page.request.get(`/api/projects/${original.id}`)).json();
  expect(saved.generation.jobId).toBe(submitted[0]);
  await page.evaluate(async project => { const path = '/src/core/store.ts'; (await import(path)).studio.import(JSON.stringify(project)); location.hash = 'output'; }, saved);
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
  expect(submitted).toEqual([original.generation.jobId]);
});

test('a reference upload cannot attach to another project with the same humanoid ID', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Edit transforms', exact: true }).click(); await page.getByText('Object details', { exact: true }).click();
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let uploaded = false;
  await page.route('**/api/assets?role=reference', async route => { const response = await route.fetch(); uploaded = true; await held; await route.fulfill({ response }); });
  await page.getByLabel('Add reference image', { exact: true }).setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64') });
  await expect.poll(() => uploaded).toBe(true);
  await page.evaluate(async () => { const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts'; const { studio } = await import(storePath), { makeProject } = await import(projectPath); studio.import(JSON.stringify(makeProject())); studio.selectObject('humanoid'); });
  release(); await page.waitForResponse(response => response.url().includes('/api/assets?role=reference'));
  expect((await scene(page)).objects[0].referenceAssetIds).toEqual([]);
});
