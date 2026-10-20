import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('tab title is brand only and email domains support keyboard selection', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/waitlist', route => { requests++; return route.fulfill({ json: { ok: true } }); });
  await page.goto('/');
  await expect(page).toHaveTitle('Immersive');
  const email = page.getByRole('combobox', { name: 'Your email address' });
  const suggestions = page.getByRole('listbox', { name: 'Email domain suggestions' });
  await email.fill('creator');
  await expect(suggestions).toBeHidden();
  await email.fill('creator@');
  await expect(suggestions.getByRole('option', { name: 'creator@gmail.com', exact: true })).toBeVisible();
  await email.fill('creator@gm');
  await expect(suggestions.getByRole('option')).toHaveCount(1);
  await email.press('ArrowDown');
  await expect(email).toHaveAttribute('aria-activedescendant', 'email-domain-0');
  await email.press('Enter');
  await expect(email).toHaveValue('creator@gmail.com');
  await expect(suggestions).toBeHidden();
  expect(requests).toBe(0);
  await email.press('Enter');
  await expect(page.getByText('You’re on the list.')).toBeVisible();
  expect(requests).toBe(1);
});

test('custom .ca completion works by pointer and unlisted domains can submit', async ({ page }) => {
  let submitted;
  await page.route('**/api/waitlist', route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const email = page.getByLabel('Your email address');
  await email.fill('creator@studio.c');
  const choice = page.getByRole('option', { name: 'creator@studio.ca', exact: true });
  await expect(choice).toBeInViewport();
  await page.screenshot({ path: 'test-results/email-completions-mobile.png' });
  await choice.click();
  await expect(email).toHaveValue('creator@studio.ca');
  await expect(email).toBeFocused();
  await email.fill(' Creator+demo@mycompany.design ');
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.getByText('You’re on the list.')).toBeVisible();
  expect(submitted.email).toBe('creator+demo@mycompany.design');
});

test('Escape and Tab dismiss suggestions without changing an unselected address', async ({ page }) => {
  await page.goto('/');
  const email = page.getByLabel('Your email address');
  await email.fill('creator@out');
  await email.press('Escape');
  await expect(email).toHaveAttribute('aria-expanded', 'false');
  await expect(email).toHaveValue('creator@out');
  await email.press('ArrowUp');
  await expect(page.getByRole('option', { selected: true })).toHaveText('creator@outlook.com');
  await email.press('Tab');
  await expect(email).toHaveValue('creator@outlook.com');
  await expect(page.getByRole('button', { name: 'Join waitlist' })).toBeFocused();
  await email.fill('creator@out');
  await email.press('Tab');
  await expect(email).toHaveValue('creator@out');
  await expect(email).toHaveAttribute('aria-expanded', 'false');
});

test('malformed emails fail before any request', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/waitlist', route => { requests++; return route.fulfill({ json: { ok: true } }); });
  await page.goto('/');
  const email = page.getByLabel('Your email address');
  for (const value of ['creator@domain', 'creator..name@gmail.com', 'creator@example.123', 'creator@@gmail.com']) {
    await email.fill(value);
    await page.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#form-status')).toHaveText('Check your email.');
  }
  expect(requests).toBe(0);
});

test('suggestions fit narrow and landscape screens', async ({ page }) => {
  for (const viewport of [{ width: 280, height: 653 }, { width: 667, height: 320 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await page.getByLabel('Your email address').fill('creator@');
    const box = await page.getByRole('listbox').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
});

test.describe('touch domain selection', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('tap fills the email without submitting', async ({ page }) => {
    let requests = 0;
    await page.route('**/api/waitlist', route => { requests++; return route.fulfill({ json: { ok: true } }); });
    await page.goto('/');
    const email = page.getByLabel('Your email address');
    await email.fill('creator@gm');
    await page.getByRole('option', { name: 'creator@gmail.com', exact: true }).tap();
    await expect(email).toHaveValue('creator@gmail.com');
    await expect(email).toBeFocused();
    await expect(page.getByRole('listbox')).toBeHidden();
    expect(requests).toBe(0);
  });
});
