import { expect, test, type Page } from '@playwright/test';

async function scene(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return structuredClone((await import(path)).studio.get().project); });
}
async function clickOutput(page: Page) {
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Output workflow' })).toBeVisible();
}
async function openOutput(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  await clickOutput(page);
}
async function openBaseline(page: Page) {
  if (!await page.getByRole('button', { name: /^(Prepare|Update) motion guide$/ }).isVisible()) await page.locator('.output-baseline-disclosure > summary').click();
}
async function waitForGuide(page: Page) {
  await openBaseline(page);
  const note = page.getByText('Motion guide ready. Reused until your scene changes.');
  if (!await note.isVisible()) await page.getByRole('button', { name: /^(Prepare|Update) motion guide$/ }).click();
  await expect(note).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('button', { name: 'Upload images', exact: true })).toBeEnabled();
}

test('exports a standalone reference MP4 without a prompt or configured AI video provider', async ({ page }) => {
  test.setTimeout(180000);
  let submissions = 0;
  page.on('request', request => { if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions++; });
  await page.route('**/api/capabilities', async route => {
    const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), fal: false } });
  });
  await openOutput(page);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; (await import(path)).studio.duration(60);
  });
  await expect(page.getByRole('textbox', { name: 'Video instructions' })).toBeEmpty();
  await page.getByRole('button', { name: 'Export reference video', exact: true }).click();
  const download = page.getByRole('link', { name: 'Download reference MP4', exact: true });
  await expect(download).toBeVisible({ timeout: 120000 });
  const pending = page.waitForEvent('download'); await download.click();
  const file = await pending; expect(file.suggestedFilename()).toMatch(/\.mp4$/); expect(await file.failure()).toBeNull();
  const generation = (await scene(page)).generation!;
  expect(generation.guideAssetId).toBeTruthy(); expect(generation.jobId).toBeUndefined(); expect(submissions).toBe(0);
  const response = await page.request.get((await download.getAttribute('href'))!);
  expect(response.headers()['content-type']).toContain('video/mp4'); expect((await response.body()).length).toBeGreaterThan(1000);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; (await import(path)).studio.duration(5);
  });
  await expect(download).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Update reference video', exact: true })).toBeEnabled();
});

