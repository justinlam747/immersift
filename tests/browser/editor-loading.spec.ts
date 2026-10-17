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
    const spinner = await loading.evaluate(element => {
      const style = getComputedStyle(element, '::before');
      return { width: style.width, height: style.height, borderWidth: style.borderTopWidth, radius: style.borderRadius, image: style.backgroundImage };
    });
    expect(spinner).toEqual({ width: '16px', height: '16px', borderWidth: '2px', radius: '50%', image: 'none' });
    const position = await loading.evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      const text = range.getBoundingClientRect(), viewport = element.parentElement!.getBoundingClientRect();
      const ring = getComputedStyle(element, '::before'), diameter = parseFloat(ring.height) + parseFloat(ring.borderTopWidth) + parseFloat(ring.borderBottomWidth);
      return { x: Math.abs(text.x + text.width / 2 - viewport.x - viewport.width / 2), y: Math.abs(text.y + text.height / 2 - diameter / 2 - viewport.y - viewport.height / 2), animation: ring.animationName };
    });
    expect(position.x).toBeLessThan(2); expect(position.y).toBeLessThan(2);
    expect(position.animation).toBe('none');
  } finally { release(); }
  await expect(editor).toHaveAttribute('aria-busy', 'false');
  await expect(loading).toHaveCount(0);
});

test('uses the same animated ring while the editor module loads', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/src/Editor.tsx*', async route => { await gate; await route.continue(); });
  await page.goto('/#editor', { waitUntil: 'domcontentloaded' });
  const loading = page.getByRole('status').filter({ hasText: 'Loading editor…' });
  try {
    await expect(loading).toBeVisible();
    const spinner = await loading.evaluate(element => {
      const style = getComputedStyle(element, '::before');
      return { width: style.width, height: style.height, animation: style.animationName, duration: style.animationDuration };
    });
    expect(spinner).toEqual({ width: '16px', height: '16px', animation: 'loading-spin', duration: '0.8s' });
    await page.screenshot({ path: info.outputPath('editor-spinner.png') });
  } finally { release(); }
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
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
