import { expect, test } from '@playwright/test';

test('Workflow opens as playable video nodes and renders a one-minute composition', async ({ page }, info) => {
  test.setTimeout(180000);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeObject } = await import(projectPath);
    studio.spawn({ ...makeObject('box'), position: [0, 0, 0], dimensions: [1.8, 1.8, 1.8] });
  });
  const button = page.getByRole('button', { name: 'Shot workflow', exact: true });
  await expect(button).toHaveText(''); await button.click();
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await expect(panel.locator('.workflow-canvas')).toBeVisible();
  await panel.getByLabel('Composition duration', { exact: true }).selectOption('60');
  await panel.getByRole('button', { name: 'Save camera take', exact: true }).click();
  await panel.getByRole('button', { name: 'Reference branch', exact: true }).click();
  await expect(panel.getByLabel('Reference duration', { exact: true })).toHaveValue('60');
  await panel.getByRole('button', { name: 'Render reference', exact: true }).click();
  const video = panel.locator('.react-flow__node').filter({ hasText: 'Reference Render' }).locator('video');
  await expect(video).toBeVisible({ timeout: 120000 });
  const playback = await video.evaluate(async (element: HTMLVideoElement) => {
    if (element.readyState < 1) await new Promise<void>((resolve, reject) => { element.onloadedmetadata = () => resolve(); element.onerror = () => reject(new Error('Video did not decode')); });
    element.muted = true; await element.play();
    return { duration: element.duration, paused: element.paused, controls: element.controls };
  });
  expect(playback.duration).toBeCloseTo(60, 1); expect(playback.paused).toBe(false); expect(playback.controls).toBe(true);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(.1);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  await page.screenshot({ path: info.outputPath('reference-video-node.png'), fullPage: true });
  await page.reload(); await button.click();
  await expect(panel.getByLabel('Composition duration', { exact: true })).toHaveValue('60');
  await expect(panel.locator('.react-flow__node').filter({ hasText: 'Reference Render' }).locator('video')).toBeVisible();
});
