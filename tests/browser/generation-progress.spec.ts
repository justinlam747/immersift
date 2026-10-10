import { expect, test } from '@playwright/test';
import type { Job } from '../../src/core/api';

for (const mobile of [false, true]) test(`video timing tracks queue and generation and freezes completion on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const now = new Date('2026-10-10T12:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  const at = (offset: number) => new Date(now.getTime() + offset * 1000).toISOString();
  let job: Job = { id: 'timed-video', projectId: 'project', mode: 'live', status: 'queued', guideAssetId: 'timed-guide', referenceAssetIds: [], prompt: 'Test', duration: 5, resolution: '480p', createdAt: at(-90), submittedAt: at(-80), queuePosition: 0, lastCheckedAt: at(0) };
  await page.route('**/api/jobs/timed-video', route => route.fulfill({ json: job }));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    studio.generation({ guideAssetId: 'timed-guide', sourceSignature: 'test', jobId: 'timed-video' });
  });
  async function open() {
    const button = page.getByRole('button', { name: 'Output', exact: true });
    if (!await button.isVisible()) await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await button.click();
  }
  await open();
  const status = page.getByRole('region', { name: 'Generation status' });
  await expect(status.locator('time[aria-label="Elapsed time"]')).toContainText('1m 30s');
  await expect(status).toContainText('Provider queue position: 1');
  await status.getByText('Timing details', { exact: true }).click();
  await expect(status).toContainText('Queue: 1m 20s');
  job = { ...job, status: 'running', runningAt: at(0) };
  await page.clock.fastForward(5000);
  await expect(status).toContainText('Generating your video');
  await expect(status).toContainText('Generation: 5s');
  await expect(status).not.toContainText('Provider queue position');
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click(); await open();
  await expect(status.locator('time[aria-label="Elapsed time"]')).toContainText('1m 35s');
  job = { ...job, providerCompletedAt: at(5) };
  await page.clock.fastForward(5000);
  await expect(status).toContainText('Downloading and saving your video');
  await expect(status).toContainText('Download & save: 5s');
  job = { ...job, status: 'completed', finishedAt: at(11) };
  await page.clock.fastForward(5000);
  await expect(status).toContainText('Total time: 1m 41s');
  await page.clock.fastForward(60000);
  await expect(status).toContainText('Total time: 1m 41s');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const mobile of [false, true]) test(`character progress keeps elapsed time through stages and reload on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const now = new Date('2026-10-02T12:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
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
