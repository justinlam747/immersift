import { expect, test } from '@playwright/test';
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
});

test('desktop previews authored clips, tunes speed selection and leaves scene data unchanged', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await expect.poll(() => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return !!(await import(path)).phoneCamera.get().pairing; })).toBe(true);
  const original = await page.evaluate(async () => { const path = '/src/core/store.ts'; return JSON.stringify((await import(path)).studio.get().project); });
  await page.getByText('Test on desktop', { exact: true }).click();
  await page.getByRole('button', { name: 'Start walking test', exact: true }).click();
  await expect(page.getByText(/Playing walk ·/)).toBeVisible();
  const phase = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.locomotionStatus()?.phase; });
  const initialPhase = await phase();
  await expect.poll(phase).not.toBe(initialPhase);
  const setRange = async (label: string, value: number) => page.getByRole('slider', { name: label, exact: true }).evaluate((input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, String(value)); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await setRange('Test speed', 2.5); await expect(page.getByText(/Playing jog ·/)).toBeVisible();
  await setRange('Test speed', 4.5); await expect(page.getByText(/Playing run ·/)).toBeVisible();
  await setRange('Test speed', 0); await expect(page.getByText(/Playing idle ·/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Test animation', exact: true }).selectOption('walk');
  await expect(page.getByText(/Playing walk ·/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Test direction', exact: true }).selectOption('-1');
  await page.getByText('Animation speed ranges', { exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Jog starts', exact: true }).fill('1.4');
  await setRange('walk playback', 1.5); await setRange('Step length', .65);
  await page.getByRole('combobox', { name: 'Test animation', exact: true }).selectOption('auto');
  await setRange('Test speed', 1.6); await expect(page.getByText(/Playing jog ·/)).toBeVisible();
  await setRange('Movement speed', 3); await expect(page.getByText(/Playing run ·/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('desktop-walking.png') });
  await page.getByRole('button', { name: 'Stop walking test', exact: true }).click();
  await expect(page.getByText(/Playing run ·/)).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toBeEnabled();
  const after = await page.evaluate(async () => { const path = '/src/core/store.ts'; return JSON.stringify((await import(path)).studio.get().project); });
  expect(after).toBe(original);
});
