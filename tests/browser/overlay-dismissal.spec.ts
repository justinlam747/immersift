import { expect, test } from '@playwright/test';

test('viewport notices and preview banners can close without altering the scene', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.patch({ project: { ...studio.get().project, environment: { assetId: 'saved-splat', name: 'Saved world', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, provenance: { name: 'Saved world', prompt: '', quality: 'standard', model: 'marble-1.1', worldId: 'world' } } } });
  });
  const notice = page.locator('.skybox-status').filter({ hasText: /could not|failed|Gaussian splats/i });
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Dismiss notice' }).click();
  await expect(notice).toHaveCount(0);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.patch({ preview: { ...studio.get().project } }); });
  await expect(page.locator('.preview-banner')).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss preview notice' }).click();
  await expect(page.locator('.preview-banner')).toHaveCount(0);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); return !!studio.get().preview && studio.get().project.environment?.assetId === 'saved-splat'; })).toBe(true);
});

test('a sidebar narrows only the timeline and preserves viewport and canvas dimensions', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Animate', exact: true }).click();
  const timeline = page.locator('.timeline-panel');
  const before = await timeline.boundingBox();
  const scene = page.getByRole('region', { name: 'Scene editor', exact: true });
  const viewport = await scene.boundingBox(), canvas = await scene.locator('canvas').first().boundingBox();
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Director', exact: true })).toBeVisible();
  await expect.poll(async () => (await timeline.boundingBox())!.width).toBeLessThan(before!.width - 200);
  expect(await scene.boundingBox()).toEqual(viewport);
  expect(await scene.locator('canvas').first().boundingBox()).toEqual(canvas);
  await page.getByRole('button', { name: 'Close director', exact: true }).click();
  await expect.poll(async () => (await timeline.boundingBox())!.width).toBe(before!.width);
});
