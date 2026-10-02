import { expect, test } from '@playwright/test';

test('Director shows elapsed planning time and clears progress after a response', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => {
    await gate;
    await route.fulfill({ json: { message: 'Ready for another request.' } });
  });
  await page.clock.install();
  await page.goto('/#editor');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Make a scene');
  await page.getByRole('button', { name: 'Send to director' }).click();
  const progress = page.getByRole('region', { name: 'Director progress' });
  await expect(progress).toContainText('Planning your scene');
  await page.clock.fastForward(1000);
  await expect(progress.locator('time')).toHaveText('1s elapsed');
  await page.clock.fastForward(21000);
  await expect(progress).toContainText('taking longer than usual');
  release();
  await expect(progress).toHaveCount(0);
  await expect(page.getByRole('log')).toContainText('Ready for another request.');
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
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  const progress = page.getByRole('region', { name: 'Director progress' });
  await expect(progress).toContainText('Generating the object image');
  await expect(progress).toContainText('Action 1 of');
  execution!.preparation = { actionIndex: 0, stage: 'object-mesh' };
  await expect(progress).toContainText('Building the 3D object');
  fail = true;
  await expect(progress).toContainText('Waiting for a status update');
  await expect(progress.locator('.lucide-loader-circle')).toHaveCount(0);
  await page.getByRole('button', { name: 'Dismiss director error' }).click();
  await expect(progress).toContainText('Waiting for a status update');
  fail = false;
  execution!.preparation = { actionIndex: 0, stage: 'rig' };
  await progress.getByRole('button', { name: 'Check progress again' }).click();
  await expect(progress).toContainText('Rigging the character');
  execution!.status = 'cancelled';
  await expect(progress).toHaveCount(0);
});
