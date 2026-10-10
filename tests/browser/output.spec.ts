import { panoramaPng } from '../fixtures/skybox';
import { expect, test, type Page } from '@playwright/test';

async function scene(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); });
}
async function clickOutput(page: Page) {
  const output = page.getByRole('button', { name: 'Output', exact: true });
  if (!await output.isVisible()) await page.getByRole('button', { name: 'Scene menu' }).click();
  await output.click();
}
async function openOutput(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('button', { name: 'Output', exact: true })).toBeVisible();
  await clickOutput(page);
  await expect(page).toHaveURL(/#output$/);
}
async function waitForGuide(page: Page) {
  await expect(page.getByText('Motion guide ready. Reused until your scene changes.')).toBeVisible({ timeout: 30000 });
}

test('Output prepares one guide automatically, preserves the scene and works on mobile', async ({ page }) => {
  let uploads = 0, submissions = 0;
  page.on('request', request => {
    if (request.url().includes('/api/assets?role=guide')) uploads++;
    if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions++;
  });
  await openOutput(page);
  await expect(page.getByRole('main', { name: 'Output workflow' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Objects', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Create preview', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Direction written during preparation');
  await waitForGuide(page);
  const before = await scene(page);
  expect(before.generation.instructions).toBe('Direction written during preparation');
  await page.getByRole('heading', { name: 'Output', exact: true }).focus();
  await page.keyboard.press('k'); await page.keyboard.press('Delete'); await page.keyboard.press('Space');
  expect(await scene(page)).toEqual(before);
  await page.screenshot({ path: 'test-results/output-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Back to editor' }).click();
  expect(await scene(page)).toEqual(before);
  await page.setViewportSize({ width: 390, height: 844 });
  await clickOutput(page); await waitForGuide(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/output-mobile.png', fullPage: true });
  await page.reload(); await waitForGuide(page);
  expect(uploads).toBe(2); expect(submissions).toBe(0);
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
});

test('direction and guide survive reload while scene edits automatically refresh the guide', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Soft daylight and natural materials');

  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/output-ready.png', fullPage: true });
  const guide = (await scene(page)).generation.guideAssetId;
  await page.reload(); await waitForGuide(page);
  await expect(page.getByRole('textbox', { name: 'Video instructions' })).toHaveValue('Soft daylight and natural materials');
  expect((await scene(page)).generation.guideAssetId).toBe(guide);
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Add box', exact: true }).click();
  await clickOutput(page); await waitForGuide(page);
  expect((await scene(page)).generation.guideAssetId).not.toBe(guide);
  expect((await scene(page)).generation.instructions).toBe('Soft daylight and natural materials');
});

test('changing Orbit framing automatically refreshes a camera-less guide', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  const before = await scene(page);
  expect(before.camera).toBeUndefined(); expect(before.generation.guideViewSignature).toBeTruthy();
  await page.getByRole('button', { name: 'Back to editor' }).click();
  const viewport = page.getByLabel('Interactive 3D character viewport');
  await viewport.hover(); await page.mouse.wheel(0, -300); await page.waitForTimeout(700);
  await clickOutput(page); await waitForGuide(page);
  const after = await scene(page);
  expect(after.generation.guideViewSignature).not.toBe(before.generation.guideViewSignature);
  expect(after.generation.guideAssetId).not.toBe(before.generation.guideAssetId);
  expect(after.objects).toEqual(before.objects); expect(after.tracks).toEqual(before.tracks);
});

test('output metadata changes while scene assets load do not abort automatic capture', async ({ page, request }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('button', { name: 'Back to editor' }).click();
  const response = await request.post('/api/assets?role=skybox', { headers: { 'Content-Type': 'application/octet-stream' }, data: panoramaPng() });
  expect(response.ok()).toBe(true); const asset = await response.json();
  let release!: () => void, loading = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/assets/${asset.id}/file`, async route => { const response = await route.fetch(); loading = true; await gate; await route.fulfill({ response }); });
  await page.evaluate(async id => { const path = '/src/core/store.ts'; (await import(path)).studio.setSkybox({ assetId: id, name: 'Delayed skybox', rotation: 0, brightness: 1, lighting: true, showFloor: false }); }, asset.id);
  await expect.poll(() => loading).toBe(true);
  await clickOutput(page);
  await expect(page.getByText('Preparing your motion guide', { exact: false })).toBeVisible();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.generation({ ...studio.get().project.generation!, imagePrompt: 'Recovered image metadata' }); });
  release(); await waitForGuide(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect((await scene(page)).generation.imagePrompt).toBe('Recovered image metadata');
});

test('a saved image request does not block automatically refreshing a stale guide', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  const previousGuide = (await scene(page)).generation.guideAssetId;
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    const generation = studio.get().project.generation!;
    studio.generation({ ...generation, imageRequest: { id: 'saved-image-request', prompt: 'Saved image request', guideAssetId: generation.guideAssetId, paired: true, referenceAssetIds: [] } });
    studio.addBox();
  });
  await page.reload(); await waitForGuide(page);
  expect((await scene(page)).generation.guideAssetId).not.toBe(previousGuide);
});

test('failed automatic preparation is actionable and retry never submits a paid generation', async ({ page }) => {
  let fail = true, submissions = 0;
  await page.route('**/api/assets?role=guide*', route => fail ? route.fulfill({ status: 503, json: { error: { code: 'ENCODER_BUSY', message: 'Encoder is busy. Try again.' } } }) : route.continue());
  page.on('request', request => { if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions++; });
  await openOutput(page);
  await expect(page.getByRole('alert')).toContainText('Encoder is busy', { timeout: 30000 });
  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeDisabled();
  fail = false; await page.getByRole('button', { name: 'Retry preparation' }).click(); await waitForGuide(page);
  await expect(page.getByRole('alert')).toBeHidden();
  const previousGuide = (await scene(page)).generation.guideAssetId;
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await page.evaluate(async () => { const module = '/src/core/store.ts'; (await import(module)).studio.duration(6); });
  fail = true; await clickOutput(page);
  await expect(page.getByRole('alert')).toContainText('Encoder is busy', { timeout: 30000 });
  fail = false; await page.getByRole('button', { name: 'Retry preparation' }).click(); await waitForGuide(page);
  expect((await scene(page)).generation.guideAssetId).not.toBe(previousGuide);
  expect(submissions).toBe(0);
});

test('too many references block video generation on the unified page', async ({ page, request }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const references = await Promise.all(Array.from({ length: 10 }, async (_, index) => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
    const response = await request.post('/api/assets?role=reference', { headers: { 'Content-Type': 'image/png' }, data: Buffer.concat([png, Buffer.from([index])]) });
    return (await response.json()).id;
  }));
  expect(new Set(references).size).toBe(10);
  await page.evaluate(async ids => { const path = '/src/core/store.ts', corePath = '/src/core/project.ts'; const { studio } = await import(path); const { makeObject } = await import(corePath); const project = structuredClone(studio.get().project); project.objects[0].referenceAssetIds = ids.slice(0, 5); project.objects.push({ ...makeObject('box'), referenceAssetIds: ids.slice(5) }); studio.import(JSON.stringify(project)); }, references);
  await clickOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Natural light');
  await expect(page.getByText('Remove reference images to use 9 or fewer', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeDisabled();
});

test('generates and downloads images in output, selects video references, and keeps them across preview exports', async ({ page }) => {
  test.setTimeout(90000);
  await openOutput(page); await waitForGuide(page);
  await expect(page.locator('.output-services')).toHaveCount(0);
  await expect(page.locator('.output-title')).toHaveCount(0);
  await expect(page.locator('.output-header')).not.toContainText('Output');
  const colors = await page.locator('.output-shell').evaluate(node => { const style = getComputedStyle(node); return { accent: style.getPropertyValue('--accent').trim(), text: style.getPropertyValue('--text').trim() }; });
  expect(colors.accent).toBe(colors.text);
  const direction = page.getByRole('textbox', { name: 'Video instructions', exact: true });
  await direction.fill('A sunlit room with oak furniture');
  await expect(page.locator('.output-direction-panel > .output-images')).toBeVisible();
  await expect(page.locator('.output-upload-actions')).toContainText('Upload images');
  await expect(page.getByRole('navigation', { name: 'Output steps' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Image 1 - First frame', exact: true })).toBeVisible({ timeout: 15000 });
  const generated = await scene(page), assetId = generated.generation.imageAssetIds[0];
  expect(generated.objects).toHaveLength(1);
  const download = page.waitForEvent('download'); await page.getByRole('link', { name: 'Download image 1' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
  await page.getByRole('button', { name: 'Use image 1 as baseline' }).click();
  expect((await scene(page)).generation.baselineAssetId).toBe(assetId);
  const pairIds = (await scene(page)).generation.imageAssetIds;
  expect(pairIds).toHaveLength(2);
  await direction.fill('Use the room reference and follow the composition');
  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/output-images-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/output-images-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addBox(); });
  await clickOutput(page);
  await waitForGuide(page);
  expect((await scene(page)).generation.imageAssetIds).toEqual(pairIds);
  const afterExport = await scene(page);
  expect(afterExport.generation.baselineAssetId).toBe(afterExport.generation.guideAssetId === generated.generation.guideAssetId ? assetId : undefined);
  const baselineButton = page.getByRole('button', { name: 'Use image 1 as baseline' });
  if (await baselineButton.isEnabled() && await baselineButton.getAttribute('aria-pressed') !== 'true') await baselineButton.click();

  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: 'Generate with Seedance' }).click();
  expect((await sending).postDataJSON().project.generation.imageAssetIds).toEqual(pairIds);
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
  expect((await scene(page)).generation.imageAssetIds).toEqual(pairIds);
});

test('an image request survives a lost response and reload without another provider submission', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  const submissions: string[] = [];
  await page.route('**/api/image-jobs', async route => { submissions.push(route.request().postDataJSON().id); await route.fetch(); await route.abort('failed'); });
  await page.getByRole('textbox', { name: 'Video instructions', exact: true }).fill('Image recovery test');
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect.poll(() => submissions.length).toBe(1);
  const id = (await scene(page)).generation.imageRequest.id;
  await expect(page.getByRole('img', { name: 'Image 1 - First frame', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('alert')).toBeHidden();
  await page.reload();
  await waitForGuide(page);
  await expect(page.getByRole('img', { name: 'Image 1 - First frame', exact: true })).toBeVisible({ timeout: 15000 });
  expect(submissions).toEqual([id]);
});

test('browser quota failure does not block server-backed image generation', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions', exact: true }).fill('Server storage recovery test');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'take-one-scene-v1') throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  const submitted = page.waitForRequest(request => request.url().endsWith('/api/image-jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  const requestId = (await submitted).postDataJSON().id;
  await expect(page.getByRole('img', { name: 'Image 1 - First frame', exact: true })).toBeVisible({ timeout: 15000 });
  const project = await scene(page);
  const saved = await page.evaluate(async id => (await fetch(`/api/projects/${id}`)).json(), project.id);
  expect(saved.generation.imageRequest.id).toBe(requestId);
  expect(saved.generation.imageAssetIds).toHaveLength(2);
  await expect(page.getByRole('alert')).toBeHidden();
});

test('image provider failures offer a deliberate new request and preserve the composition', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  const before = await scene(page);
  await page.getByRole('textbox', { name: 'Video instructions', exact: true }).fill('FAIL_IMAGE_TEST');
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Test image generation failed');
  await page.getByRole('button', { name: 'Start another image' }).click();
  await page.getByRole('textbox', { name: 'Video instructions', exact: true }).fill('A new image');
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Image 1 - First frame', exact: true })).toBeVisible({ timeout: 15000 });
  expect((await scene(page)).objects).toEqual(before.objects);
  expect((await scene(page)).generation.guideAssetId).toBe(before.generation.guideAssetId);
});

test('unsubmitted image requests and definitive rejections do not block video output', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Optional image');
  let submissions = 0;
  page.on('request', request => { if (request.url().endsWith('/api/image-jobs') && request.method() === 'POST') submissions++; });
  await page.route('**/api/projects/*', route => route.request().method() === 'PUT' ? route.fulfill({ status: 503, json: { error: { code: 'SAVE_FAILED', message: 'Project save failed' } } }) : route.continue());
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Project save failed');
  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeEnabled();
  expect((await scene(page)).generation.imageRequest).toBeUndefined();
  expect(submissions).toBe(0);
  await page.unroute('**/api/projects/*');
  await page.route('**/api/image-jobs', route => route.fulfill({ status: 503, json: { error: { code: 'GEMINI_NOT_CONFIGURED', message: 'Connect Gemini on the server to generate images.' } } }));
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Connect Gemini');
  await expect(page.getByRole('button', { name: 'Generate with Seedance' })).toBeEnabled();
  expect((await scene(page)).generation.imageRequest).toBeUndefined();
  expect(submissions).toBe(1);
});

test('uploads and removes input images, preserving deletion across reload', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  await page.getByLabel('Upload reference images').setInputFiles({ name: 'look.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('checkbox', { name: 'Use for video' })).toBeChecked();
  await expect(page.getByRole('img', { name: 'Video reference 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove video reference 1', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Use for video' })).not.toBeChecked();
  await page.getByRole('checkbox', { name: 'Use for video' }).check();
  await page.getByRole('button', { name: 'Remove image 1', exact: true }).click();
  await expect(page.locator('.output-image-grid figure')).toHaveCount(0);
  expect((await scene(page)).generation.referenceAssetIds).toEqual([]);
  await page.reload();
  await expect(page.locator('.output-image-grid figure')).toHaveCount(0);
});

test('optimizes and reoptimizes the shared direction field', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  const direction = page.getByRole('textbox', { name: 'Video instructions', exact: true });
  await direction.fill('Toy hero in a subway');
  const requests: { prompt: string; previous?: string }[] = [];
  page.on('request', request => { if (request.url().endsWith('/api/output-prompts')) requests.push(request.postDataJSON()); });
  await page.getByRole('button', { name: 'Optimize video direction prompt' }).click();
  await expect(direction).toHaveValue(/Toy hero in a subway.*soft light/);
  await expect(page.getByRole('button', { name: 'Reoptimize video direction prompt' })).toBeEnabled();
  await page.getByRole('button', { name: 'Reoptimize video direction prompt' }).click();
  expect(requests[1]).toMatchObject({ prompt: 'Toy hero in a subway', previous: expect.stringContaining('soft light') });
  await direction.fill('My edited cinematic direction');
  await expect(direction).toHaveValue('My edited cinematic direction');
  await expect(page.getByRole('textbox')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results-output/prompts-mobile.png', fullPage: true });
});

test('deleted generated frames stay removed after job polling on reload', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions', exact: true }).fill('Toy subway');
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.locator('.output-image-grid figure')).toHaveCount(2);
  await page.getByRole('button', { name: 'Use image 1 as baseline' }).click();
  await expect(page.locator('.reference-strip img')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove image 1', exact: true }).click();
  await expect(page.locator('.output-image-grid figure')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Use image 1 as baseline' })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.output-image-grid figure')).toHaveCount(1);
  await expect(page.getByRole('checkbox', { name: 'Use for video' })).toBeVisible();
});

test('generates repeatedly from the optimized prompt and every upload without a count selector or gallery cap', async ({ page }) => {
  test.setTimeout(90000);
  await openOutput(page); await waitForGuide(page);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  await page.getByLabel('Upload reference images').setInputFiles(Array.from({ length: 30 }, (_, i) => ({ name: `reference-${i}.png`, mimeType: 'image/png', buffer: Buffer.concat([png, Buffer.from(String(i))]) })));
  await expect(page.locator('.output-image-grid figure')).toHaveCount(30, { timeout: 30000 });
  await expect(page.getByRole('region', { name: 'Uploaded references' }).locator('figure')).toHaveCount(30);
  expect((await page.getByRole('region', { name: 'Uploaded references' }).boundingBox())!.y).toBeLessThan((await page.getByRole('textbox', { name: 'Video instructions' }).boundingBox())!.y);
  const generate = page.getByRole('button', { name: 'Generate images', exact: true });
  const prompt = page.getByRole('textbox', { name: 'Video instructions', exact: true });
  await prompt.fill('Toy hero in a subway');
  await expect(generate).toBeEnabled();
  await expect(page.getByRole('combobox', { name: 'Image options' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Use for video' }).first().uncheck();
  const uploadedIds = (await scene(page)).generation.uploadedImageAssetIds;
  expect(uploadedIds).toHaveLength(30);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/output-prompts', async route => { await held; await route.continue(); });
  await page.getByRole('button', { name: 'Optimize video direction prompt' }).click();
  await expect(generate).toBeDisabled();
  release();
  await expect(prompt).toHaveValue(/Toy hero in a subway.*soft light/);
  const optimized = await prompt.inputValue();
  for (let version = 0; version < 4; version++) {
    if (version) await prompt.fill(`${optimized} Variation ${version}.`);
    const expectedPrompt = await prompt.inputValue();
    const sending = page.waitForRequest(request => request.url().endsWith('/api/image-jobs') && request.method() === 'POST');
    await generate.click();
    const input = (await sending).postDataJSON();
    expect(input.prompt).toBe(expectedPrompt); expect(input.referenceAssetIds).toEqual(uploadedIds);
    expect(input.count).toBeUndefined(); expect(input.paired).toBe(true);
    await expect(page.locator('.output-image-grid figure')).toHaveCount(32 + version * 2);
    await expect(page.locator('.output-generated-images figure')).toHaveCount(2 + version * 2);
    await expect(generate).toBeEnabled();
  }
  await page.screenshot({ path: 'test-results-output/unlimited-image-inputs.png', fullPage: true });
});


test('Seedance speed tiers and resolution persist and are sent with the paid request', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Follow the scene motion in warm daylight');

  const models = page.getByRole('combobox', { name: 'Video model' }), resolution = page.getByRole('combobox', { name: 'Video resolution' });
  await expect(models).toHaveValue('seedance-fast'); await expect(resolution).toHaveValue('480p');
  await expect(models.locator('option')).toHaveCount(3);
  await expect(models).toContainText('Lower latency'); await expect(models).toContainText('Lightweight');
  const cost = page.getByRole('region', { name: 'Estimated video cost' });
  await expect(cost).toContainText('$0.65 USD');
  await expect(models).not.toContainText('LTX');
  await models.selectOption('seedance-mini'); await resolution.selectOption('720p');
  await expect(cost).toContainText('$1.24 USD');
  await page.reload(); await waitForGuide(page);

  await expect(models).toHaveValue('seedance-mini'); await expect(resolution).toHaveValue('720p');
  await resolution.selectOption('480p');
  await expect(cost).toContainText('$0.58 USD');
  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: 'Generate with Seedance' }).click();
  expect((await sending).postDataJSON().project.generation).toMatchObject({ videoModel: 'seedance-mini', videoResolution: '480p' });
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(models).toBeEnabled(); await expect(resolution).toBeEnabled();
  await expect(page.locator('.output-summary')).toContainText('480p');
  await expect(cost).toContainText('Next video estimate'); await expect(cost).toContainText('$0.58 USD');
  await page.reload();
  await expect(cost).toContainText('$0.58 USD');
});

async function completedVideo(page: Page, withImages = false) {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Follow the scene in warm daylight');
  if (withImages) {
    await page.getByRole('button', { name: 'Generate images', exact: true }).click();
    await page.getByRole('button', { name: 'Use image 1 as baseline', exact: true }).click();
  }

  await page.getByRole('combobox', { name: 'Video model' }).selectOption('seedance-mini');
  await page.getByRole('button', { name: 'Generate with Seedance' }).click();
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
}

test('unified output keeps preview and generation top left with direction alongside on desktop', async ({ page }) => {
  await completedVideo(page, true);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  await page.getByLabel('Upload reference images').setInputFiles({ name: 'appearance.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('region', { name: 'Uploaded references' }).locator('figure')).toHaveCount(1);
  await expect.poll(() => page.locator('video[aria-label="Generated video"]').evaluate((video: HTMLVideoElement) => video.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(2);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 2048, height: 1115 }]) {
    await page.setViewportSize(viewport);
    const preview = await page.getByRole('region', { name: 'Composition preview' }).boundingBox();
    const generation = await page.getByRole('region', { name: 'Video generation', exact: true }).boundingBox();
    const direction = await page.getByRole('region', { name: 'Direction and references' }).boundingBox();
    expect(preview!.x).toBeLessThan(30); expect(preview!.y).toBeLessThan(90);
    expect(generation!.x).toBe(preview!.x); expect(direction!.x).toBeGreaterThan(preview!.x + preview!.width);
    await expect(page.getByRole('textbox', { name: 'Video instructions' })).toBeInViewport();
    await expect(page.getByRole('button', { name: /^Regenerate video/ })).toBeInViewport();
    expect((await page.getByRole('button', { name: /^Regenerate video/ }).boundingBox())!.height).toBeGreaterThanOrEqual(60);
    expect((await page.getByRole('link', { name: 'Download video', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(60);
    expect((await page.getByRole('img', { name: 'Composition first frame', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(96);
    expect((await page.locator('.output-generated-images img').first().boundingBox())!.height).toBeGreaterThanOrEqual(128);
    await page.screenshot({ path: `test-results-output/unified-${viewport.width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(viewport.height);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results-output/unified-mobile.png', fullPage: true });
});

test('regenerate uses edited direction and references after reload and keeps the previous video during a single new request', async ({ page }) => {
  await completedVideo(page, true);
  const original = await scene(page);
  const direction = page.getByRole('textbox', { name: 'Video instructions' });
  const regenerate = page.getByRole('button', { name: /^Regenerate video/ });
  await direction.fill('');
  await expect(regenerate).toBeDisabled();
  const instructions = 'An evening rainstorm with cool blue light and reflective surfaces';
  await direction.fill(instructions);

  await expect(direction).toHaveValue(instructions);
  await page.getByRole('button', { name: 'Remove video reference 1', exact: true }).click();
  expect((await scene(page)).generation.baselineAssetId).toBeUndefined();
  let imagesReady = false;
  await page.route('**/api/image-jobs/*', async route => {
    const response = await route.fetch(), job = await response.json();
    await route.fulfill({ response, json: !imagesReady && job.id !== original.generation.imageRequest.id ? { ...job, status: 'running' } : job });
  });
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByText('Generating image', { exact: false })).toBeVisible();

  await expect(regenerate).toBeDisabled();
  await page.reload();
  await expect(page.getByText('Reference images are still being prepared.')).toBeVisible();
  await expect(regenerate).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Image generation' })).toBeVisible();
  imagesReady = true;

  await page.getByRole('button', { name: 'Use image 3 as baseline', exact: true }).click();
  const edited = await scene(page);
  expect(edited.generation.jobId).toBe(original.generation.jobId);
  expect(edited.generation.outputAssetId).toBe(original.generation.outputAssetId);
  expect(edited.generation.baselineAssetId).not.toBe(original.generation.baselineAssetId);
  const previousJob = await (await page.request.get(`/api/jobs/${original.generation.jobId}`)).json();
  expect(previousJob.prompt).toBe(original.generation.instructions);
  await page.getByRole('combobox', { name: 'Video model' }).selectOption('seedance-fast');
  await page.getByRole('combobox', { name: 'Video resolution' }).selectOption('720p');
  await page.reload();
  await expect(direction).toHaveValue(instructions);
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', new RegExp(original.generation.outputAssetId));
  await expect(regenerate).toBeEnabled();
  await expect(regenerate).toContainText('$1.45 USD');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const submitted: any[] = [];
  await page.route('**/api/jobs', async route => { submitted.push(route.request().postDataJSON()); await held; await route.continue(); });
  await regenerate.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0].id).not.toBe(original.generation.jobId);
  expect(submitted[0].prompt).toBe(instructions);
  expect(submitted[0].project.generation).toMatchObject({ guideAssetId: original.generation.guideAssetId, baselineAssetId: edited.generation.baselineAssetId, videoModel: 'seedance-fast', videoResolution: '720p' });
  await expect(direction).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Optimize video direction prompt' })).toBeDisabled();
  await expect(regenerate).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Video model' })).toBeDisabled();
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', new RegExp(original.generation.outputAssetId));
  await expect(page.getByText('Your previous video', { exact: true })).toBeVisible();
  await expect(page.locator('.output-preview-heading')).toContainText('Saved video');
  await expect(page.locator('.output-preview-heading')).not.toContainText('720p');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results-video-regenerate/regenerate-mobile.png', fullPage: true });
  release();
  await expect(page.getByRole('region', { name: 'Generation status' })).toContainText('Video ready', { timeout: 15000 });
  await expect(regenerate).toBeEnabled();
  await expect(direction).toBeEnabled();
  expect(submitted).toHaveLength(1);
  expect((await scene(page)).generation.jobId).toBe(submitted[0].id);
});

