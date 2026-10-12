import { expect, test } from '@playwright/test';

test('Director reports planning and the response inside chat', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => { await gate; await route.fulfill({ json: { message: 'Ready for another request.' } }); });
  await page.goto('/#editor'); await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Make a scene');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect(page.getByRole('log')).toContainText('Planning your scene');
  await expect(page.getByRole('region', { name: 'Director progress' })).toHaveCount(0);
  release(); await expect(page.getByRole('log')).toContainText('Ready for another request.');
  await expect(page.getByRole('log')).not.toContainText('Planning your scene');
  await expect(page.getByRole('log')).toHaveCSS('scrollbar-width', 'none');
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
