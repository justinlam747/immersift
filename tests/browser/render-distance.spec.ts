import { expect, test } from '@playwright/test';

test('render distance updates editor cameras and persists across reloads', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const path = '/tests/browser/helpers/render-distance-harness.ts';
    (window as any).renderDistanceObserver = (await import(path)).observeRenderDistances();
  });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  const distance = page.getByRole('spinbutton', { name: 'Render distance', exact: true });
  await expect(distance).toHaveValue('60');
  await distance.fill('250'); await distance.press('Enter');
  await expect.poll(() => page.evaluate(() => {
    const cameras = [...(window as any).renderDistanceObserver.cameras];
    return cameras.some((camera: any) => camera.far === 250 && camera.position.distanceTo({ x: 3.1, y: 2.1, z: 5.2 }) < .001);
  })).toBe(true);
  await distance.fill('0'); await distance.press('Enter'); await expect(distance).toHaveValue('250');
  await page.evaluate(() => (window as any).renderDistanceObserver.dispose());
  await page.reload(); await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await expect(distance).toHaveValue('250');
  await distance.fill('60'); await distance.press('Enter');
});
