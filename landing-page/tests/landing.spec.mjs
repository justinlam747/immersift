import { test, expect } from '@playwright/test';

async function fillSignup(page) {
  await page.getByLabel('Your email address').fill('creator@example.com');
  await page.getByRole('checkbox').check();
}

async function jumpTo(page, top) {
  await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), top);
}

test('desktop and mobile load real scene assets with an Apple system font and no overflow', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const hero = page.locator('.hero img').first();
    await expect(hero).toHaveAttribute('src', /showcase\/hero-composition\.png/);
    await expect.poll(() => hero.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    expect(await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily)).toMatch(/-apple-system|BlinkMacSystemFont|SF Pro/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('.hero a[href="#waitlist"]').click();
    await expect(page.getByLabel('Your email address'), `Join CTA reaches signup at ${width}px`).toBeInViewport();
    await page.getByRole('link', { name: 'how we use your email' }).click();
    await expect(page.locator('#privacy')).toHaveAttribute('open', '');
  }
  expect(errors).toEqual([]);
  await page.screenshot({ path: 'test-results/landing-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const images = await page.locator('img[src]').evaluateAll(elements => [...new Set(elements.map(el => el.getAttribute('src')))]);
  for (const source of images) {
    const response = await page.request.get(source);
    expect(response.ok(), `${source} loads`).toBe(true);
    expect(response.headers()['content-type'], `${source} is an image`).toMatch(/^image\//);
    expect((await response.body()).length, `${source} is nonempty`).toBeGreaterThan(0);
  }
  await page.screenshot({ path: 'test-results/landing-desktop.png', fullPage: true });
  await page.locator('.hero').screenshot({ path: 'test-results/landing-hero.png' });
});

test('menu works by keyboard and project cards explain the real workflow', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const menu = page.locator('#menu-toggle');
  await menu.focus();
  await menu.press('Enter');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#site-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeFocused();

  const titles = new Set();
  for (const project of ['compose', 'performance', 'camera']) {
    const card = page.locator(`.project-card[data-project="${project}"]`);
    await card.click();
    await expect(page.locator('#project-dialog')).toBeVisible();
    titles.add(await page.locator('#project-title').innerText());
    await expect(page.locator('#project-description')).not.toHaveText('');
    const image = page.locator('#project-image');
    await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(image).toHaveAttribute('src', /showcase\//);
    await page.keyboard.press('Escape');
    await expect(page.locator('#project-dialog')).toBeHidden();
    await expect(card).toBeFocused();
  }
  expect(titles.size).toBe(3);
  await page.locator('.project-card').first().click();
  await page.locator('#close-project').click();
  await expect(page.locator('#project-dialog')).toBeHidden();
});

test('feature carousel arrows reveal more features and can move back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const track = page.locator('#feature-track');
  await page.locator('#feature-next').click();
  await expect.poll(() => track.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await page.locator('#feature-prev').click();
  await expect.poll(() => track.evaluate(el => el.scrollLeft)).toBe(0);
  await expect(track).toContainText('Experimental');
  await expect(page.locator('#roadmap')).toContainText('In development');
  await expect(page.locator('#roadmap')).toContainText('Experimental');
});

test('scroll tour pins its image, advances through scenes, reverses and releases at the end', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const tour = page.locator('#tour');
  const shell = page.locator('.tour-shell');
  const origin = await tour.evaluate(el => el.getBoundingClientRect().top + scrollY);
  await jumpTo(page, origin + 20);
  await expect(tour).toHaveAttribute('data-step', '0');
  const firstImage = await page.locator('#tour-image').getAttribute('src');
  const pinnedTop = await shell.evaluate(el => el.getBoundingClientRect().top);
  await jumpTo(page, origin + 1000);
  await expect.poll(() => tour.getAttribute('data-step')).not.toBe('0');
  expect(Math.abs(await shell.evaluate(el => el.getBoundingClientRect().top) - pinnedTop)).toBeLessThan(4);
  expect(await page.locator('#tour-image').getAttribute('src')).not.toBe(firstImage);
  await expect(page.locator('#tour-image')).toHaveCSS('opacity', '1');
  await shell.screenshot({ path: 'test-results/landing-tour-pinned.png' });
  await jumpTo(page, origin + 20);
  await expect(tour).toHaveAttribute('data-step', '0');
  await expect(page.locator('#tour-image')).toHaveAttribute('src', firstImage);
  await jumpTo(page, origin + 4500);
  await expect(tour).toHaveAttribute('data-step', '4');
  await expect(page.locator('#tour-end')).toBeInViewport();
  expect(await shell.evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(pinnedTop - 100);
});

test('tour controls expose every step without pinned motion when reduced motion is requested', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const tour = page.locator('#tour');
  await expect(tour).toHaveAttribute('data-step', '0');
  const titles = new Set([await page.locator('#tour-title').innerText()]);
  for (let step = 1; step <= 4; step++) {
    await page.locator('#tour-next').click();
    await expect(tour).toHaveAttribute('data-step', String(step));
    titles.add(await page.locator('#tour-title').innerText());
  }
  expect(titles.size).toBe(5);
  await expect(page.locator('#tour-next')).toBeDisabled();
  await page.locator('#tour-prev').click();
  await expect(tour).toHaveAttribute('data-step', '3');
  expect(await page.locator('.tour-shell').evaluate(el => getComputedStyle(el).position)).not.toBe('fixed');
  await expect(page.locator('#tour-count')).toContainText('4');
});

test('short landscape viewports keep tour controls reachable and release pins after resize', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const tour = page.locator('#tour');
  await expect(tour).not.toHaveClass(/is-pinned/);
  await page.locator('#tour-next').click();
  await expect(tour).toHaveAttribute('data-step', '1');
  await expect(page.locator('#tour-next')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.setViewportSize({ width: 844, height: 600 });
  await expect(tour).toHaveClass(/is-pinned/);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(tour).not.toHaveClass(/is-pinned/);
  await expect(tour.locator('.pin-spacer')).toHaveCount(0);
  const current = Number(await tour.getAttribute('data-step'));
  const direction = current === 4 ? -1 : 1;
  const control = page.locator(direction === 1 ? '#tour-next' : '#tour-prev');
  await control.click();
  await expect(tour).toHaveAttribute('data-step', String(current + direction));
  await expect(control).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('#tour-image')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: 'test-results/landing-tour-landscape.png' });
});

test('the real composition reference video loads and plays', async ({ page }) => {
  await page.goto('/');
  const video = page.locator('.spotlight video');
  const source = await video.locator('source').getAttribute('src');
  const response = await page.request.get(source);
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toMatch(/^video\/mp4/);
  await video.evaluate(element => { element.preload = 'metadata'; element.load(); });
  await expect.poll(() => video.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(1);
  const metadata = await video.evaluate(element => ({ duration: element.duration, width: element.videoWidth, height: element.videoHeight }));
  expect(metadata.duration).toBeGreaterThan(3.8);
  expect(metadata.duration).toBeLessThan(4.2);
  expect(metadata.width).toBeGreaterThan(0);
  expect(metadata.height).toBeGreaterThan(0);
  await video.evaluate(element => { element.muted = true; return element.play(); });
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(.1);
  await video.evaluate(element => element.pause());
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
