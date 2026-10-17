import { test, expect } from '@playwright/test';

for (const reducedMotion of ['reduce', 'no-preference']) {
  test(`Immersive scroll collage reveals a usable invitation (${reducedMotion})`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    const showcase = page.getByRole('region', { name: 'Explore Immersive' });
    await expect(showcase.locator('.showcase-card')).toHaveCount(5);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const link = showcase.getByRole('link', { name: 'Join waitlist' });
    await expect(link).toBeInViewport();
    await expect.poll(() => showcase.locator('.showcase-end').evaluate(el => el.inert)).toBe(false);
    await page.screenshot({ path: `test-results/scroll-end-${reducedMotion}.png` });
    await link.click();
    await expect(page.getByLabel('Your email address')).toBeFocused();
    await expect(page.getByLabel('Your email address')).toBeInViewport();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(link).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}
