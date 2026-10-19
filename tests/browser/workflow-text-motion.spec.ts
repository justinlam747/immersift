import { expect, test, type Page } from '@playwright/test';
import { nodeSettings, workflowMenu } from './workflowUi';

const optimizedPrompt = 'The supporting character steps forward, plants both feet, raises the right hand to wave twice, then returns to a relaxed standing pose.';
const refinement = { prompt: optimizedPrompt, intent: 'Preserve the requested action and make its timing explicit.', qualities: {
  camera: 'Full body visible', distortion: 'Natural joint motion', quality: 'Continuous motion', mood: 'Friendly', lighting: 'Unchanged', texture: 'Unchanged',
} };

async function openMotionNode(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeObject } = await import(projectPath);
    studio.openProject({ ...studio.get().project, objects: [
      { ...makeObject('humanoid'), id: 'motion-lead', name: 'Lead character' },
      { ...makeObject('humanoid'), id: 'motion-support', name: 'Supporting character', position: [2, 0, 0] },
      { ...makeObject('humanoid'), id: 'motion-hidden', name: 'Hidden character', hidden: true },
      { ...makeObject('box'), id: 'motion-prop', name: 'Prop' },
    ] });
  });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Motion');
  await menu.getByRole('button', { name: 'Text to Motion', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  return { panel, node: panel.locator('.workflow-type-text-to-motion') };
}

async function motionConfig(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return (await import(path)).studio.get().project.workflow.nodes.find((node: any) => node.type === 'text-to-motion').config;
  });
}

test('Text to Motion exposes its prompt and character, optimizes for that character, and saves the settings', async ({ page }, info) => {
  const requests: any[] = [];
  await page.route('**/api/output-prompts', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: refinement });
  });
  const { panel, node } = await openMotionNode(page);
  const prompt = node.getByRole('textbox', { name: 'Motion prompt', exact: true });
  const character = node.getByRole('combobox', { name: 'Motion character', exact: true });
  const source = node.getByRole('combobox', { name: 'Motion source', exact: true });
  await expect(prompt).toBeVisible();
  await expect(source).toHaveValue('prepared-clips');
  await expect(node.getByRole('combobox', { name: 'Existing clip', exact: true })).toBeVisible();
  await expect(character.locator('option')).toHaveText(['Lead character', 'Supporting character']);
  await expect(character).toHaveValue('motion-lead');
  await character.selectOption('motion-support');
  await source.selectOption('fal-ai/hunyuan-motion');
  await prompt.fill('Step forward and wave');
  await nodeSettings(node);
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).fill('0.5');
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).press('Enter');
  await nodeSettings(node, false);
  await node.getByRole('button', { name: 'Optimize motion prompt', exact: true }).click();
  await expect(prompt).toHaveValue(optimizedPrompt);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ target: 'motion', prompt: 'Step forward and wave', motion: { objectId: 'motion-support', duration: .5 } });
  await expect(character).toHaveValue('motion-support');
  await expect(source).toHaveValue('fal-ai/hunyuan-motion');
  expect(await motionConfig(page)).toMatchObject({ prompt: optimizedPrompt, objectId: 'motion-support', duration: .5, model: 'fal-ai/hunyuan-motion' });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(prompt).toHaveValue(optimizedPrompt);
  await expect(character).toHaveValue('motion-support');
  await expect(source).toHaveValue('fal-ai/hunyuan-motion');
  await page.screenshot({ path: info.outputPath('text-to-motion-prompt-character.png') });
});

test('a late optimization response preserves a newer motion prompt and character selection', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/output-prompts', async route => {
    await held;
    await route.fulfill({ json: refinement });
  });
  const { node } = await openMotionNode(page);
  const prompt = node.getByRole('textbox', { name: 'Motion prompt', exact: true });
  await prompt.fill('Step forward and wave');
  const sent = page.waitForRequest(request => request.url().endsWith('/api/output-prompts') && request.method() === 'POST');
  await node.getByRole('button', { name: 'Optimize motion prompt', exact: true }).click();
  await sent;
  await expect(node.getByRole('button', { name: 'Prepare motion', exact: true })).toBeDisabled();
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', workflowPath = '/src/core/workflow.ts';
    const { studio } = await import(storePath), { updateWorkflowNode } = await import(workflowPath);
    studio.editWorkflowProject((project: any) => ({ ...project, workflow: updateWorkflowNode(project.workflow,
      project.workflow.nodes.find((node: any) => node.type === 'text-to-motion').id,
      { prompt: 'Keep my new spin and stop', objectId: 'motion-support', model: 'fal-ai/hunyuan-motion' }) }));
  });
  await expect(prompt).toHaveValue('Keep my new spin and stop');
  const completed = page.waitForResponse(response => response.url().endsWith('/api/output-prompts'));
  release();
  await completed;
  await expect(node.getByRole('button', { name: 'Prepare motion', exact: true })).toBeEnabled();
  await expect(prompt).toHaveValue('Keep my new spin and stop');
  await expect(node.getByRole('combobox', { name: 'Motion character', exact: true })).toHaveValue('motion-support');
  expect(await motionConfig(page)).toMatchObject({ prompt: 'Keep my new spin and stop', objectId: 'motion-support', model: 'fal-ai/hunyuan-motion' });
});
