import { expect, test } from '@playwright/test';

test('split view selectors align with the toolbar and match its height', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.getByRole('button', { name: 'Split view 1', exact: true }).press('Enter');
  const toolbar = (await page.locator('.header-transform-tools .viewport-tools').boundingBox())!;
  for (const header of await page.locator('.composition-view-header').all()) {
    const box = (await header.boundingBox())!;
    expect(box.y).toBeCloseTo(toolbar.y, 0);
    expect(box.height).toBe(toolbar.height);
  }
  const first = (await page.locator('.composition-view-header').first().boundingBox())!;
  expect(first.x).toBeGreaterThanOrEqual(toolbar.x + toolbar.width + 7);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('combobox', { name: 'View 1 type', exact: true })).toBeInViewport();
  await expect(page.getByRole('combobox', { name: 'View 2 type', exact: true })).toBeInViewport();
});