test('failed regeneration keeps the previous download and stale guides cannot regenerate', async ({ page }) => {
  await completedVideo(page);
  const original = await scene(page);
  await page.route('**/api/jobs', route => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'REJECTED', message: 'Test regeneration rejected' } }) }));
  const regenerate = page.getByRole('button', { name: /^Regenerate video/ });
  await regenerate.click();
  await expect(page.getByRole('alert')).toContainText('Test regeneration rejected');
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', new RegExp(original.generation.outputAssetId));
  await expect(regenerate).toBeEnabled();
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await page.evaluate(async () => { const module = '/src/core/store.ts'; (await import(module)).studio.duration(6); });
  await clickOutput(page);
  await expect(regenerate).toBeDisabled();
  await expect(page.getByText('This request uses an earlier version of your composition.')).toBeVisible();
  await page.getByRole('button', { name: 'Update motion guide' }).click();
  await expect(regenerate).toBeEnabled({ timeout: 30000 });
  const refreshed = await scene(page);
  expect(refreshed.generation.guideAssetId).not.toBe(original.generation.guideAssetId);
  expect(refreshed.generation.outputAssetId).toBe(original.generation.outputAssetId);
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', new RegExp(original.generation.outputAssetId));
});

test('removed LTX selections preserve saved results and use Seedance for new requests', async ({ page }) => {
  await completedVideo(page);
  await page.route('**/api/jobs/*', async route => {
    const response = await route.fetch(), job = await response.json();
    await route.fulfill({ response, json: { ...job, videoModel: 'ltx-draft', costEstimate: { currency: 'USD', totalUsd: .04, outputUsd: .04, guideUsd: 0, pricingCheckedAt: '2026-09-25' } } });
  });
  await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    studio.generation({ ...studio.get().project.generation, videoModel: 'ltx-draft' }); studio.persistNow();
  });
  await page.reload();
  const models = page.getByRole('combobox', { name: 'Video model' });
  await expect(models).toHaveValue('seedance-fast'); await expect(models.locator('option')).toHaveCount(3);
  await expect(models).not.toContainText('LTX');
  await page.getByText('Cost details & previous request', { exact: true }).click();
  await expect(page.getByText('This saved request used a removed model.', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Estimated video cost' })).toContainText('$0.04 USD');
  await expect(page.getByRole('button', { name: /^Regenerate video/ })).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Regenerate video/ })).toContainText('$0.65 USD');
  await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    const { jobId: _jobId, ...generation } = studio.get().project.generation;
    studio.generation(generation); studio.persistNow();
  });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Estimated video cost' })).toContainText('Not recorded');
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Regenerate video/ })).toBeEnabled();
});
