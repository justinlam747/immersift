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

test('the picker selects the character used by an automatic request', async ({ page }, info) => {
  await open(page);
  const picker = page.getByRole('combobox', { name: 'Director target object' });
  await expect(picker.locator('option')).toHaveText(['Automatic — match the request', 'Astronaut · Character', 'Human · Character', 'Building · Object']);
  await picker.selectOption('human-custom-id'); await ask(page, 'Make someone dance');
  await expect.poll(async () => (await scene(page)).clips?.[0]?.objectId).toBe('human-custom-id');
  await picker.selectOption('astronaut-id'); await ask(page, 'Make someone dance');
  await expect.poll(async () => (await scene(page)).clips?.map(clip => clip.objectId).sort()).toEqual(['astronaut-id', 'human-custom-id']);
  await page.screenshot({ path: info.outputPath('director-object-picker.png') });
});

test('Director chooses Human by name without a mode switch or an approval prompt', async ({ page }) => {
  await open(page); await ask(page, 'make the human dance');
  await expect.poll(async () => (await scene(page)).clips?.[0]?.objectId).toBe('human-custom-id');
  await expect(page.getByRole('log')).not.toContainText('Choose a character');
});

test('the picker remains the request target after viewport selection changes', async ({ page }) => {
  await open(page); await page.getByRole('combobox', { name: 'Director target object' }).selectOption('astronaut-id');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.selectObject('building-id'); });
  await ask(page, 'Make someone dance');
  await expect.poll(async () => (await scene(page)).clips?.[0]?.objectId).toBe('astronaut-id');
});

test('chat controls stay reachable on mobile after automatic application', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 }); await open(page);
  await page.getByRole('combobox', { name: 'Director target object' }).selectOption('human-custom-id');
  await ask(page, 'Make someone dance');
  await expect(page.getByRole('log')).toContainText('Changes applied');
  for (const control of [page.getByRole('textbox', { name: 'Message director' }), page.getByRole('button', { name: 'Send to director' })]) { await control.scrollIntoViewIfNeeded(); await expect(control).toBeInViewport(); }
  await page.screenshot({ path: info.outputPath('director-target-mobile.png') });
});
