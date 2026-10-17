import { expect, test } from '@playwright/test';
import type { Job } from '../../src/core/api';

for (const mobile of [false, true]) test(`video timing and compact monitoring survive closing Output on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }, info) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const now = new Date('2026-10-10T12:00:00Z');
  // Keep elapsed time fixed while allowing the editor and Output to load.
  await page.clock.setFixedTime(now);
  const at = (offset: number) => new Date(now.getTime() + offset * 1000).toISOString();
  let checks = 0;
  let job: Job = { id: 'timed-video', projectId: 'project', mode: 'live', status: 'queued', guideAssetId: 'timed-guide', referenceAssetIds: [], prompt: 'Test', duration: 5, resolution: '480p', createdAt: at(-90), submittedAt: at(-80), queuePosition: 0, lastCheckedAt: at(0) };
  await page.route('**/api/jobs/timed-video', route => { checks++; return route.fulfill({ json: job }); });
  await page.goto('/#editor');
  const editor = page.getByRole('region', { name: 'Scene editor', exact: true });
  await expect(editor).toHaveAttribute('aria-busy', 'false');
  job = { ...job, projectId: await page.evaluate(async () => { const module = '/src/core/store.ts'; return (await import(module)).studio.get().project.id; }) };
  await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    studio.generation({ guideAssetId: 'timed-guide', sourceSignature: 'test', jobId: 'timed-video' });
  });
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  const status = page.getByRole('region', { name: 'Generation status', exact: true });
  await expect(status.locator('[aria-label="Total elapsed time"]')).toContainText('1m 30s');
  await expect(status).toContainText(/queue position.*1/i);
  await status.getByText('Timing details', { exact: true }).click();
  await expect(status).toContainText('Queue: 1m 20s');
  await page.getByRole('button', { name: 'Close Output', exact: true }).click();
  const compact = page.getByRole('region', { name: 'Generation progress', exact: true });
  await expect(compact).toBeVisible();
  await expect(compact).toContainText(/queued/i);
  await page.reload();
  await expect(compact).toBeVisible();
  await expect(compact).toContainText(/queued/i);
  await expect(compact.locator('[aria-label="Total elapsed time"]')).toContainText('1m 30s');
  await expect(compact).toContainText(/queue position.*1/i);
  await expect(editor).not.toHaveAttribute('inert');
  await expect(page.getByRole('button', { name: 'Output', exact: true })).toBeEnabled();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  job = { ...job, status: 'running', runningAt: at(0), lastCheckedAt: at(5) };
  await page.clock.fastForward(5000);
  await expect(compact).toContainText('Generating video');
  await expect(compact.locator('[aria-label="Total elapsed time"]')).toContainText('1m 35s');
  await expect(compact).not.toContainText(/queue position/i);
  await compact.getByRole('button', { name: 'Open Output', exact: true }).click();
  await expect(status).toContainText('Generation: 5s');
  await expect(status.locator('[aria-label="Total elapsed time"]')).toContainText('1m 35s');
  job = { ...job, providerCompletedAt: at(5), lastCheckedAt: at(10) };
  await page.clock.fastForward(5000);
  await expect(status).toContainText('Downloading video');
  await expect(status).toContainText('Download & save: 5s');
  await page.getByRole('button', { name: 'Close Output', exact: true }).click();
  await expect(compact).toContainText(/Downloading/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const box = (await compact.boundingBox())!;
  if (mobile) { const view = (await page.locator('.camera-switch').boundingBox())!; expect(box.y + box.height).toBeLessThanOrEqual(view.y - 2); }
  expect(box.width).toBeLessThanOrEqual(mobile ? 390 : 350);
  expect(box.height).toBeLessThan(300);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.screenshot({ path: info.outputPath(`generation-monitor-${mobile ? 'mobile' : 'desktop'}.png`) });
  await compact.getByRole('button', { name: 'Minimize generation progress', exact: true }).click();
  await expect(compact.getByLabel('Generation stages', { exact: true })).toBeHidden();
  expect((await compact.boundingBox())!.height).toBeLessThan(box.height);
  await expect(compact.locator('[aria-label="Total elapsed time"]')).toContainText('1m 40s');
  await compact.getByRole('button', { name: 'Expand generation progress', exact: true }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(compact.locator('.output-status-spinner')).toHaveCSS('animation-name', 'none');
  job = { ...job, status: 'completed', outputAssetId: 'timed-result', finishedAt: at(11), lastCheckedAt: at(11) };
  await page.clock.fastForward(5000);
  await expect(compact).toContainText('Video ready');
  await expect(compact).toContainText('1m 41s');
  const finishedChecks = checks;
  await page.clock.fastForward(60000);
  await expect(compact).toContainText('1m 41s');
  expect(checks).toBe(finishedChecks);
  await compact.getByRole('button', { name: 'Open Output', exact: true }).click();
  await expect(status.locator('[aria-label="Total elapsed time"]')).toContainText('1m 41s');
  await expect(page.getByRole('link', { name: 'Download video', exact: true })).toHaveAttribute('href', /timed-result/);
  await expect(page.locator('video')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const mobile of [false, true]) test(`character progress keeps elapsed time through stages and reload on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const now = new Date('2026-10-02T12:00:00Z');
  // Freeze elapsed time without pausing the timers that resolve lazy editor loading.
  await page.clock.setFixedTime(now);
  const advanceTime = (seconds: number) => page.clock.setFixedTime(new Date(now.getTime() + seconds * 1000));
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
  await advanceTime(5);
  await expect(progress.locator('time')).toContainText('1m 35s');
  stage = 'optimize'; await advanceTime(6);
  await expect(progress).toContainText('Optimizing the character mesh');
  await expect(progress.locator('time')).toContainText('1m 36s');
  await page.reload(); await open();
  await expect(progress).toContainText('Optimizing the character mesh');
  stage = 'rig'; await advanceTime(7);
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
  status = 'completed'; await advanceTime(9);
  await expect(progress).toHaveCount(0);
});
