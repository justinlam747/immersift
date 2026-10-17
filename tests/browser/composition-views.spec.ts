import { expect, test } from '@playwright/test';

test('Video is a blank background view that can split and switch back to Editor', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  const selector = page.getByRole('combobox', { name: 'View 1 type', exact: true });
  await expect(selector.locator('option[value="video"]')).toHaveText('Video');
  await expect(selector.locator('option[value="workflows"]')).toHaveText('Workflows');
  await selector.selectOption('video');
  const background = page.getByRole('img', { name: 'Blank video view', exact: true });
  await expect(background).toBeVisible();
  await expect(background).toHaveCSS('background-color', 'oklch(1 0 0)');
  await expect(background).toBeEmpty();
  const pane = page.locator('.composition-pane[data-view="video"]');
  expect(await background.boundingBox()).toEqual(await pane.boundingBox());
  await page.getByRole('button', { name: 'Split view 1', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(background).toHaveCount(2);
  await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('editor');
  await expect(background).toHaveCount(1);
  await selector.selectOption('editor');
  await expect(background).toHaveCount(0);
});

test('Camera is available in the view selector before adding a scene camera', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const selector = page.getByRole('combobox', { name: 'View 1 type', exact: true });
  await selector.selectOption({ label: 'Camera' });
  await expect(selector).toHaveValue('camera:__shot_camera__');
  await page.getByRole('button', { name: 'Orbit', exact: true }).click();
  await expect(selector).toHaveValue('editor');
  await page.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect(selector).toHaveValue('camera:__shot_camera__');
  await expect(page.locator('.composition-pane')).toHaveAttribute('data-view', 'camera:__shot_camera__');
  await selector.selectOption('editor');
  await selector.selectOption({ label: 'Camera' });
  await expect(selector).toHaveValue('camera:__shot_camera__');
});

test('corner drags split composition into four selectable views and dividers resize them', async ({ page }, info) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  const cameraId = await page.evaluate(async () => { const p = '/src/core/store.ts', c = '/src/core/project.ts'; const { studio } = await import(p); studio.addCamera(); studio.patch({ selectionActive: false }); return (await import(c)).sceneCameras(studio.get().project)[0].id; });
  const original = await page.evaluate(async () => { const p = '/src/core/store.ts'; return (await import(p)).studio.get().project; });
  async function split(index: number, axis: 'x' | 'y') {
    const pane = page.locator('.composition-pane').nth(index - 1), box = await pane.boundingBox();
    const corner = page.getByRole('button', { name: `Split view ${index}`, exact: true }), grip = await corner.boundingBox();
    await page.mouse.move(grip!.x + 18, grip!.y + 18); await page.mouse.down();
    await page.mouse.move(axis === 'x' ? box!.x + box!.width / 2 : grip!.x + 18, axis === 'y' ? box!.y + box!.height / 2 : grip!.y + 18, { steps: 12 });
    await page.mouse.up();
  }
  await split(1, 'x'); await expect(page.locator('.composition-pane')).toHaveCount(2);
  await split(1, 'y'); await expect(page.locator('.composition-pane')).toHaveCount(3);
  await split(3, 'y'); await expect(page.locator('.composition-pane')).toHaveCount(4);
  await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('pov');
  await page.getByRole('combobox', { name: 'View 3 type', exact: true }).selectOption(`camera:${cameraId}`);
  await expect(page.getByRole('combobox', { name: 'View 3 type', exact: true })).toHaveValue(`camera:${cameraId}`);
  await expect(page.getByRole('combobox', { name: 'View 2 POV character' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Camera view', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Desktop camera', { exact: true })).toHaveCount(0);
  await expect(page.locator('.desktop-camera-hint')).toHaveCount(0);
  await expect(page.getByText('Robot POV', { exact: true })).toHaveCount(0);
  const panes = await page.locator('.composition-pane').evaluateAll(elements => elements.map(element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }));
  expect(panes[1].y).toBeGreaterThan(panes[0].y); expect(panes[2].x).toBeGreaterThan(panes[0].x);
  const divider = page.getByRole('separator', { name: 'Resize views 1' });
  await divider.focus(); await divider.press('ArrowRight'); await expect(divider).toHaveAttribute('aria-valuenow', '55');
  await page.screenshot({ path: info.outputPath('composition-four-views.png') });
  await page.getByRole('button', { name: 'Close view 2', exact: true }).click(); await expect(page.locator('.composition-pane')).toHaveCount(3);
  expect(await page.evaluate(async () => { const p = '/src/core/store.ts'; return (await import(p)).studio.get().project; })).toEqual(original);
});

test('Editor panes keep independent orbit views and remain usable on mobile', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  const split = page.getByRole('button', { name: 'Split view 1', exact: true });
  await split.focus(); await split.press('Enter');
  await expect(page.locator('.composition-pane')).toHaveCount(2);
  const left = (await page.locator('.composition-pane').nth(0).boundingBox())!, right = (await page.locator('.composition-pane').nth(1).boundingBox())!;
  const clip = { x: right.x + 10, y: right.y + 110, width: right.width - 20, height: right.height - 150 };
  const before = await page.screenshot({ clip });
  const leftClip = { x: left.x + 10, y: left.y + 110, width: left.width - 20, height: left.height - 150 };
  const beforeLeft = await page.screenshot({ clip: leftClip });
  await page.mouse.move(left.x + left.width * .3, left.y + left.height * .3); await page.mouse.down();
  await page.mouse.move(left.x + left.width * .3 + 100, left.y + left.height * .3 + 30, { steps: 12 }); await page.mouse.up();
  const after = await page.screenshot({ clip });
  expect(after.equals(before)).toBe(true);
  expect((await page.screenshot({ clip: leftClip })).equals(beforeLeft)).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('combobox', { name: 'View 1 type', exact: true })).toBeInViewport();
  await expect(page.getByRole('combobox', { name: 'View 2 type', exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
