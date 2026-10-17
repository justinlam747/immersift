import { expect, test } from '@playwright/test';

test('selected subscriptions isolate clock updates and handle changing inline selectors', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const result = await page.evaluate(async () => {
    const path = '/tests/browser/helpers/store-render-harness.tsx';
    const { createStoreRenderHarness } = await import(path);
    const harness = createStoreRenderHarness();
    try {
      const initial = { ...harness.renders };
      for (let frame = 1; frame <= 120; frame++) harness.patch({ time: frame / 240 });
      const afterTicks = { ...harness.renders };
      const time = document.querySelector('[data-testid="selected-time"]')?.textContent;
      harness.selectField('channel');
      const selector = document.querySelector('[data-testid="dynamic-selector"]')?.textContent;
      harness.patch({ playing: true });
      const afterPlay = { ...harness.renders };
      harness.patch({ playing: false, time: 0 });
      return { initial, afterTicks, afterPlay, time, selector };
    } finally { harness.dispose(); }
  });
  expect(result.afterTicks.panel).toBe(result.initial.panel);
  expect(result.afterTicks.dynamic).toBe(result.initial.dynamic);
  expect(result.afterTicks.clock).toBe(result.initial.clock + 120);
  expect(result.time).toBe('0.5');
  expect(result.selector).toBe('position');
  expect(result.afterPlay.panel).toBe(result.initial.panel + 1);
});
