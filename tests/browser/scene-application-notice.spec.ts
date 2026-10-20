import { expect, test, type Page } from '@playwright/test';
import { workflowMenu } from './workflowUi';

const notice = (page: Page) => page.getByRole('status', { name: 'Scene application notification', exact: true });

async function openEditor(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
}

async function applySplatReference(page: Page, assetId = 'notice-splat') {
  await page.evaluate(async assetId => {
    const storePath = '/src/core/store.ts', knowledgePath = '/src/core/sceneKnowledge.ts';
    const { studio } = await import(storePath), { makeSceneKnowledge } = await import(knowledgePath);
    studio.applyKnowledgeEnvironment(makeSceneKnowledge(), {
      assetId, name: 'Splat reference', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
      metricScale: 1, groundOffset: 0, format: 'spz',
      provenance: { name: 'Splat reference', prompt: 'A quiet studio', quality: 'standard', worldId: 'notice-world', model: 'marble-1.1' },
    });
  }, assetId);
}

async function motionSnapshot(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path), project = studio.projectDocument();
    const node = project.workflow.nodes.find((node: any) => node.type === 'text-to-motion');
    return { shots: project.shots.map((shot: any) => (shot.composition.clips ?? []).map((clip: any) => clip.objectId)),
      revisions: node.revisions.map((revision: any) => revision.id), activeRevisionId: node.activeRevisionId };
  });
}

test('motion application shows a bottom-right Undo notice and restores all shots while keeping the prepared result', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', shotsPath = '/src/core/shots.ts';
    const { studio } = await import(storePath), { makeObject } = await import(projectPath), { createShotSequence, splitShot } = await import(shotsPath);
    studio.openProject({ ...studio.get().project, objects: [{ ...makeObject('humanoid'), id: 'notice-actor', name: 'Notice actor' }] });
    studio.editShots((project: any) => { const sequence = createShotSequence(project); return splitShot(sequence, sequence.shots[0].id, 2); });
  });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Motion');
  await menu.getByRole('button', { name: 'Text to Motion', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const node = panel.locator('.workflow-type-text-to-motion');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await expect(notice(page)).toHaveCount(0);
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toBeEnabled();
  await expect(notice(page)).toContainText('Applied to the scene');
  await expect(notice(page).getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const bounds = (await notice(page).boundingBox())!, viewport = page.viewportSize()!;
  expect(bounds.x).toBeGreaterThan(viewport.width / 2);
  expect(bounds.y).toBeGreaterThan(viewport.height / 2);
  expect(viewport.width - bounds.x - bounds.width).toBeLessThanOrEqual(32);
  expect(viewport.height - bounds.y - bounds.height).toBeLessThanOrEqual(32);
  const applied = await motionSnapshot(page);
  expect(applied.shots).toEqual([['notice-actor'], ['notice-actor']]);
  expect(applied.revisions).toHaveLength(1);
  await notice(page).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await motionSnapshot(page)).toEqual({ ...applied, shots: [[], []] });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  expect(await motionSnapshot(page)).toEqual({ ...applied, shots: [[], []] });
  await apply.click();
  await expect(notice(page)).toBeVisible();
  await notice(page).getByRole('button', { name: 'Dismiss scene application notification', exact: true }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await motionSnapshot(page)).toEqual(applied);
});

test('a splat reference application can be undone and its notification expires after three seconds', async ({ page }) => {
  await openEditor(page);
  const environment = () => page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.environment ?? null; });
  const before = await environment();
  await applySplatReference(page);
  await expect(notice(page)).toBeVisible();
  expect(await environment()).toMatchObject({ assetId: 'notice-splat' });
  await notice(page).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(notice(page)).toHaveCount(0);
  expect(await environment()).toEqual(before);

  const time = new Date('2026-10-19T12:00:00Z');
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 1000));
  await applySplatReference(page);
  await expect(notice(page)).toBeVisible();
  await page.clock.runFor(2999);
  await expect(notice(page)).toBeVisible();
  await page.clock.runFor(1);
  await expect(notice(page)).toHaveCount(0);
  expect(await environment()).toMatchObject({ assetId: 'notice-splat' });
});

test('ordinary saves do not show application notices and stale Undo cannot revert a later edit or another project', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.editWorkflowProject((project: any) => ({ ...project, name: 'An ordinary edit' }));
    studio.patch({ status: 'Applied to the scene' });
    await studio.persistNow();
  });
  await expect(notice(page)).toHaveCount(0);
  await applySplatReference(page);
  await expect(notice(page).getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const oldNotice = await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path), id = studio.get().sceneApplication.id;
    studio.editWorkflowProject((project: any) => ({ ...project, name: 'Keep this later edit' }));
    return id;
  });
  expect(await page.evaluate(async id => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    return { undone: studio.undoSceneApplication(id), name: studio.get().project.name, assetId: studio.get().project.environment.assetId };
  }, oldNotice)).toEqual({ undone: false, name: 'Keep this later edit', assetId: 'notice-splat' });
  await expect(notice(page).locator('button:not(:disabled)').filter({ hasText: /^Undo$/ })).toHaveCount(0);

  await applySplatReference(page, 'notice-next-splat');
  const otherProject = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeProject } = await import(projectPath), oldId = studio.get().sceneApplication.id;
    const project = { ...makeProject(), id: 'notice-other-project', name: 'Other project' };
    studio.openProject(project);
    return { undone: studio.undoSceneApplication(oldId), id: studio.get().project.id, name: studio.get().project.name, environment: studio.get().project.environment ?? null };
  });
  expect(otherProject).toEqual({ undone: false, id: 'notice-other-project', name: 'Other project', environment: null });
  await expect(notice(page)).toHaveCount(0);
});
