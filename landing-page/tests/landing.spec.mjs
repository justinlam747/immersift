import { test, expect } from '@playwright/test';

async function fillSignup(page) {
  await page.getByLabel('Your email address').fill('creator@example.com');
}

test('hamburger morphs into navigation and supports keyboard and outside dismissal', async ({ page }) => {
  for (const reducedMotion of ['reduce', 'no-preference']) {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    const toggle = page.getByRole('button', { name: 'Open menu' });
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await toggle.click();
    await expect(page.getByRole('button', { name: 'Close menu' })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await page.getByRole('link', { name: 'Join waitlist' }).click();
    await expect(page.getByLabel('Your email address')).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await page.getByRole('heading', { level: 1 }).click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation')).toBeInViewport();
  await expect(page.locator('.pill-menu')).toHaveCSS('height', '184px');
  await expect(page.getByRole('navigation')).toHaveCSS('opacity', '1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/menu-mobile.png' });
});

test('single-screen waitlist shows the email form immediately on desktop and mobile', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 844, height: 390 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bringing control to AI Video');
    await expect(page.locator('main.hero')).toHaveCount(1);
    await expect(page.locator('#tour, #explore, .workflow, .scene-image')).toHaveCount(0);
    const logo = page.getByRole('link', { name: 'Immersive home' });
    await expect(logo).toContainText('Immersive');
    await expect.poll(() => logo.locator('img').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily)).toMatch(/^Caros/);
    expect(await page.evaluate(() => document.fonts.check('500 20px Caros'))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), `Single screen at ${viewport.width}×${viewport.height}`).toBeLessThanOrEqual(2);
    await expect(page.getByLabel('Your email address')).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Join waitlist' })).toHaveCSS('background-color', 'rgb(32, 32, 32)');
    await expect(page.getByLabel('Your email address')).toHaveCSS('font-size', '16px');
    await expect(page.locator('.header-note, .eyebrow, .hero-description, .consent, .signup-note, .footer')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.screenshot({ path: 'test-results/landing-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const sources = await page.locator('img[src]').evaluateAll(elements => [...new Set(elements.map(el => el.getAttribute('src')))]);
  for (const source of sources) {
    const response = await page.request.get(source);
    expect(response.ok(), `${source} loads`).toBe(true);
    expect(response.headers()['content-type'], `${source} is an image`).toMatch(/^image\//);
    expect((await response.body()).length, `${source} is nonempty`).toBeGreaterThan(0);
  }
  await page.screenshot({ path: 'test-results/landing-desktop.png', fullPage: true });
  await page.locator('.hero').screenshot({ path: 'test-results/landing-hero.png' });
});

test('signup awaits persistence, sends consent and disables duplicate submissions', async ({ page }) => {
  let release; const gate = new Promise(resolve => { release = resolve; }); let calls = 0;
  await page.route('**/api/waitlist', async route => {
    calls++; expect(route.request().postDataJSON()).toEqual({ email: 'creator@example.com', consent: true, website: '' });
    await gate; await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/'); await fillSignup(page); await page.getByRole('button', { name: 'Join waitlist' }).click();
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
  await page.goto('/'); await fillSignup(page); await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.locator('#form-status')).toContainText('Please try again'); await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await page.getByRole('button', { name: 'Join waitlist' }).click(); await expect(page.locator('#form-status')).toContainText('couldn’t save');
  await page.getByRole('button', { name: 'Join waitlist' }).click(); await expect(page.getByText('You’re on the list.')).toBeVisible();
});

test('invalid email blocks signup and the page has no smooth scrolling', async ({ page }) => {
  let calls = 0; await page.route('**/api/waitlist', route => { calls++; return route.fulfill({ json: { ok: true } }); });
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
  await page.getByLabel('Your email address').fill('invalid-email'); await page.getByRole('button', { name: 'Join waitlist' }).click();
  expect(calls).toBe(0); await expect(page.getByText('You’re on the list.')).toBeHidden();
});
