import { expect, test, type Page } from '@playwright/test';
import type { Project } from '../../src/core/project';

async function open(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeObject } = await import(projectPath);
    const project = studio.get().project;
    studio.openProject({ ...project, objects: [
      { ...makeObject('humanoid'), id: 'astronaut-id', name: 'Astronaut' },
      { ...makeObject('humanoid'), id: 'human-custom-id', name: 'Human' },
      { ...makeObject('box'), id: 'building-id', name: 'Building' },
      { ...makeObject('humanoid'), id: 'hidden-id', name: 'Hidden human', hidden: true },
    ] });
  });
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByText('Options', { exact: true }).click();
}
async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message director' }).fill(text);
  await page.getByRole('button', { name: 'Send to director' }).click();
}
async function scene(page: Page) { return page.evaluate<Project>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; }); }

test('normal mode offers visible objects and uses the selected character for an unresolved request', async ({ page }, info) => {
  await open(page);
  const picker = page.getByRole('combobox', { name: 'Director target object' });
  await expect(picker.locator('option')).toHaveText(['Automatic — match the request', 'Astronaut · Character', 'Human · Character', 'Building · Object']);
  await ask(page, 'Make someone dance');
  await expect(page.getByRole('log')).toContainText('Choose a character');
  await picker.selectOption('human-custom-id');
  await page.getByRole('button', { name: 'Use for this request', exact: true }).click();
  const proposal = page.getByRole('region', { name: 'Director proposal' });
  await expect(proposal).toContainText('Make Human dance');
  expect((await scene(page)).clips ?? []).toHaveLength(0);
  await page.screenshot({ path: info.outputPath('director-object-picker.png') });
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).clips?.[0]?.objectId).toBe('human-custom-id');
  await picker.selectOption('');
  await ask(page, 'Make someone dance');
  await expect(page.getByRole('region', { name: 'Director proposal' })).toHaveCount(0);
  await picker.selectOption('astronaut-id');
  await page.getByRole('button', { name: 'Use for this request', exact: true }).click();
  await expect(proposal).toContainText('Make Astronaut dance');
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).clips?.map(clip => clip.objectId).sort()).toEqual(['astronaut-id', 'human-custom-id']);
});

test('YOLO chooses Human by name without a picker interaction or an approval prompt', async ({ page }) => {
  await open(page);
  await page.getByRole('checkbox', { name: 'YOLO mode' }).check();
  await ask(page, 'make the human dance');
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  expect((await scene(page)).clips![0].objectId).toBe('human-custom-id');
  await expect(page.getByRole('log')).not.toContainText('Choose a character');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the picker remains the request target after the viewport selection changes', async ({ page }) => {
  await open(page);
  await page.getByRole('combobox', { name: 'Director target object' }).selectOption('astronaut-id');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.selectObject('building-id'); });
  await ask(page, 'Make someone dance');
  await expect(page.getByRole('region', { name: 'Director proposal' })).toContainText('Make Astronaut dance');
});

test('a selected target keeps the current-request and approval controls reachable on mobile', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole('combobox', { name: 'Director target object' }).selectOption('human-custom-id');
  await ask(page, 'Make someone dance');
  for (const control of [
    page.getByRole('button', { name: 'Use for this request', exact: true }),
    page.getByRole('region', { name: 'Director proposal' }).getByRole('button', { name: 'Apply', exact: true }),
    page.getByRole('textbox', { name: 'Message director' }),
    page.getByRole('button', { name: 'Send to director' }),
  ]) { await control.scrollIntoViewIfNeeded(); await expect(control).toBeInViewport(); }
  await page.screenshot({ path: info.outputPath('director-target-mobile.png') });
});
