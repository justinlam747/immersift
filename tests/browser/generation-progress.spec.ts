import { expect, test } from '@playwright/test';

for (const mobile of [false, true]) test(`character progress keeps elapsed time through stages and reload on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const now = new Date('2026-10-02T12:00:00Z');
  await page.clock.install({ time: now });
  let stage = 'generate', status = 'running';
  const createdAt = new Date(now.getTime() - 90000).toISOString();
  await page.route('**/api/character-jobs?*', route => route.fulfill({ json: [{
    id: 'progress-character', projectId: 'progress-project', name: 'Tripo character', prompt: 'A person',
    status, stage, createdAt, progress: 0, taskIds: {},
  }] }));
  async function open() {
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
    await page.getByLabel('Objects section', { exact: true }).selectOption('character');
  }
  await page.goto('/#editor'); await open();
  const panel = page.getByRole('region', { name: 'Generate character', exact: true });
  const progress = panel.locator('.progress-status');
  await expect(progress).toContainText('Generating with Tripo H3.1');
  await expect(progress.locator('.lucide-loader-circle')).toBeVisible();
  await expect(progress.locator('time')).toContainText('1m 30s');
  await page.clock.fastForward(5000);
  await expect(progress.locator('time')).toContainText('1m 35s');
  stage = 'rig'; await page.clock.fastForward(2000);
  await expect(progress).toContainText('Rigging with Meshy');
  await expect(progress.locator('time')).toContainText('1m 37s');
  await progress.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/generation-progress-${mobile ? 'mobile' : 'desktop'}.png` });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(progress.locator('svg')).toHaveCSS('animation-name', 'none');
  await page.reload(); await open();
  await expect(progress).toContainText('Rigging with Meshy');
  await expect(progress.locator('time')).not.toHaveText('0s elapsed');
  status = 'completed'; await page.clock.fastForward(2000);
  await expect(progress).toHaveCount(0);
});
