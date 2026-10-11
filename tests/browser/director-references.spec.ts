import { test, expect } from '@playwright/test';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64');

test('drops images into the Director conversation and composer', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  for (const [selector, name] of [['.director-messages', 'chat.png'], ['.director-composer textarea', 'composer.png']]) {
    const dataTransfer = await page.evaluateHandle(({ bytes, name }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
      return transfer;
    }, { bytes: Array.from(png), name });
    await page.locator(selector).dispatchEvent('dragenter', { dataTransfer });
    await expect(page.getByText('Drop images to attach')).toBeVisible();
    await page.locator(selector).dispatchEvent('drop', { dataTransfer });
    await expect(page.getByText('Drop images to attach')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Director references' }).getByRole('img', { name })).toBeVisible();
    // The same image bytes deduplicate to one asset; remove it before testing the next drop target.
    if (name === 'chat.png') await page.getByRole('button', { name: 'Remove reference chat.png' }).click({ force: true });
    await dataTransfer.dispose();
  }
  await page.getByLabel('Message director').focus();
  await expect(page.getByLabel('Message director')).toHaveCSS('outline-style', 'none');
  await page.getByRole('button', { name: 'Clear director chat' }).focus();
  await expect(page.getByRole('button', { name: 'Clear director chat' })).toHaveCSS('outline-style', 'none');
});
test('keeps composer text when Enter is pressed during a reference upload', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/assets?role=reference', async route => { await gate; await route.continue(); });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByLabel('Message director').fill('Follow the reference image');
  await page.getByLabel('Director reference images').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByText('Uploading references…')).toBeVisible();
  await page.getByLabel('Message director').press('Enter');
  await expect(page.getByLabel('Message director')).toHaveValue('Follow the reference image');
  release(); await expect(page.getByRole('button', { name: 'Remove reference room.png' })).toBeVisible();
});
test('uploads a reference in Director and automatically applies an image-only environment task', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByLabel('Director reference images').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('button', { name: 'Remove reference room.png' })).toBeVisible();
  await page.getByText('Options', { exact: true }).click();
  await page.getByLabel('Director environment quality').selectOption('draft');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.getByRole('log')).toContainText('Changes applied');
  const proposal = await page.evaluate(async () => { const sessionPath = '/src/core/directorSession.ts', storePath = '/src/core/store.ts'; const { studio } = await import(storePath); return (await import(sessionPath)).directorSession(studio.get().project.id).get().proposal; });
  expect(proposal.actions).toHaveLength(1); expect(proposal.actions[0]).toMatchObject({ quality: 'draft', prompt: '', referenceMode: 'follow' });
  await expect(page.getByRole('region', { name: 'Director proposal' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear director chat' }).click();
  await expect(page.getByRole('button', { name: 'Remove reference room.png' })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('shows photo-only references above the composer with hover and keyboard removal', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByLabel('Director reference images').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: png });
  const references = page.getByRole('region', { name: 'Director references' });
  const image = references.getByRole('img', { name: 'room.png' });
  const remove = references.getByRole('button', { name: 'Remove reference room.png' });
  await expect(image).toBeVisible();
  await expect(references.locator('input:not([type="file"]), figcaption')).toHaveCount(0);
  await expect(page.locator('.director-composer .director-references')).toHaveCount(0);
  const referenceBox = await references.boundingBox(), composerBox = await page.locator('.director-composer').boundingBox();
  expect(referenceBox!.y + referenceBox!.height).toBeLessThan(composerBox!.y);
  await page.mouse.move(0, 0);
  await expect(remove).toHaveCSS('opacity', '0');
  await image.hover();
  await expect(remove).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await expect(remove).toHaveCSS('opacity', '0');
  await remove.focus();
  await expect(remove).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  await expect(image).toHaveCount(0);
});

test('keeps reference removal available on touch screens', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByLabel('Director reference images').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: png });
  const remove = page.getByRole('button', { name: 'Remove reference room.png' });
  await expect(remove).toHaveCSS('opacity', '1');
  await remove.tap();
  await expect(remove).toHaveCount(0);
  await context.close();
});
