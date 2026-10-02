import { test, expect } from '@playwright/test';

test('keeps YOLO beside the chatbox and secondary options collapsed', async ({ page }, info) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  const composer = page.locator('.director-composer');
  await expect(composer.getByRole('checkbox', { name: 'YOLO mode' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Director target object' })).toBeHidden();
  await expect(page.getByLabel('Director environment quality')).toBeHidden();
  await composer.getByRole('checkbox', { name: 'YOLO mode' }).check();
  await expect(page.getByRole('log')).toContainText('apply it directly');
  await page.screenshot({ path: info.outputPath('director-compact-desktop.png') });
  await page.getByText('Options', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Director target object' })).toBeVisible();
  await expect(page.getByLabel('Director environment quality')).toBeVisible();
  await page.getByLabel('Message director').fill('Add a prop here');
  await page.getByRole('button', { name: 'Pick placement point', exact: true }).click();
  await expect(page.getByLabel('Message director')).toHaveValue('Add a prop here');
  await expect(page.locator('.director-message.user')).toHaveCount(0);
  await page.getByText('Options', { exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(composer.getByRole('checkbox', { name: 'YOLO mode' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send to director' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('director-compact-mobile.png') });
});
