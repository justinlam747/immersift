import { test, expect } from '@playwright/test';

async function fillSignup(page) {
  await page.getByLabel('Your email address').fill('creator@example.com');
  await page.getByRole('checkbox').check();
}
test('desktop and mobile assets, navigation, privacy and layout', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 }); await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.locator('.scene-image').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    expect(await page.evaluate(() => document.fonts.load('600 20px Manrope').then(fonts => fonts.length))).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('link', { name: 'Join the demo waitlist' }).click();
    await expect(page.getByLabel('Your email address')).toBeInViewport();
    await page.getByRole('link', { name: 'how we use your email' }).click();
    await expect(page.locator('#privacy')).toHaveAttribute('open', '');
  }
  expect(errors).toEqual([]);
  await page.screenshot({ path: 'test-results/landing-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.goto('/');
  await page.screenshot({ path: 'test-results/landing-desktop.png', fullPage: true });
});
test('signup awaits persistence, sends consent and disables duplicate submissions', async ({ page }) => {
  let release; const gate = new Promise(resolve => { release = resolve; }); let calls = 0;
  await page.route('**/api/waitlist', async route => {
    calls++; expect(route.request().postDataJSON()).toEqual({ email: 'creator@example.com', consent: true, website: '' });
    await gate; await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/'); await fillSignup(page); await page.getByRole('button', { name: 'Save my spot' }).click();
  await expect(page.getByRole('button', { name: 'Saving your spot' })).toBeDisabled();
  await expect(page.getByText('You’re on the list.')).toBeHidden();
  release(); await expect(page.getByText('You’re on the list.')).toBeVisible(); expect(calls).toBe(1);
  await page.getByRole('button', { name: 'Use another email' }).click(); await expect(page.getByLabel('Your email address')).toBeFocused();
});
test('failed storage keeps email and supports retry; success requires a positive API body', async ({ page }) => {
  let attempt = 0;
  await page.route('**/api/waitlist', route => {
    attempt++;
    return route.fulfill(attempt === 1 ? { status: 503, json: { ok: false, error: { message: 'Please try again in a moment.' } } } : attempt === 2 ? { status: 200, body: 'not json' } : { json: { ok: true } });
  });
  await page.goto('/'); await fillSignup(page); await page.getByRole('button', { name: 'Save my spot' }).click();
  await expect(page.getByRole('status')).toContainText('Please try again'); await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await page.getByRole('button', { name: 'Save my spot' }).click(); await expect(page.getByRole('status')).toContainText('couldn’t save');
  await page.getByRole('button', { name: 'Save my spot' }).click(); await expect(page.getByText('You’re on the list.')).toBeVisible();
});
test('missing consent blocks signup; reduced motion disables smooth scrolling', async ({ page }) => {
  let calls = 0; await page.route('**/api/waitlist', route => { calls++; return route.fulfill({ json: { ok: true } }); });
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
  await page.getByLabel('Your email address').fill('creator@example.com'); await page.getByRole('button', { name: 'Save my spot' }).click();
  expect(calls).toBe(0); await expect(page.getByText('You’re on the list.')).toBeHidden();
});
