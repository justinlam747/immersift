import { expect, test, type Page } from '@playwright/test';
import { sampleScene, loadSampleScene } from './helpers/animation';
import { workflowMenu } from './workflowUi';

async function ready(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
}
async function project(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}

for (const width of [1440, 390]) test(`timeline overview and drill-down stay clear without changing the scene at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  await ready(page); await loadSampleScene(page);
  await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  const timeline = page.getByRole('region', { name: 'Animation blocks timeline', exact: true });
  await expect(timeline).toBeVisible();
  const block = page.getByRole('button', { name: 'Jump and land animation block', exact: true });
  await expect(block).toContainText('Jump and land');
  const original = await project(page);
  await block.click();
  await expect(page.getByRole('button', { name: 'Edit keyframes', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('timeline-overview.png') });
  await page.getByRole('button', { name: 'Edit keyframes', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Jump and land keyframes', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add key', exact: true })).toHaveAttribute('title', /Add key/);
  await page.screenshot({ path: info.outputPath('timeline-keyframes.png') });
  await page.getByRole('combobox', { name: 'Timeline mode', exact: true }).selectOption('value');
  await page.screenshot({ path: info.outputPath('timeline-value-graph.png') });
  await page.getByRole('combobox', { name: 'Timeline mode', exact: true }).selectOption('velocity');
  await page.screenshot({ path: info.outputPath('timeline-velocity.png') });
  await page.getByRole('button', { name: 'All blocks', exact: true }).click();
  expect(await project(page)).toEqual(original);
  expect(await project(page)).toEqual(sampleScene);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    const first = studio.get().project.clips![0];
    studio.transformClip(first.id, first.start, .5);
  });
  const short = (await page.getByRole('button', { name: 'Drop to floor animation block', exact: true }).boundingBox())!;
  const rail = (await page.getByLabel('Mannequin animation track', { exact: true }).boundingBox())!;
  expect(Math.abs(short.width - rail.width * .05)).toBeLessThan(1);
});

for (const width of [1440, 390]) test(`sidebars and icon-led prompt controls preserve drafts at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  const objects = page.getByRole('complementary', { name: 'Scene objects', exact: true });
  await expect(objects).toBeVisible();
  await page.screenshot({ path: info.outputPath('objects-sidebar.png') });
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  const draft = page.getByRole('textbox', { name: 'Message director', exact: true });
  await draft.fill('Frame a slow push-in toward the character.');
  await page.screenshot({ path: info.outputPath('director-sidebar.png') });
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await expect(draft).toHaveValue('Frame a slow push-in toward the character.');
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  const output = page.getByRole('complementary', { name: 'Output workflow', exact: true });
  const prompt = output.getByRole('textbox', { name: 'Video instructions', exact: true });
  await prompt.fill('Warm afternoon light.');
  const optimize = output.getByRole('button', { name: 'Optimize video direction prompt', exact: true });
  await expect(optimize.locator('svg')).toHaveCount(1);
  await expect(optimize).toHaveAttribute('title', /Optimize/);
  await page.screenshot({ path: info.outputPath('output-sidebar.png') });
  await page.getByRole('button', { name: 'Close Output', exact: true }).click();
  await page.getByRole('button', { name: 'Output', exact: true }).click();
  await expect(prompt).toHaveValue('Warm afternoon light.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('workflow prompt utilities stay accessible without taking space from text', async ({ page }, info) => {
  await ready(page);
  await page.getByRole('combobox', { name: 'View 1 type', exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Scene');
  await menu.getByRole('region', { name: 'Scene nodes', exact: true }).getByRole('button', { name: 'Object', exact: true }).click();
  const node = panel.locator('.workflow-type-object');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const prompt = node.getByRole('textbox', { name: 'Object prompt', exact: true });
  await prompt.fill('A simple matte ceramic vase.');
  await prompt.blur();
  const optimize = node.getByRole('button', { name: 'Optimize', exact: true });
  await expect(optimize.locator('svg')).toHaveCount(1);
  await expect(optimize).toHaveAttribute('title', /Optimize/);
  await page.screenshot({ path: info.outputPath('workflow-prompts.png') });
  await expect(prompt).toHaveValue('A simple matte ceramic vase.');
});

for (const width of [1440, 390]) test(`floating inspector keeps transforms readable and utility targets consistent at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  await ready(page);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Edit transforms', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Pose controls', exact: true });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByText('Global position', { exact: true })).toBeVisible();
  for (const name of ['Save object', 'Delete object']) {
    const action = inspector.getByRole('button', { name, exact: true });
    await expect(action.locator('svg')).toHaveCount(1);
    const box = (await action.boundingBox())!;
    expect(box.width).toBe(36); expect(box.height).toBe(36);
  }
  expect(await inspector.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('floating-inspector.png') });
});
