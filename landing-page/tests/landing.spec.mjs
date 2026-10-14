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
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  await expect(page.locator('#rig-camera')).toBeVisible();
  await page.screenshot({ path: 'test-results/landing-desktop.png', fullPage: true });
  await page.locator('.hero').screenshot({ path: 'test-results/landing-hero.png' });
  await page.locator('.iso-plate').screenshot({ path: 'test-results/rig-closeup.png', scale: 'css' });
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
  await expect(page.locator('#form-status')).toContainText('Please try again'); await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await page.getByRole('button', { name: 'Save my spot' }).click(); await expect(page.locator('#form-status')).toContainText('couldn’t save');
  await page.getByRole('button', { name: 'Save my spot' }).click(); await expect(page.getByText('You’re on the list.')).toBeVisible();
});
test('missing consent blocks signup; reduced motion disables smooth scrolling', async ({ page }) => {
  let calls = 0; await page.route('**/api/waitlist', route => { calls++; return route.fulfill({ json: { ok: true } }); });
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
  await page.getByLabel('Your email address').fill('creator@example.com'); await page.getByRole('button', { name: 'Save my spot' }).click();
  expect(calls).toBe(0); await expect(page.getByText('You’re on the list.')).toBeHidden();
});

test('camera slider changes the geometry and readout together with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  const slider = page.getByRole('slider', { name: 'Camera position' });
  await slider.focus(); await slider.press('End');
  await expect(slider).toHaveValue('100');
  await expect(page.locator('#rig-time')).toHaveText('05.00 / 05.00 s');
  await expect(slider).toHaveAttribute('aria-valuetext', /3.0 meters/);
  const end = await page.locator('#rig-camera').getAttribute('transform');
  await slider.press('Home');
  await expect(page.locator('#rig-time')).toHaveText('00.00 / 05.00 s');
  expect(await page.locator('#rig-camera').getAttribute('transform')).not.toBe(end);
  await page.getByRole('button', { name: 'Play camera move' }).click();
  await expect(page.locator('#rig-stage')).toHaveAttribute('data-state', 'still');
  await expect(page.locator('#rig-time')).toHaveText('05.00 / 05.00 s');
});

test('camera playback pauses and stops advancing offscreen', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Play camera move' }).click();
  await expect(page.locator('#rig-stage')).toHaveAttribute('data-state', 'playing');
  await expect.poll(() => page.locator('#rig-position').inputValue()).not.toBe('35');
  await page.locator('#waitlist').scrollIntoViewIfNeeded();
  await expect(page.locator('#rig-stage')).toHaveAttribute('data-state', 'still');
  const offscreen = await page.locator('#rig-stage').getAttribute('data-position');
  await page.waitForTimeout(300);
  await expect(page.locator('#rig-stage')).toHaveAttribute('data-position', offscreen);
  await page.locator('#rig-stage').scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Pause camera move' }).click();
  await expect(page.getByRole('button', { name: 'Play camera move' })).toHaveAttribute('aria-pressed', 'false');
});

test('normal-motion keyboard selections retain increments while the camera eases', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const slider = page.getByRole('slider', { name: 'Camera position' });
  await slider.focus(); await slider.press('Home');
  for (let i = 0; i < 8; i++) await slider.press('ArrowRight');
  await expect(slider).toHaveValue('8');
  await expect(slider).toHaveAttribute('aria-valuetext', /0.40 seconds/);
  await expect(page.locator('#rig-time')).toHaveText('00.40 / 05.00 s');
  // Keyboard focus can scroll the controls above the figure. Playback requires
  // the illustrated mechanism to be visible, as verified separately offscreen.
  await page.locator('#rig-stage').scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Play camera move' }).click();
  await expect(page.locator('#rig-stage')).toHaveAttribute('data-state', 'playing');
  await expect.poll(() => slider.getAttribute('aria-valuetext')).not.toContain('0.40 seconds');
});

test('workflow controls explain composition, motion, and direction', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  await page.getByRole('button', { name: '02 Motion' }).click();
  await expect(page.locator('#workflow-heading')).toHaveText('Every move, on your terms.');
  await page.getByRole('button', { name: '03 Direction' }).click();
  await expect(page.locator('#direction-preview')).toBeVisible();
  await expect(page.locator('#workflow-description')).toContainText('motion guide');
  await page.getByRole('button', { name: '01 Composition' }).click();
  await expect(page.locator('#direction-preview')).toBeHidden();
});
