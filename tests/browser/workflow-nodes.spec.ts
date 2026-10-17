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
  const clock = () => page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    return { time: studio.get().time, playing: studio.get().playing };
  });
  await expect.poll(async () => (await clock()).playing).toBe(true);
  await expect.poll(async () => (await clock()).time).toBeGreaterThan(.1);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  await expect.poll(async () => (await clock()).playing).toBe(false);
  await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 2; });
  await expect.poll(async () => (await clock()).time).toBeCloseTo(2, 1);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path); studio.duration(5);
  });
  await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 8; });
  await expect.poll(async () => (await clock()).time).toBeCloseTo(8, 1);
  expect(await page.evaluate(async () => {
    const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.duration;
  })).toBe(5);
  // These are the same actions used by the timeline slider and Play button.
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.seek(4); studio.togglePlay();
  });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(4);
  await video.evaluate((element: HTMLVideoElement) => { element.playbackRate = 2; });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(1);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path); studio.togglePlay();
  });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  // A second copy of the same node preview must take ownership without two videos playing.
  const detailVideo = panel.locator('.workflow-detail video').first();
  await expect(detailVideo).toBeVisible();
  await detailVideo.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  await expect.poll(async () => (await clock()).playing).toBe(true);
  await detailVideo.evaluate((element: HTMLVideoElement) => element.pause());
  await panel.locator('.workflow-history summary').click();
  const historyVideo = panel.locator('.workflow-history video').first();
  await historyVideo.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
  await expect.poll(async () => (await clock()).playing).toBe(true);
  expect(Number.isFinite((await clock()).time)).toBe(true);
  await historyVideo.evaluate((element: HTMLVideoElement) => element.pause());
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.patch({ loop: true }); studio.seek(59.9); studio.togglePlay();
  });
  await expect.poll(() => historyVideo.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeLessThan(1);
  await expect.poll(async () => (await clock()).playing).toBe(true);
  await panel.getByRole('button', { name: 'Close workflow', exact: true }).click();
  await expect.poll(async () => (await clock()).playing).toBe(false);
  await expect.poll(async () => (await clock()).time).toBeLessThanOrEqual(5);
  await button.click();
  await panel.getByLabel('Composition duration', { exact: true }).selectOption('60');
  await page.screenshot({ path: info.outputPath('reference-video-node.png'), fullPage: true });
  await page.reload(); await button.click();
  await expect(panel.getByLabel('Composition duration', { exact: true })).toHaveValue('60');
  await expect(panel.locator('.react-flow__node').filter({ hasText: 'Reference Render' }).locator('video')).toBeVisible();
});
