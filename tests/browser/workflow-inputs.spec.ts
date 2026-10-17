import { expect, test } from '@playwright/test';
import { addWorkflowNode } from './workflowUi';

test('workflow prompts keep every keystroke, spaces, caret edits and native undo', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  for (const [type, label] of [['reference', 'Reference description'], ['object', 'Object prompt'], ['ai-generation', 'Workflow video prompt']] as const) {
    await addWorkflowNode(panel, type);
    await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
    const input = panel.getByLabel(label, { exact: true });
    await input.focus();
    const keys = ['A', ' ', 'c', 'i', 't', 'y', ' ', 'w', 'i', 't', 'h', ' ', 'a', ' ', 'b', 'r', 'i', 'd', 'g', 'e'];
    for (const [index, key] of keys.entries()) {
      await input.press(key === ' ' ? 'Space' : key);
      if (index === 5) {
        await page.waitForTimeout(300); // Saving a partially typed prompt must not hide the node or blur it.
        await expect(input).toBeFocused();
      }
    }
    await expect(input).toHaveValue('A city with a bridge');
    await input.press('Home');
    await input.press('ArrowRight');
    await input.press('Delete');
    await input.press('Enter');
    await input.press('End');
    await input.press('Backspace');
    await expect(input).toHaveValue('A\ncity with a bridg');
    await input.press('Control+z');
    await expect(input).toHaveValue('A\ncity with a bridge');
    await expect(input).toBeFocused();
    await expect(panel.locator(`.workflow-type-${type}`)).toHaveCount(1);
    await panel.locator('.workflow-floating-actions button').focus();
    expect(await page.evaluate(async type => {
      const path = '/src/core/store.ts', { studio } = await import(path);
      const config = studio.get().project.workflow.nodes.find((node: any) => node.type === type).config;
      return config.description ?? config.prompt;
    }, type)).toBe('A\ncity with a bridge');
  }
});

test('composition input stays local until complete and leaving the workflow flushes the draft', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await addWorkflowNode(panel, 'object');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const input = panel.getByLabel('Object prompt', { exact: true });
  const savedPrompt = () => page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    return studio.get().project.workflow.nodes.find((node: any) => node.type === 'object').config.prompt;
  });
  await input.focus();
  await input.dispatchEvent('compositionstart');
  await page.keyboard.insertText('橋のある街');
  await expect(input).toHaveValue('橋のある街');
  await page.waitForTimeout(300); // Longer than the debounce; incomplete IME text must not be committed.
  expect(await savedPrompt()).toBe('');
  await input.dispatchEvent('compositionend');
  await expect.poll(savedPrompt).toBe('橋のある街');
  await input.press('End');
  await input.press('!');
  // Programmatic view changes can unmount an input without a native blur.
  await page.evaluate(async () => {
    // Dispatch the same select change as the pane menu while keeping input focus.
    const select = document.querySelector<HTMLSelectElement>('[aria-label="View 1 type"]')!;
    select.value = 'editor'; select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(panel).not.toBeVisible();
  expect(await savedPrompt()).toBe('橋のある街!');
});

test('focused prompts accept external changes and drafts cannot cross project identities', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await addWorkflowNode(panel, 'object');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const input = panel.getByLabel('Object prompt', { exact: true });
  await input.focus();
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', workflow = '/src/core/workflow.ts';
    const { studio } = await import(path), { updateWorkflowNode } = await import(workflow);
    studio.editWorkflowProject((project: any) => ({ ...project, workflow: updateWorkflowNode(project.workflow, project.workflow.nodes.find((node: any) => node.type === 'object').id, { prompt: 'Externally updated' }) }));
  });
  await expect(input).toHaveValue('Externally updated');
  await expect(input).toBeFocused();
  await input.press('!');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts';
    const { studio } = await import(path), project = structuredClone(studio.get().project);
    project.id = 'other-project';
    project.workflow.id = 'other-workflow';
    project.workflow.nodes.find((node: any) => node.type === 'object').config.prompt = 'Other project';
    studio.openProject(project);
  });
  await page.waitForTimeout(300);
  expect(await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    return studio.get().project.workflow.nodes.find((node: any) => node.type === 'object').config.prompt;
  })).toBe('Other project');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await expect(input).toHaveValue('Other project');
});
