import { test, expect } from '@playwright/test';

async function fillSignup(page) {
  await page.getByLabel('Your email address').fill('creator@example.com');
}

test('single-screen waitlist shows the email form immediately on desktop and mobile', async ({ page }) => {
  const errors = [];
  let breakpointFont;
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }, { width: 600, height: 800 }, { width: 601, height: 800 }, { width: 844, height: 390 }, { width: 667, height: 320 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 280, height: 653 }]) {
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
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), `Hero fits at ${viewport.width}×${viewport.height}`).toBeLessThanOrEqual(2);
    await expect(page.getByLabel('Your email address')).toBeInViewport();
    const header = await page.locator('.header').boundingBox();
    const heading = await page.locator('h1').boundingBox();
    expect(heading.y).toBeGreaterThanOrEqual(header.y + header.height);
    if (viewport.width === 600) breakpointFont = await page.locator('h1').evaluate(element => parseFloat(getComputedStyle(element).fontSize));
    if (viewport.width === 601) expect(Math.abs(await page.locator('h1').evaluate(element => parseFloat(getComputedStyle(element).fontSize)) - breakpointFont)).toBeLessThan(1);
    expect(await page.locator('#email').evaluate(input => {
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d');
      context.font = style.font;
      return context.measureText(input.placeholder).width <= input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    })).toBe(true);
    await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Join waitlist' })).toHaveCSS('border-radius', '9px');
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
    calls++; expect(route.request().postDataJSON()).toEqual({ email: 'creator@example.com', consent: true, consentVersion: 'demo-waitlist-submit-v4', website: '' });
    await gate; await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/'); await fillSignup(page); await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.getByRole('button', { name: 'Joining' })).toBeDisabled();
  await expect(page.getByText('You’re on the list.')).toBeHidden();
  await expect(page.locator('.signup-confirmation')).toBeHidden();
  release(); await expect(page.getByText('You’re on the list.')).toBeVisible(); expect(calls).toBe(1);
  await expect(page.locator('.signup-confirmation')).toHaveText('Your request was received successfully. We’ll email you when a demo is available.');
  await page.getByRole('button', { name: 'Use another email' }).click(); await expect(page.getByLabel('Your email address')).toBeFocused();
});

