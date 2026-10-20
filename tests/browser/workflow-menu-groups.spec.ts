import { expect, test, type Page } from '@playwright/test';
import { workflowMenu } from './workflowUi';

async function openWorkflow(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  return page.getByRole('region', { name: 'Workflow editor', exact: true });
}

test('current scene is visible, connects to a render, and the menu reuses it', async ({ page }) => {
  const panel = await openWorkflow(page);
  await expect(panel.locator('.workflow-type-scene')).toHaveCount(1);
  await expect(panel.getByLabel('Scene Scene output', { exact: true })).toBeVisible();
  let menu = await workflowMenu(panel, false, 'Video');
  await menu.getByRole('button', { name: 'Reference Render', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const source = panel.getByLabel('Scene Scene output', { exact: true });
  const target = panel.getByLabel('Reference Render Scene input', { exact: true });
  await source.dragTo(target);
  await expect(panel.locator('.react-flow__edge')).toHaveCount(1);
  const sceneState = () => page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    const graph = studio.get().project.workflow;
    return { scene: graph.nodes.find((node: any) => node.type === 'scene'), connections: graph.connections };
  });
  const before = await sceneState();
  expect(before.connections[0]).toMatchObject({ fromNodeId: before.scene.id, fromPortId: 'scene', toPortId: 'scene' });
  menu = await workflowMenu(panel, false, 'Scene');
  await menu.getByRole('button', { name: 'Current Scene', exact: true }).click();
  await expect(panel.locator('.workflow-type-scene')).toHaveCount(1);
  const after = await sceneState();
  expect(after.scene.id).toBe(before.scene.id);
  expect(after.scene.position).not.toEqual(before.scene.position);
  expect(after.scene.config).toEqual(before.scene.config);
  expect(after.connections).toEqual(before.connections);
});

test('hovering categories opens one adjacent list and lets the pointer enter it', async ({ page }, info) => {
  const panel = await openWorkflow(page), menu = await workflowMenu(panel);
  await expect(menu.getByRole('button', { name: 'Workflow tools', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('button', { name: 'Record take', exact: true })).toHaveCount(0);
  await expect(menu.locator('.workflow-node-flyout')).toHaveCount(0);
  for (const [name, actions] of [
    ['Scene', ['Current Scene', 'Reference', 'Splat Reference', 'Object', 'Character']],
    ['Motion', ['Text to Motion', 'Video to Motion']],
    ['Video', ['Reference Render', 'Generate Video']],
    ['Output', ['Final Output', 'Compare Outputs']],
  ] as const) {
    await menu.getByRole('button', { name, exact: true }).hover();
    const flyout = menu.getByRole('region', { name: `${name} nodes`, exact: true });
    await expect(flyout).toBeVisible();
    await expect(menu.locator('.workflow-node-flyout')).toHaveCount(1);
    for (const action of actions) await expect(flyout.getByRole('button', { name: action, exact: true })).toBeVisible();
    const root = (await menu.boundingBox())!, popup = (await flyout.boundingBox())!;
    expect(popup.x).toBeGreaterThanOrEqual(root.x + root.width);
  }
  await menu.getByRole('button', { name: 'Scene', exact: true }).hover();
  await menu.getByRole('region', { name: 'Scene nodes', exact: true }).getByRole('button', { name: 'Object', exact: true }).hover();
  await expect(menu.getByRole('button', { name: 'Scene', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await page.screenshot({ path: info.outputPath('node-category-flyout.png') });
  await menu.getByRole('region', { name: 'Scene nodes', exact: true }).getByRole('button', { name: 'Object', exact: true }).click();
  await expect(panel.locator('.workflow-type-object')).toHaveCount(1);
  await expect(menu).toHaveCount(0);
});

test('flyouts flip left near the right edge and remain above the bottom edge', async ({ page }) => {
  const panel = await openWorkflow(page), pane = panel.locator('.react-flow__pane');
  const bounds = (await pane.boundingBox())!;
  await pane.click({ button: 'right', position: { x: bounds.width - 80, y: bounds.height - 120 } });
  const menu = panel.getByRole('dialog', { name: 'Add workflow node', exact: true });
  await menu.getByRole('button', { name: 'Motion', exact: true }).hover();
  const flyout = menu.getByRole('region', { name: 'Motion nodes', exact: true });
  await expect(flyout).toBeVisible();
  const root = (await menu.boundingBox())!, popup = (await flyout.boundingBox())!;
  expect(popup.x + popup.width).toBeLessThanOrEqual(root.x);
  expect(popup.y + popup.height).toBeLessThanOrEqual(bounds.y + bounds.height - 7);
  await page.mouse.click(400, 200);
  await expect(menu).toHaveCount(0);
});

test('arrows navigate categories and actions, and Escape closes one level at a time', async ({ page }) => {
  const panel = await openWorkflow(page), menu = await workflowMenu(panel);
  const scene = menu.getByRole('button', { name: 'Scene', exact: true });
  await scene.focus(); await scene.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Motion', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowRight');
  await expect(menu.getByRole('button', { name: 'Current Scene', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Reference', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Splat Reference', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Object', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft'); await expect(scene).toBeFocused();
  await expect(menu.locator('.workflow-node-flyout')).toHaveCount(0);
  await scene.press('ArrowRight'); await page.keyboard.press('Escape');
  await expect(scene).toBeFocused(); await expect(menu).toBeVisible();
  await scene.press('Escape'); await expect(menu).toHaveCount(0);
});

test.describe('narrow touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('categories open with a tap, provide Back, and still create nodes', async ({ page }, info) => {
    const panel = await openWorkflow(page);
    let menu = await workflowMenu(panel);
    await menu.getByRole('button', { name: 'Scene', exact: true }).tap();
    await expect(menu.getByRole('region', { name: 'Scene nodes', exact: true })).toBeVisible();
    await menu.getByRole('button', { name: 'Back to node categories', exact: true }).tap();
    await expect(menu.getByRole('button', { name: 'Scene', exact: true })).toBeVisible();
    await menu.getByRole('button', { name: 'Output', exact: true }).tap();
    expect(await menu.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('node-category-touch.png') });
    await menu.getByRole('button', { name: 'Final Output', exact: true }).tap();
    await expect(panel.locator('.workflow-type-video-output')).toHaveCount(1);
    menu = await workflowMenu(panel);
    await expect(menu.getByLabel('New workflow node', { exact: true })).toHaveCount(0);
    await menu.press('Escape'); await expect(menu).toHaveCount(0);
  });
});
