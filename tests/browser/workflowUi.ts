import { expect, type Locator } from '@playwright/test';

export async function workflowMenu(panel: Locator, tools = false, category?: 'Scene' | 'Motion' | 'Video' | 'Output') {
  const workspace = panel.locator('[aria-label="Workflow canvas"], [aria-label="Workflow list"]');
  await workspace.focus();
  await workspace.press('Shift+F10');
  const menu = panel.getByRole('dialog', { name: 'Add workflow node', exact: true });
  await expect(menu).toBeVisible();
  const toggle = menu.getByRole('button', { name: 'Workflow tools', exact: true });
  if (tools && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  if (category) await menu.getByRole('button', { name: category, exact: true }).click();
  return menu;
}

export async function workflowView(panel: Locator, name: 'List' | 'Canvas') {
  const menu = await workflowMenu(panel, true);
  await menu.getByRole('button', { name, exact: true }).click();
  await menu.press('Escape');
}

export async function saveCameraTake(panel: Locator) {
  const menu = await workflowMenu(panel, true);
  await menu.getByRole('button', { name: 'Save camera take', exact: true }).click();
  await menu.press('Escape');
}

export async function addWorkflowNode(panel: Locator, type: string) {
  const menu = await workflowMenu(panel, true);
  await menu.getByLabel('New workflow node', { exact: true }).selectOption(type);
  await menu.getByRole('button', { name: 'Add node', exact: true }).click();
}

export async function nodeSettings(node: Locator, open = true) {
  const settings = node.locator('details.workflow-node-settings');
  if (await settings.evaluate((element: HTMLDetailsElement) => element.open) !== open) await settings.getByText('Settings', { exact: true }).click();
  await expect(settings).toHaveJSProperty('open', open);
}