test('narrow and short screens keep controls inline through pending, error and success', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let attempts = 0;
  let pendingResponse;
  await page.route('**/api/waitlist', async route => {
    attempts++;
    if (attempts % 2 === 1) {
      await pendingResponse;
      await route.fulfill({ status: 503, json: { ok: false } });
    } else {
      await route.fulfill({ json: { ok: true } });
    }
  });
  for (const viewport of [{ width: 280, height: 653 }, { width: 320, height: 260 }]) {
    let release;
    pendingResponse = new Promise(resolve => { release = resolve; });
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.locator('html')).not.toHaveClass(/is-loading/);
    const header = await page.locator('.header').boundingBox();
    const heading = await page.locator('h1').boundingBox();
    expect(heading.y).toBeGreaterThanOrEqual(header.y + header.height);
    const email = page.getByLabel('Your email address');
    const submit = page.locator('#waitlist-form button[type="submit"]');
    await email.fill('a.long.email.address.for.a.small.screen@example.com');
    const emailBefore = await email.boundingBox();
    const submitBefore = await submit.boundingBox();
    expect(emailBefore.y).toBeGreaterThanOrEqual(submitBefore.y);
    expect(emailBefore.y).toBeLessThan(submitBefore.y + submitBefore.height);
    await submit.click();
    await expect(page.getByRole('button', { name: 'Joining' })).toBeDisabled();
    expect((await email.boundingBox()).width).toBe(emailBefore.width);
    expect((await submit.boundingBox()).width).toBe(submitBefore.width);
    release();
    await expect(page.locator('#form-status')).toHaveText('Please try again.');
    await expect(email).toHaveValue('a.long.email.address.for.a.small.screen@example.com');
    await submit.click();
    await expect(page.locator('#signup-success')).toBeVisible();
    await page.getByRole('button', { name: 'Use another email' }).click();
    await expect(email).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/responsive-${viewport.width}x${viewport.height}.png`, fullPage: true });
  }
});

test('success keeps the form size and headline position without focus rings or arrows', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/waitlist', route => route.fulfill({ json: { ok: true } }));
  const success = page.locator('#signup-success');
  const another = page.getByRole('button', { name: 'Use another email', exact: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 280, height: 653 }, { width: 844, height: 390 }, { width: 667, height: 320 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await fillSignup(page);
    const headline = page.getByRole('heading', { level: 1 });
    const panel = page.locator('.signup-panel');
    const initialHeading = await headline.boundingBox();
    const initialPanel = await panel.boundingBox();
    const noticeSize = await page.locator('.signup-notice').evaluate(element => getComputedStyle(element).fontSize);
    const policySize = await page.locator('#waitlist-form .policy-note').evaluate(element => getComputedStyle(element).fontSize);
    await page.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(success).toBeVisible();
    expect(await headline.boundingBox()).toEqual(initialHeading);
    expect(await panel.boundingBox()).toEqual(initialPanel);
    expect((await success.boundingBox()).width).toBe(initialPanel.width);
    await expect(page.locator('.signup-confirmation')).toHaveCSS('font-size', noticeSize);
    await expect(success.locator('.policy-note')).toHaveCSS('font-size', policySize);
    await another.focus();
    await expect(another).toHaveCSS('outline-style', 'none');
    await expect(page.locator('.join-icon')).toHaveCount(0);
    await expect(success).not.toContainText('↗');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: `test-results/success-${viewport.width === 1440 ? 'desktop' : 'mobile'}.png`, fullPage: true });
    }
    await another.click();
    await expect(page.getByLabel('Your email address')).toBeFocused();
    expect(await headline.boundingBox()).toEqual(initialHeading);
    expect(await panel.boundingBox()).toEqual(initialPanel);
  }
});

test('signup requests only a demo and links readable terms and privacy without a checkbox', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/waitlist', route => { calls++; return route.fulfill({ json: { ok: true } }); });
  await page.goto('/');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.locator('.signup-notice')).toContainText('you request a demo invitation by email');
  await expect(page.getByRole('link', { name: 'Terms of Use', exact: true })).toHaveAttribute('href', '/terms.html');
  await expect(page.getByRole('link', { name: 'Privacy Policy', exact: true })).toHaveAttribute('href', '/privacy.html');
  expect(calls).toBe(0);
  await fillSignup(page);
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.getByText('You’re on the list.')).toBeVisible();
  expect(calls).toBe(1);
  await expect(page.getByRole('link', { name: 'contact Justin Lam' })).toHaveAttribute('href', /mailto:justinlam747@gmail.com/);
  await page.getByRole('button', { name: 'Use another email' }).click();
  await expect(page.locator('.signup-notice')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, title] of [['/terms.html', 'Terms of Use'], ['/privacy.html', 'Privacy Policy']]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.locator('main')).toContainText('Justin Lam');
    await expect(page.locator('main a[href="mailto:justinlam747@gmail.com"]').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole('link', { name: 'Back to waitlist' })).toHaveAttribute('href', '/');
    await page.screenshot({ path: `test-results/${path.slice(1, -5)}-mobile.png` });
  }
});

test('failed storage keeps email and supports retry; success requires a positive API body', async ({ page }) => {
  let attempt = 0;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/waitlist', route => {
    attempt++;
    return route.fulfill(attempt === 1 ? { status: 503, json: { ok: false, error: { message: 'Private provider implementation detail' } } } : attempt === 2 ? { status: 200, body: 'not json' } : { json: { ok: true } });
  });
  await page.goto('/'); await fillSignup(page);
  const notice = await page.locator('.signup-notice').boundingBox();
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.locator('#form-status')).toHaveText('Please try again.'); await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await expect(page.getByLabel('Your email address')).toHaveAttribute('placeholder', 'Please try again.');
  await expect(page.getByText('Private provider implementation detail')).toHaveCount(0);
  expect((await page.locator('.signup-notice').boundingBox()).y).toBe(notice.y);
  await page.screenshot({ path: 'test-results/signup-error.png' });
  await page.getByLabel('Your email address').click();
  await expect(page.locator('#form-status')).toBeEmpty();
  await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await page.getByRole('button', { name: 'Join waitlist' }).click(); await expect(page.locator('#form-status')).toHaveText('Please try again.');
  await page.getByRole('button', { name: 'Join waitlist' }).click(); await expect(page.getByText('You’re on the list.')).toBeVisible();
});

test('autofilled email never paints through the error and remains available for retry', async ({ page }) => {
  let attempts = 0;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/waitlist', route => {
    attempts++;
    return route.fulfill(attempts === 1 ? { status: 503, json: { ok: false } } : { json: { ok: true } });
  });
  await page.goto('/');
  await fillSignup(page);
  const email = page.getByLabel('Your email address');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#email' });
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['autofill'] });
  expect(await email.evaluate(input => input.matches(':autofill'))).toBe(true);
  await expect(email).toHaveCSS('box-shadow', 'rgb(255, 255, 255) 0px 0px 0px 100px inset');
  await expect(email).toHaveCSS('-webkit-text-fill-color', 'rgb(32, 32, 32)');
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.locator('#form-status')).toHaveText('Please try again.');
  const paint = await email.evaluate(input => {
    const style = getComputedStyle(input);
    return { color: style.color, textFillColor: style.webkitTextFillColor, opacity: style.opacity };
  });
  expect(paint, JSON.stringify(paint)).toMatchObject({ opacity: '0' });
  await expect(page.locator('#form-status')).toHaveCSS('text-align', 'left');
  await expect(email).toHaveValue('creator@example.com');
  await page.screenshot({ path: 'test-results/autofill-error.png' });
  await email.click();
  await expect(page.locator('#form-status')).toBeEmpty();
  await expect(email).toHaveCSS('opacity', '1');
  await expect(email).toHaveCSS('box-shadow', 'rgb(255, 255, 255) 0px 0px 0px 100px inset');
  await expect(email).toHaveValue('creator@example.com');
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.getByText('You’re on the list.')).toBeVisible();
  await cdp.detach();
});

test('invalid email blocks signup and the page has no smooth scrolling', async ({ page }) => {
  let calls = 0; await page.route('**/api/waitlist', route => { calls++; return route.fulfill({ json: { ok: true } }); });
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
  await page.getByLabel('Your email address').fill('invalid-email'); await page.getByRole('button', { name: 'Join waitlist' }).click();
  expect(calls).toBe(0); await expect(page.getByText('You’re on the list.')).toBeHidden();
  await expect(page.locator('#waitlist-form')).toHaveAttribute('novalidate', '');
  await expect(page.locator('#email')).toHaveCSS('outline-style', 'none');
  await expect(page.locator('#email')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#form-status')).toHaveText('Check your email.');
  await expect(page.locator('#form-status')).toHaveCSS('position', 'absolute');
  await page.getByLabel('Your email address').fill('creator@example.com');
  await expect(page.locator('#form-status')).toBeEmpty();
  await expect(page.getByLabel('Your email address')).toHaveAttribute('placeholder', 'Enter your email');
});

test('policy links support keyboard navigation and work without the animation library', async ({ page }) => {
  await page.route('**/api/waitlist', route => route.fulfill({ json: { ok: true } }));
  await page.goto('/');
  const terms = page.getByRole('link', { name: 'Terms of Use', exact: true });
  await terms.focus();
  await expect(terms).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.signup-notice')).toHaveCSS('opacity', '1');
  await page.route('**/vendor/gsap.min.js', route => route.abort());
  await page.reload();
  await expect(terms).toBeVisible();
  await terms.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms of Use');
  await page.getByRole('link', { name: 'Back to waitlist' }).click();
  await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await fillSignup(page);
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.locator('#signup-success')).toBeVisible();
  await expect(page.locator('.signup-confirmation')).toHaveCSS('opacity', '1');
  await expect(page.locator('.hero-word').first()).toHaveCSS('transform', 'none');
});

test('text motion starts after loading and settles without moving the layout', async ({ page }) => {
  let release;
  const fontsReady = new Promise(resolve => { release = resolve; });
  await page.route('**/fonts/*.woff', async route => { await fontsReady; await route.continue(); });
  await page.route('**/api/waitlist', route => route.fulfill({ json: { ok: true } }));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.page-loader')).toBeVisible();
  await expect(page.locator('.hero-word').first()).toHaveCSS('opacity', '1');
  await page.evaluate(() => {
    window.textMotion = {};
    document.addEventListener('immersive:page-ready', () => {
      window.textMotion.introOpacity = getComputedStyle(document.querySelector('.hero-word')).opacity;
      window.textMotion.heading = document.querySelector('h1').getBoundingClientRect().toJSON();
    }, { once: true });
    const success = document.querySelector('#signup-success');
    new MutationObserver(() => {
      if (!success.hidden) window.textMotion.successOpacity = getComputedStyle(document.querySelector('.signup-confirmation')).opacity;
    }).observe(success, { attributes: true, attributeFilter: ['hidden'] });
  });
  release();
  await expect(page.locator('html')).not.toHaveClass(/is-loading/);
  expect(await page.evaluate(() => window.textMotion.introOpacity)).toBe('0');
  await expect.poll(() => page.locator('.hero-word').evaluateAll(words => words.every(word =>
    getComputedStyle(word).opacity === '1' && getComputedStyle(word).transform === 'none'
  ))).toBe(true);
  await fillSignup(page);
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.locator('#signup-success')).toBeVisible();
  expect(await page.evaluate(() => window.textMotion.successOpacity)).toBe('0');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.signup-confirmation')).toHaveCSS('opacity', '1');
  await expect(page.locator('.signup-confirmation')).toHaveCSS('transform', 'none');
  expect(await page.locator('h1').evaluate(heading => heading.getBoundingClientRect().toJSON())).toEqual(await page.evaluate(() => window.textMotion.heading));
  await page.getByRole('button', { name: 'Use another email' }).click();
  await expect(page.locator('.email-row')).toHaveCSS('opacity', '1');
  await expect(page.locator('.email-row')).toHaveCSS('transform', 'none');
});

test('DitherVeil mounts locally, responds to the pointer and unmounts for reduced motion', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const veil = page.locator('.dither-veil');
  await expect(veil).toHaveAttribute('data-ready', 'true');
  await expect(veil.locator('canvas')).toBeVisible();
  await expect.poll(() => veil.locator('canvas').evaluate(canvas => canvas.width > 1 && canvas.height > 1)).toBe(true);
  // Let the component's 1100ms intro finish before comparing pointer output.
  await page.waitForTimeout(1200);
  const before = await veil.screenshot();
  await page.mouse.move(80, 200);
  await page.mouse.click(100, 220);
  await expect.poll(async () => (await veil.screenshot()).equals(before)).toBe(false);
  await page.screenshot({ path: 'test-results/dither-hero-desktop.png', fullPage: true });
  await fillSignup(page);
  await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('#dither-hero canvas')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator('.dither-veil')).toHaveAttribute('data-ready', 'true');
  expect(errors).toEqual([]);
});

test('waitlist remains usable when WebGL is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl' ? null : getContext.call(this, type, ...args);
    };
  });
  await page.goto('/');
  await expect(page.locator('#dither-hero canvas')).toHaveCount(0);
  await fillSignup(page);
  await expect(page.getByLabel('Your email address')).toHaveValue('creator@example.com');
  await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeEnabled();
});
