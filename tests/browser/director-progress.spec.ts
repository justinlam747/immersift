import { expect, test } from '@playwright/test';

test('Stop ends thinking and allows the next Director query', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  await page.route('**/api/director/turns', async route => {
    if (first) { first = false; await gate; }
    await route.fulfill({ json: { message: 'Ready for another request.' } }).catch(() => {});
  });
  await page.goto('/#editor'); await page.getByRole('button', { name: 'Director', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Message director' });
  await input.fill('Make a scene'); await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.getByRole('log')).toContainText('Planning your scene');
  await page.getByRole('button', { name: 'Stop director', exact: true }).click();
  await expect(page.getByRole('log')).toContainText('Request stopped.');
  await expect(page.locator('.director-shine')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop director', exact: true })).toHaveCount(0);
  await expect(input).toBeEnabled(); release();
  await input.fill('Try another scene'); await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.getByRole('log')).toContainText('Ready for another request.');
});

test('Director reports planning and the response inside chat', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => { await gate; await route.fulfill({ json: { message: 'Ready for another request.' } }); });
  await page.goto('/#editor'); await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Make a scene');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.getByRole('log')).toContainText('Planning your scene');
  const thinking = page.locator('.director-message.is-working');
  await expect(thinking).toContainText('Thinking');
  await expect(thinking.locator('.director-shine')).toHaveCSS('animation-name', 'director-shine');
  const clock = thinking.getByLabel('Response elapsed time');
  await expect.poll(async () => Number((await clock.textContent())?.replace('s', ''))).toBeGreaterThan(0);
  await expect(page.getByRole('region', { name: 'Director progress' })).toHaveCount(0);
  release(); await expect(page.getByRole('log')).toContainText('Ready for another request.');
  await expect(page.getByRole('log')).not.toContainText('Planning your scene');
  const reply = page.locator('.director-message.assistant').filter({ hasText: 'Ready for another request.' });
  await expect(reply).toContainText('Responded');
  const elapsed = await reply.getByLabel('Response elapsed time').textContent();
  await page.waitForTimeout(250);
  await expect(reply.getByLabel('Response elapsed time')).toHaveText(elapsed!);
  await expect(page.locator('.director-shine')).toHaveCount(0);
  await expect(page.getByRole('log')).toHaveCSS('scrollbar-width', 'none');
});

test('Stop shows cancellation while a delayed approval is in flight', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch();
    if (route.request().postDataJSON().decision === 'approve') await gate;
    await route.fulfill({ response });
  });
  await page.goto('/#editor'); await page.getByRole('button', { name: 'Director', exact: true }).click();
  const scene = () => page.evaluate(async () => { const path = '/src/core/store.ts'; return JSON.stringify((await import(path)).studio.get().project); });
  const original = await scene();
  const input = page.getByRole('textbox', { name: 'Message director' });
  await input.fill('Frame the character with the camera'); await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.getByRole('log')).toContainText('Starting your changes');
  const stop = page.getByRole('button', { name: 'Stop director', exact: true });
  await stop.click(); await expect(stop).toBeDisabled(); await expect(stop).toHaveText('Stopping…');
  release(); await expect(input).toBeEnabled(); await expect(stop).toHaveCount(0);
  await expect(page.getByRole('log')).toContainText('Request stopped.');
  expect(await scene()).toBe(original);
});

test('Director keeps progress readable when motion is reduced', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => { await gate; await route.fulfill({ json: { message: 'Ready.' } }); });
  await page.goto('/#editor'); await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Make a scene');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.locator('.director-shine')).toContainText('Planning');
  await expect(page.locator('.director-shine')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.director-shine')).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  release(); await expect(page.getByRole('log')).toContainText('Ready.');
});

test('Director follows real preparation stages and reports lost progress updates', async ({ page }) => {
  let execution: Record<string, unknown>;
  let fail = false;
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch();
    execution = { ...await response.json(), status: 'running', preparation: { actionIndex: 0, stage: 'object-concept' } };
    await route.fulfill({ json: execution });
  });
  await page.route('**/api/director/executions/*', async route => {
    if (fail) await route.fulfill({ status: 503, json: { error: 'Status unavailable' } });
    else await route.fulfill({ json: execution });
  });
  await page.goto('/#editor');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Frame the character with the camera');
  await page.getByRole('button', { name: 'Send to director' }).click();
  const progress = page.getByRole('log');
  await expect(progress).toContainText('Generating the object image');
  execution!.preparation = { actionIndex: 0, stage: 'object-mesh' };
  await expect(progress).toContainText('Building the 3D object');
  fail = true;
  await expect(progress).toContainText('Request failed (503)');
  fail = false;
  execution!.preparation = { actionIndex: 0, stage: 'optimize' };
  await expect(progress).toContainText('Optimizing the character mesh');
  execution!.preparation = { actionIndex: 0, stage: 'rig' };
  await expect(progress).toContainText('Rigging the character');
  execution!.status = 'cancelled';
  await expect(page.getByRole('region', { name: 'Director proposal' })).toHaveCount(0);
});
