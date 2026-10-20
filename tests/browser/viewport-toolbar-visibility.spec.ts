import { expect, test } from '@playwright/test';
import { CAMERA_ID, makeCamera, makeProject } from '../../src/core/project';

for (const width of [1440, 390]) test(`editor tools hide in other views and return with an Editor pane at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  const project = { ...makeProject(), camera: makeCamera() };
  await page.addInitScript(value => localStorage.setItem('take-one-scene-v1', JSON.stringify(value)), project);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const tools = page.locator('.viewport-tools');
  const view = page.getByLabel('View 1 type', { exact: true });
  await expect(tools).toBeVisible();
  for (const type of ['workflows', 'pov', 'phone', 'video', `camera:${CAMERA_ID}`]) {
    await view.selectOption(type);
    await expect(tools).toHaveCount(0);
    await expect(view).toBeVisible();
    await expect(view).toBeInViewport();
    const header = (await view.boundingBox())!;
    expect(header.x).toBeLessThan(32);
    expect(header.y).toBeLessThan(32);
  }
  await view.selectOption('workflows');
  await page.screenshot({ path: info.outputPath('workflows-without-editor-tools.png') });
  await page.getByRole('button', { name: 'Split view 1', exact: true }).focus();
  await page.keyboard.press('Enter');
  const second = page.getByLabel('View 2 type', { exact: true });
  await second.selectOption('editor');
  await expect(tools).toBeVisible();
  await second.selectOption('video');
  await expect(tools).toHaveCount(0);
  await view.selectOption('editor');
  await expect(tools).toBeVisible();
  await expect(tools.getByRole('group', { name: 'Rendering mode', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
