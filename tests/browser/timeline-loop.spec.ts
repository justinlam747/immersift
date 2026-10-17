import { expect, test } from '@playwright/test';

test('main timeline loop toggles wrapping and stopping at the end', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Animate', exact: true }).click();
  const loop = page.getByRole('button', { name: 'Loop timeline', exact: true });
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
  async function finish() {
    return page.evaluate(async () => {
      const path = '/src/core/store.ts'; const { studio } = await import(path);
      const end = studio.get().project.duration;
      studio.patch({ time: end - .1, playing: true }); studio.tick(.2);
      const { time, playing } = studio.get(); studio.patch({ playing: false });
      return { time, playing, end };
    });
  }
  const stopped = await finish();
  expect(stopped.time).toBe(stopped.end); expect(stopped.playing).toBe(false);
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  const wrapped = await finish();
  expect(wrapped.time).toBeLessThan(.2); expect(wrapped.playing).toBe(true);
  await page.getByRole('button', { name: 'Expand timeline' }).click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
});
