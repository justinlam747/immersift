import { test, expect } from '@playwright/test';

test('loader keeps fallback fonts hidden until delayed fonts are ready', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/fonts/*.woff', async route => { await gate; await route.continue(); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('status', { name: 'Loading Immersive' })).toBeVisible();
  await expect(page.locator('main')).toBeHidden();
  release();
  await expect(page.locator('html')).not.toHaveClass(/is-loading/);
  await expect(page.locator('main')).toBeVisible();
  expect(await page.evaluate(() => document.fonts.check('500 20px Caros'))).toBe(true);
});

test('font URLs are versioned and cached on a repeat visit', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('html')).not.toHaveClass(/is-loading/);
  const font = await page.locator('link[as="font"]').first().getAttribute('href');
  expect(font).toMatch(/caros-regular\.[a-f0-9]{12}\.woff$/);
  const response = await page.request.get(font);
  expect(response.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  await page.reload();
  await expect(page.locator('html')).not.toHaveClass(/is-loading/);
  const fonts = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => entry.name.endsWith('.woff')).map(entry => entry.transferSize));
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every(size => size === 0)).toBe(true);
  await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeVisible();
});

test('normal-motion loader waits for the first finished veil frame', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/dither-veil.png', async route => { await gate; await route.continue(); });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.page-loader')).toBeVisible();
  await expect(page.locator('main')).toBeHidden();
  await expect(page.locator('.dither-veil[data-ready="true"]')).toHaveCount(0);
  release();
  await expect(page.locator('.dither-veil')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('html')).not.toHaveClass(/is-loading/);
  await expect(page.locator('main')).toBeVisible();
});

test('failed visual script releases the loader after its bounded timeout', async ({ page }) => {
  await page.route('**/dither-hero.js', route => route.abort());
  await page.goto('/');
  await expect(page.locator('html')).not.toHaveClass(/is-loading/, { timeout: 8000 });
  await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeVisible();
});
