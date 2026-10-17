import { test, expect } from '@playwright/test';

for (const reducedMotion of ['reduce', 'no-preference']) {
  test(`feature rail follows scrolling and links (${reducedMotion})`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    await page.getByRole('link', { name: 'Explore features' }).click();
    await expect(page).toHaveURL(/features\.html/);
    const rail = page.getByRole('navigation', { name: 'Features' });
    await expect(rail.getByRole('link')).toHaveCount(5);
    await expect(rail).not.toContainText(/\d/);
    await expect(rail.getByRole('link', { name: 'Compose', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect.poll(() => page.evaluate(() => Boolean(window.gsap && window.ScrollTrigger))).toBe(true);
    await rail.getByRole('link', { name: 'Animate', exact: true }).click();
    await expect(page.locator('#animate')).toBeInViewport();
    await expect(rail.getByRole('link', { name: 'Animate', exact: true })).toHaveAttribute('aria-current', 'location');
    await page.locator('#refine').scrollIntoViewIfNeeded();
    await expect(rail.getByRole('link', { name: 'Refine', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(rail).toBeInViewport();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/features.html');
    await rail.getByRole('link', { name: 'Create', exact: true }).click();
    await expect(page.locator('#create')).toBeInViewport();
    await expect(rail.getByRole('link', { name: 'Create', exact: true })).toHaveAttribute('aria-current', 'location');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const img of await page.locator('.feature img').all()) {
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
    }
    expect(errors).toEqual([]);
    await page.goto('/features.html');
    await page.screenshot({ path: `test-results/features-${reducedMotion}.png`, fullPage: true });
  });
}