for (const mobile of [false, true]) test(`Output opens without a render and keeps the scene interactive on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }, info) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  let uploads = 0, submissions = 0;
  page.on('request', request => {
    if (request.url().includes('/api/assets?role=guide')) uploads++;
    if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions++;
  });
  await openOutput(page);
  const panel = page.getByRole('complementary', { name: 'Output workflow' });
  const editor = page.getByRole('region', { name: 'Scene editor', exact: true });
  await expect(editor).toBeVisible();
  await expect(editor).not.toHaveAttribute('inert');
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Composition preview' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Video instructions' })).toBeEnabled();
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Sunlight on a quiet composition');
  await page.getByRole('combobox', { name: 'Video model' }).selectOption('seedance-mini');
  await page.getByRole('combobox', { name: 'Video resolution' }).selectOption('720p');
  await expect(page.getByRole('button', { name: /^Generate video/ })).toBeEnabled();
  const bounds = (await panel.boundingBox())!;
  if (mobile) { expect(bounds.width).toBe(390); expect(bounds.height).toBeLessThanOrEqual(844 * .56); expect(bounds.y).toBeGreaterThan(250); }
  else {
    expect(bounds.width).toBeLessThanOrEqual(330); expect(bounds.x).toBeGreaterThan(1000);
    const actions = (await page.locator('.header-actions').boundingBox())!;
    const heading = (await panel.locator('.output-sidebar-heading h2').boundingBox())!;
    expect(actions.x + actions.width <= bounds.x - 5 || actions.y + actions.height <= heading.y - 5).toBe(true);
  }
  await expect(page.getByRole('button', { name: 'Output', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath(`output-sidebar-${mobile ? 'mobile' : 'desktop'}.png`) });
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  await expect(panel).toBeHidden();
  await clickOutput(page);
  await expect(page.getByRole('textbox', { name: 'Video instructions' })).toHaveValue('Sunlight on a quiet composition');
  await page.reload(); await openBaseline(page);
  await expect(panel).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Video instructions' })).toHaveValue('Sunlight on a quiet composition');
  await expect(page.getByRole('combobox', { name: 'Video model' })).toHaveValue('seedance-mini');
  await expect(page.getByRole('combobox', { name: 'Video resolution' })).toHaveValue('720p');
  expect(uploads).toBe(0); expect(submissions).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('reference uploads and direction persist before any guide is rendered', async ({ page }) => {
  await openOutput(page);
  let uploads = 0, submissions = 0;
  page.on('request', request => {
    if (request.url().includes('/api/assets?role=guide')) uploads++;
    if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions++;
  });
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Use the attached appearance reference');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  await page.getByLabel('Upload reference images').setInputFiles({ name: 'appearance.png', mimeType: 'image/png', buffer: png });
  const uploaded = page.getByRole('img', { name: 'Uploaded reference 1', exact: true });
  await expect(uploaded).toBeVisible();
  const source = await uploaded.getAttribute('src');
  await expect(page.getByRole('img', { name: 'Video reference 1', exact: true })).toHaveAttribute('src', source!);
  expect((await scene(page)).generation).toBeUndefined();
  await page.reload();
  await expect(uploaded).toHaveAttribute('src', source!);
  await expect(page.getByRole('textbox', { name: 'Video instructions' })).toHaveValue('Use the attached appearance reference');
  await expect(page.getByRole('button', { name: /^Generate video/ })).toBeEnabled();
  expect(uploads).toBe(0); expect(submissions).toBe(0);
});

test('Generate snapshots the ten-second composition and keeps editor changes during guide upload', async ({ page }, info) => {
  test.setTimeout(90000);
  await openOutput(page);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.duration(10); studio.seek(2); });
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Follow this composition in warm light');
  const before = await scene(page);
  let release!: () => void, uploading = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/assets?role=guide*', async route => { uploading = true; await held; await route.continue(); });
  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: /^Generate video/ }).click();
  await expect.poll(() => uploading, { timeout: 30000 }).toBe(true);
  await page.getByRole('button', { name: 'Close Output' }).click();
  const overlay = page.getByRole('region', { name: 'Generation progress' });
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText(/Upload|Sending/);
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Animate', exact: true }).click();
  if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await page.getByRole('slider', { name: 'Timeline playhead', exact: true }).fill('7');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addBox(); });
  const cardBounds = (await overlay.boundingBox())!, timelineBounds = (await page.locator('.timeline-panel').boundingBox())!;
  expect(cardBounds.y + cardBounds.height).toBeLessThanOrEqual(timelineBounds.y - 16);
  await page.screenshot({ path: info.outputPath('output-progress-editor-desktop.png') });
  const edited = await scene(page);
  expect(edited.objects).toHaveLength(before.objects.length + 1);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().time; })).toBe(7);
  await overlay.getByRole('button', { name: 'Open Output', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Output workflow' })).toBeVisible();
  release();
  const input = (await sending).postDataJSON();
  expect(input.project.objects).toEqual(before.objects);
  expect(input.project.tracks).toEqual(before.tracks);
  expect(input.project.duration).toBe(10);
  const guide = await (await page.request.get(`/api/assets/${input.project.generation.guideAssetId}`)).json();
  expect(guide.width).toBe(1280); expect(guide.height).toBe(720); expect(guide.duration).toBeCloseTo(10, 1);
  expect(input.prompt).toBe('Follow this composition in warm light');
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 30000 });
  expect((await scene(page)).objects).toEqual(edited.objects);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().time; })).toBe(7);
  await expect(page.getByText('Generated from an earlier composition.', { exact: true })).toBeVisible();
  await expect(page.locator('video')).toHaveCount(0);
});

test('camera-less guides refresh at the next explicit Generate after Orbit framing changes', async ({ page }) => {
  await openOutput(page); await waitForGuide(page);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Keep this framing with natural materials');
  const before = await scene(page);
  expect(before.camera).toBeUndefined(); expect(before.generation.guideViewSignature).toBeTruthy();
  let uploads = 0;
  page.on('request', request => { if (request.url().includes('/api/assets?role=guide')) uploads++; });
  await page.getByRole('button', { name: 'Close Output' }).click();
  const viewport = page.getByLabel('Interactive 3D character viewport');
  await viewport.hover(); await page.mouse.wheel(0, -300);
  await clickOutput(page);
  expect(uploads).toBe(0);
  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: /^Generate video/ }).click();
  const input = (await sending).postDataJSON();
  expect(input.project.generation.guideViewSignature).not.toBe(before.generation.guideViewSignature);
  expect(input.project.generation.guideAssetId).not.toBe(before.generation.guideAssetId);
  expect(input.project.objects).toEqual(before.objects); expect(input.project.tracks).toEqual(before.tracks);
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 30000 });
});

test('preparation errors stay actionable after closing Output and retry does not create a paid request', async ({ page }) => {
  let fail = true, submissions = 0;
  await page.route('**/api/assets?role=guide*', route => fail ? route.fulfill({ status: 503, json: { error: { code: 'ENCODER_BUSY', message: 'Encoder is busy. Try again.' } } }) : route.continue());
  page.on('request', request => { if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions++; });
  await openOutput(page);
  await openBaseline(page);
  await page.getByRole('button', { name: 'Prepare motion guide', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Encoder is busy', { timeout: 30000 });
  await page.getByRole('button', { name: 'Close Output' }).click();
  await expect(page.getByRole('region', { name: 'Generation progress' })).toContainText(/failed|Encoder/i);
  await page.getByRole('button', { name: 'Open Output', exact: true }).click();
  fail = false;
  await page.getByRole('button', { name: 'Retry preparation', exact: true }).click();
  await expect(page.getByText('Motion guide ready. Reused until your scene changes.')).toBeVisible({ timeout: 30000 });
  expect(submissions).toBe(0);
});

test('more than nine video references block generation before exporting', async ({ page, request }) => {
  await openOutput(page);
  let uploads = 0;
  page.on('request', request => { if (request.url().includes('/api/assets?role=guide')) uploads++; });
  const references = await Promise.all(Array.from({ length: 10 }, async (_, index) => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
    const response = await request.post('/api/assets?role=reference', { headers: { 'Content-Type': 'image/png' }, data: Buffer.concat([png, Buffer.from([index])]) });
    return (await response.json()).id;
  }));
  await page.evaluate(async ids => { const path = '/src/core/store.ts', projectPath = '/src/core/project.ts'; const { studio } = await import(path); const { makeObject } = await import(projectPath); const project = structuredClone(studio.get().project); project.objects[0].referenceAssetIds = ids.slice(0, 5); project.objects.push({ ...makeObject('box'), referenceAssetIds: ids.slice(5) }); studio.import(JSON.stringify(project)); }, references);
  await page.getByRole('textbox', { name: 'Video instructions' }).fill('Natural light');
  await expect(page.getByText('Choose 9 or fewer video references.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Generate video/ })).toBeDisabled();
  expect(uploads).toBe(0);
});

test('generates and downloads images in output, selects video references, and keeps them across guide exports', async ({ page }) => {
  test.setTimeout(90000);
  await openOutput(page); await waitForGuide(page);
  await expect(page.locator('.output-services')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Output', exact: true })).toBeVisible();
  const colors = await page.locator('.output-sidebar').evaluate(node => { const style = getComputedStyle(node); return { accent: style.getPropertyValue('--accent').trim(), text: style.getPropertyValue('--text').trim() }; });
  expect(colors.accent).not.toBe(colors.text);
  const direction = page.getByRole('textbox', { name: 'Video instructions', exact: true });
  await direction.fill('A sunlit room with oak furniture');
  await expect(page.getByRole('complementary', { name: 'Output workflow' })).toBeVisible();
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
  await expect(page.getByRole('button', { name: /^Generate video/ })).toBeEnabled();
  await page.screenshot({ path: 'test-results/output-images-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/output-images-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Close Output' }).click();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addBox(); });
  await clickOutput(page);
  await waitForGuide(page);
  expect((await scene(page)).generation.imageAssetIds).toEqual(pairIds);
  const afterExport = await scene(page);
  expect(afterExport.generation.baselineAssetId).toBe(afterExport.generation.guideAssetId === generated.generation.guideAssetId ? assetId : undefined);
  const baselineButton = page.getByRole('button', { name: 'Use image 1 as baseline' });
  if (await baselineButton.isEnabled() && await baselineButton.getAttribute('aria-pressed') !== 'true') await baselineButton.click();

  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: /^Generate video/ }).click();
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
  await page.reload(); await openBaseline(page);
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
  await expect(page.getByRole('alert')).toContainText('Test image generation failed', { timeout: 15000 });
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
  await expect(page.getByRole('button', { name: /^Generate video/ })).toBeEnabled();
  expect((await scene(page)).generation.imageRequest).toBeUndefined();
  expect(submissions).toBe(0);
  await page.unroute('**/api/projects/*');
  await page.route('**/api/image-jobs', route => route.fulfill({ status: 503, json: { error: { code: 'GEMINI_NOT_CONFIGURED', message: 'Connect Gemini on the server to generate images.' } } }));
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Connect Gemini');
  await expect(page.getByRole('button', { name: /^Generate video/ })).toBeEnabled();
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
  await page.reload(); await openBaseline(page);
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
  await page.reload(); await openBaseline(page);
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
  await expect(page.getByRole('region', { name: 'Uploaded references' })).toBeVisible();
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
  await expect(models).toContainText('Seedance Fast'); await expect(models).toContainText('Seedance Mini');
  await expect(models.locator('option[value="seedance-fast"]')).toHaveAttribute('title', 'Lower latency');
  await expect(models.locator('option[value="seedance-mini"]')).toHaveAttribute('title', 'Lightweight · Lower cost');
  const cost = page.getByRole('region', { name: 'Estimated video cost' });
  await expect(cost).toContainText('$0.65 USD');
  await expect(models).not.toContainText('LTX');
  await models.selectOption('seedance-mini'); await resolution.selectOption('720p');
  await expect(cost).toContainText('$1.24 USD');
  await page.reload(); await openBaseline(page); await waitForGuide(page);

  await expect(models).toHaveValue('seedance-mini'); await expect(resolution).toHaveValue('720p');
  await resolution.selectOption('480p');
  await expect(cost).toContainText('$0.58 USD');
  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await page.getByRole('button', { name: /^Generate video/ }).click();
  expect((await sending).postDataJSON().project.generation).toMatchObject({ videoModel: 'seedance-mini', videoResolution: '480p' });
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(models).toBeEnabled(); await expect(resolution).toBeEnabled();
  await expect(resolution).toHaveValue('480p');
  await expect(cost).toContainText('Next video estimate'); await expect(cost).toContainText('$0.58 USD');
  await page.reload(); await openBaseline(page);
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
  await page.getByRole('button', { name: /^Generate video/ }).click();
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible({ timeout: 15000 });
}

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
  const accepted = page.waitForResponse(response => response.url().endsWith('/api/image-jobs') && response.request().method() === 'POST' && response.status() === 202);
  await page.getByRole('button', { name: 'Generate images', exact: true }).click();
  await accepted;
  await expect(page.getByText('Generating image', { exact: false })).toBeVisible();

  await expect(regenerate).toBeDisabled();
  await page.reload(); await openBaseline(page);
  await expect(page.getByText('Generating image', { exact: false })).toBeVisible();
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
  await page.reload(); await openBaseline(page);
  await expect(direction).toHaveValue(instructions);
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', new RegExp(original.generation.outputAssetId));
  await expect(regenerate).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Estimated video cost' })).toContainText('$1.45 USD');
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
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Recent results' }).getByRole('link', { name: 'Open', exact: true })).toBeVisible();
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

test('failed regeneration preserves the previous download and scene edits are captured on the next request', async ({ page }) => {
  await completedVideo(page);
  const original = await scene(page);
  await page.route('**/api/jobs', route => route.fulfill({ status: 422, json: { error: { code: 'REJECTED', message: 'Test regeneration rejected' } } }));
  const regenerate = page.getByRole('button', { name: /^Regenerate video/ });
  await regenerate.click();
  await expect(page.getByRole('alert')).toContainText('Test regeneration rejected', { timeout: 15000 });
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', new RegExp(original.generation.outputAssetId));
  await expect(regenerate).toBeEnabled();
  await page.getByRole('button', { name: 'Close Output' }).click();
  await page.evaluate(async () => { const module = '/src/core/store.ts'; (await import(module)).studio.duration(6); });
  await clickOutput(page);
  await expect(regenerate).toBeEnabled();
  await expect(page.getByText('Generated from an earlier composition.', { exact: true })).toBeVisible();
  await page.unroute('**/api/jobs');
  const sending = page.waitForRequest(request => request.url().endsWith('/api/jobs') && request.method() === 'POST');
  await regenerate.click();
  expect((await sending).postDataJSON().project.duration).toBe(6);
  await expect(page.getByRole('region', { name: 'Generation status' })).toContainText('Video ready', { timeout: 30000 });
  expect((await scene(page)).generation.guideAssetId).not.toBe(original.generation.guideAssetId);
});

test('removed LTX selections preserve saved results and use Seedance for new requests', async ({ page }) => {
  await completedVideo(page);
  await page.route('**/api/jobs/*', async route => {
    const response = await route.fetch(), job = await response.json();
    await route.fulfill({ response, json: { ...job, videoModel: 'ltx-draft', costEstimate: { currency: 'USD', totalUsd: .04, outputUsd: .04, guideUsd: 0, pricingCheckedAt: '2026-09-25' } } });
  });
  await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    // Drain the completion write before replacing session storage with a legacy fixture.
    const apiModule = '/src/core/api.ts'; await (await import(apiModule)).api.saveProject(studio.get().project);
    studio.generation({ ...studio.get().project.generation, videoModel: 'ltx-draft' }); studio.persistNow();
    const session = JSON.parse(localStorage.getItem('immersift-output-session-v1')!);
    session.job = { ...session.job, videoModel: 'ltx-draft', costEstimate: { currency: 'USD', totalUsd: .04, outputUsd: .04, guideUsd: 0, pricingCheckedAt: '2026-09-25' } };
    localStorage.setItem('immersift-output-session-v1', JSON.stringify(session));
  });
  await page.reload(); await openBaseline(page);
  const models = page.getByRole('combobox', { name: 'Video model' });
  await expect(models).toHaveValue('seedance-fast'); await expect(models.locator('option')).toHaveCount(3);
  await expect(models).not.toContainText('LTX');
  await expect(page.getByText('Cost details', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Estimated video cost' })).not.toContainText('$0.04 USD');
  await expect(page.getByRole('button', { name: /^Regenerate video/ })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Estimated video cost' })).toContainText('$0.65 USD');
  await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    const { jobId: _jobId, ...generation } = studio.get().project.generation;
    studio.generation(generation); studio.persistNow();
    localStorage.removeItem('immersift-output-session-v1');
  });
  await page.reload(); await openBaseline(page);
  await expect(page.getByRole('region', { name: 'Estimated video cost' })).toContainText('$0.65 USD');
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Regenerate video/ })).toBeEnabled();
});
