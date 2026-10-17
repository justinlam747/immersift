import { expect, test } from '@playwright/test';
import { panoramaPng } from '../fixtures/skybox';
import type { WorkflowNode } from '../../src/core/workflow';

test('a late image upload cannot change a reference after a saved generation starts', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  for (const type of ['ai-generation', 'reference']) {
    await page.getByLabel('New workflow node', { exact: true }).selectOption(type);
    await page.getByRole('button', { name: 'Add node', exact: true }).click();
  }
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), requested = new Promise<void>(resolve => { started = resolve; });
  await page.route('**/api/assets?role=reference*', async route => { const response = await route.fetch(); started(); await gate; await route.fulfill({ response }); });
  await page.getByLabel('Workflow reference image', { exact: true }).setInputFiles({ name: 'late.png', mimeType: 'image/png', buffer: panoramaPng(64, 48) });
  await requested;
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.editWorkflowProject((project: import('../../src/core/project').Project) => ({ ...project, workflow: { ...project.workflow!, nodes: project.workflow!.nodes.map(node => node.type === 'ai-generation' ? { ...node, status: 'running', execution: { kind: 'generation', jobId: 'held-generation', configRevision: node.configRevision, inputRevisionIds: [], startedAt: new Date().toISOString() } } : node) } }));
  });
  release();
  await expect(page.getByRole('alert')).toContainText('started running during upload');
  const images = await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.workflow?.nodes.find((node: WorkflowNode) => node.type === 'reference')?.config.assetIds; });
  expect(images).toEqual([]);
});

test('describes and connects reusable references on the active canvas, then saves and reopens them', async ({ page, request }) => {
  const paid: string[] = [], errors: string[] = [];
  page.on('request', value => { if (value.method() === 'POST' && /\/api\/(?:jobs|environment-jobs)$/.test(value.url())) paid.push(value.url()); });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  await page.getByLabel('New workflow node', { exact: true }).selectOption('reference');
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  await page.getByLabel('Node name', { exact: true }).fill('Wardrobe'); await page.getByLabel('Node name', { exact: true }).press('Tab');
  await page.getByLabel('Reference description', { exact: true }).fill('Keep the red coat and silver buttons.');
  await page.getByLabel('Workflow reference image', { exact: true }).setInputFiles({ name: 'coat.png', mimeType: 'image/png', buffer: panoramaPng(64, 48) });
  await expect(page.getByRole('img', { name: 'Reference image', exact: true })).toBeVisible();
  await expect(page.getByLabel('Reference description', { exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  await page.getByLabel('Node name', { exact: true }).fill('Lighting'); await page.getByLabel('Node name', { exact: true }).press('Tab');
  await page.getByLabel('Reference description', { exact: true }).fill('Use warm window light.');
  await page.getByRole('button', { name: /fit view/i }).click();
  await page.getByLabel('Wardrobe References + descriptions output', { exact: true }).dragTo(page.getByLabel('Lighting References input', { exact: true }));
  await expect(page.getByRole('region', { name: 'Connected references', exact: true })).toContainText('Keep the red coat');
  await page.getByRole('button', { name: 'Preview node', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.workflow?.nodes.filter((node: WorkflowNode) => node.type === 'reference' && node.status === 'completed').length; })).toBe(2);
  await page.getByLabel('New workflow node', { exact: true }).selectOption('ai-generation');
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  await page.getByRole('button', { name: /fit view/i }).click();
  await page.getByLabel('Lighting References + descriptions output', { exact: true }).dragTo(page.getByLabel('Generate Video References + descriptions input', { exact: true }));
  await expect(page.getByRole('region', { name: 'Connected references', exact: true })).toContainText('Keep the red coat');
  await expect(page.getByRole('region', { name: 'Connected references', exact: true })).toContainText('Use warm window light');
  await page.getByLabel('Workflow video prompt', { exact: true }).fill('A cinematic scene.');
  await page.getByText('Prompt with reference descriptions', { exact: true }).click();
  await expect(page.locator('.workflow-reference-prompt')).toContainText('A cinematic scene.');
  await expect(page.locator('.workflow-reference-prompt')).toContainText('Keep the red coat');
  const saved = await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await (await request.get(`/api/projects/${saved.id}`)).json()).workflow).toEqual(saved.workflow);
  await page.reload(); await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  await page.locator('.workflow-canvas-card').filter({ has: page.getByText('Generate Video', { exact: true }) }).click();
  await expect(page.getByRole('region', { name: 'Connected references', exact: true })).toContainText('Keep the red coat');
  await expect(page.getByRole('region', { name: 'Connected references', exact: true }).getByRole('img')).toHaveCount(1);
  await page.locator('.workflow-canvas-card').filter({ has: page.getByText('Wardrobe', { exact: true }) }).click();
  await page.getByLabel('Reference description', { exact: true }).fill('Keep the blue coat.');
  await page.locator('.workflow-canvas-card').filter({ has: page.getByText('Generate Video', { exact: true }) }).click();
  await expect(page.getByRole('region', { name: 'Connected references', exact: true })).toContainText('Keep the blue coat');
  await expect(page.getByRole('region', { name: 'Connected references', exact: true })).not.toContainText('Keep the red coat');
  expect(paid).toEqual([]); expect(errors).toEqual([]);
});
