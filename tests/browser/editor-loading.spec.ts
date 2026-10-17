import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) test(`centers editor loading and clears it when ready at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/models/humanoid.glb', async route => { await gate; await route.continue(); });
  await page.goto('/#editor');
  const editor = page.getByRole('region', { name: 'Scene editor', exact: true });
  const loading = editor.getByRole('status').filter({ hasText: 'Loading editor…' });
  try {
    await expect(editor).toHaveAttribute('aria-busy', 'true');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveCSS('font-size', '0px');
    expect(await loading.evaluate(element => getComputedStyle(element, '::before').backgroundImage)).toContain('editor-loading-blocks.svg');
    const position = await loading.evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      const text = range.getBoundingClientRect(), viewport = element.parentElement!.getBoundingClientRect();
      return { x: Math.abs(text.x + text.width / 2 - viewport.x - viewport.width / 2), y: Math.abs(text.y + text.height / 2 - viewport.y - viewport.height / 2), animation: getComputedStyle(element, '::before').animationName };
    });
    expect(position.x).toBeLessThan(2); expect(Math.abs(position.y - 32)).toBeLessThan(2);
    expect(position.animation).toBe('none');
  } finally { release(); }
  await expect(editor).toHaveAttribute('aria-busy', 'false');
  await expect(loading).toHaveCount(0);
});

test('shows the startup error instead of leaving the editor loading', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
      if (String(args[0]).startsWith('webgl')) return null;
      return original.apply(this, args);
    } as typeof original;
  });
  await page.goto('/#editor');
  await expect(page.getByRole('alert')).toContainText('could not start WebGL');
  await expect(page.locator('.editor-loading')).toHaveCount(0);
});
