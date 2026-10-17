import { expect, test } from '@playwright/test';
import { workflowMenu } from './workflowUi';

for (const width of [1440, 390]) test(`Add node groups related actions and keeps them usable at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  let menu = await workflowMenu(panel);
  for (const [name, actions] of [
    ['Scene', ['Reference', 'Object', 'Character']],
    ['Motion', ['Record take', 'Text to Motion', 'Video to Motion']],
    ['Video', ['Reference Render', 'Generate Video']],
    ['Output', ['Final Output', 'Compare Outputs']],
  ] as const) {
    const group = menu.getByRole('region', { name: `${name} nodes`, exact: true });
    await expect(group.getByRole('heading', { name, exact: true })).toBeVisible();
    for (const action of actions) await expect(group.getByRole('button', { name: action, exact: true })).toBeVisible();
  }
  expect(await menu.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await menu.getByRole('region', { name: 'Scene nodes', exact: true }).getByRole('button', { name: 'Object', exact: true }).click();
  await expect(panel.locator('.workflow-type-object')).toHaveCount(1);
  menu = await workflowMenu(panel);
  await menu.getByRole('region', { name: 'Output nodes', exact: true }).getByRole('button', { name: 'Final Output', exact: true }).click();
  await expect(panel.locator('.workflow-type-video-output')).toHaveCount(1);
  menu = await workflowMenu(panel);
  await menu.evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: info.outputPath('grouped-node-menu.png') });
  await menu.press('Escape');
  await expect(menu).toHaveCount(0);
});
