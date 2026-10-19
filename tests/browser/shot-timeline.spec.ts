import { expect, test, type Page } from '@playwright/test';
import type { Project } from '../../src/core/project';

async function state(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}

async function ready(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeProject, makeCamera, putKey } = await import(projectPath);
    let project: Project = { ...makeProject(), duration: 6, camera: { ...makeCamera(), position: [0, 1.3, 6], rotation: [0, 0, 0] },
      cameras: [{ id: 'side-camera', name: 'Side camera', ...makeCamera(), position: [6, 1.3, 0], rotation: [0, 90, 0] }] };
    project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 6, [3, 0, 0], 'linear');
    studio.openProject(project);
  });
  await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await page.getByRole('button', { name: 'Shots', exact: true }).click();
  await page.getByRole('button', { name: 'Create shot sequence', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Main edit timeline', exact: true })).toBeVisible();
}

test('cuts between cameras, opens independent precomps, trims and reorders the saved main edit', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  await page.getByRole('slider', { name: 'Timeline playhead', exact: true }).fill('2');
  await page.getByRole('button', { name: 'Split shot', exact: true }).click();
  let project = (await state(page)).project;
  expect(project.shots).toHaveLength(2);
  expect(project.shots.map((shot: { duration: number }) => shot.duration)).toEqual([2, 4]);
  const first = project.shots[0];
  await page.getByLabel('Shot camera', { exact: true }).selectOption('side-camera');
  await page.getByLabel('Shot camera', { exact: true }).selectOption('__shot_camera__');
  expect(await page.evaluate(async () => { const storePath = '/src/core/store.ts', posePath = '/src/core/cameraPose.ts'; return (await import(posePath)).cameraPoseAt((await import(storePath)).studio.get().project, 2)?.position; })).toEqual([0, 1.3, 6]);
  await page.getByLabel('Shot camera', { exact: true }).selectOption('side-camera');
  const cuts = await page.evaluate(async () => {
    const path = '/src/core/store.ts', posePath = '/src/core/cameraPose.ts';
    const { studio } = await import(path), { cameraPoseAt } = await import(posePath);
    const project = studio.get().project;
    return [cameraPoseAt(project, 2 - 1 / 30)?.position, cameraPoseAt(project, 2)?.position];
  });
  expect(cuts).toEqual([[0, 1.3, 6], [6, 1.3, 0]]);
  await page.getByRole('slider', { name: 'Timeline playhead', exact: true }).fill('1.8');
  await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(2.2);
  await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
  await page.getByRole('button', { name: 'Shot 1 B shot', exact: true }).dblclick();
  await expect(page.getByRole('button', { name: 'Back to main edit', exact: true })).toBeVisible();
  expect((await state(page)).editingShotId).toBe(project.shots[1].id);
  expect((await state(page)).project.shots).toBeUndefined();
  const localCamera = await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.setTransformValue([8, 2, 0]);
    const cameraId = studio.addSceneCamera('Local close up');
    studio.selectObject('humanoid'); studio.setTransformValue([2, 0, 0]);
    return cameraId;
  });
  await page.getByRole('button', { name: 'Back to main edit', exact: true }).click();
  project = (await state(page)).project;
  expect(project.shots[0]).toEqual(first);
  expect(project.shots[1].composition).not.toEqual(first.composition);
  await expect(page.getByLabel('Shot camera', { exact: true }).locator('option', { hasText: 'Local close up' })).toHaveAttribute('value', localCamera);
  await page.getByLabel('Shot camera', { exact: true }).selectOption(localCamera);
  await page.getByLabel('Shot source out', { exact: true }).fill('5');
  await page.getByLabel('Shot source out', { exact: true }).press('Enter');
  expect((await state(page)).project.duration).toBe(5);
  await page.getByLabel('Shot name', { exact: true }).fill('Close up');
  await page.getByLabel('Shot name', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Move shot earlier', exact: true }).click();
  project = (await state(page)).project;
  expect(project.shots.map((shot: { name: string }) => shot.name)).toEqual(['Close up', 'Shot 1']);
  expect(project.shots[0].sourceStart).toBe(2);
  expect(project.shots[0].sourceEnd).toBe(5);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await state(page)).project).toEqual(project);
  await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close up shot', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Motion', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
  await expect.poll(async () => (await state(page)).camera).toBe('shot');
  await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
  await page.screenshot({ path: info.outputPath('main-edit.png') });
  expect(errors).toEqual([]);
});

test('splits the shot under the playhead with the labeled button or shortcut, preserving trimmed sources', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Add shot', exact: true }).click();
  await page.getByLabel('Shot source in', { exact: true }).fill('2');
  await page.getByLabel('Shot source in', { exact: true }).press('Enter');
  await page.getByLabel('Shot source out', { exact: true }).fill('5');
  await page.getByLabel('Shot source out', { exact: true }).press('Enter');
  const original = (await state(page)).project;
  const first = page.getByRole('button', { name: 'Shot 1 shot', exact: true });
  await first.click();
  const playhead = page.getByRole('slider', { name: 'Timeline playhead', exact: true });
  await playhead.fill('7');
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  const split = page.getByRole('button', { name: 'Split shot', exact: true });
  await expect(split).toHaveText('Split shot');
  await expect(split).toBeEnabled(); await split.click();
  let project = (await state(page)).project;
  expect(project.shots[0]).toEqual(original.shots[0]);
  expect(project.shots.slice(1).map((shot: { sourceStart: number; sourceEnd: number }) => [shot.sourceStart, shot.sourceEnd])).toEqual([[2, 3], [3, 5]]);
  expect(project.duration).toBe(9);
  await expect(split).toBeDisabled();
  await playhead.fill('8'); await playhead.press('Control+k');
  project = (await state(page)).project;
  expect(project.shots.map((shot: { duration: number }) => shot.duration)).toEqual([6, 1, 1, 1]);
  expect(project.shots.slice(1).map((shot: { sourceStart: number; sourceEnd: number }) => [shot.sourceStart, shot.sourceEnd])).toEqual([[2, 3], [3, 4], [4, 5]]);
  await playhead.press('Control+k');
  expect((await state(page)).project.shots).toHaveLength(4);
  await playhead.fill('0'); await expect(split).toBeDisabled();
  await playhead.fill('8.5'); await expect(split).toBeEnabled();
  await page.getByLabel('Shot name', { exact: true }).press('Control+k');
  expect((await state(page)).project.shots).toHaveLength(4);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect((await state(page)).project.shots).toHaveLength(3);
});

test('trims with a drag as one undo step, drags to reorder, and deletes only the selected shot', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  await page.getByRole('button', { name: 'Add shot', exact: true }).click();
  const initial = await state(page);
  expect(initial.project.shots).toHaveLength(2);
  const rail = (await page.getByLabel('Shot sequence track', { exact: true }).boundingBox())!;
  const edge = (await page.getByRole('button', { name: 'Trim end of Shot 2', exact: true }).boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2); await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - rail.width / 12, edge.y + edge.height / 2, { steps: 6 }); await page.mouse.up();
  expect((await state(page)).project.shots[1].duration).toBeCloseTo(5, 1);
  expect((await state(page)).undoCount).toBe(initial.undoCount + 1);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect((await state(page)).project.shots[1].duration).toBe(6);
  await page.getByRole('button', { name: 'Shot 2 shot', exact: true }).dragTo(page.getByRole('button', { name: 'Shot 1 shot', exact: true }));
  expect((await state(page)).project.shots.map((shot: { name: string }) => shot.name)).toEqual(['Shot 2', 'Shot 1']);
  await page.getByRole('button', { name: 'Shot 2 shot', exact: true }).press('Delete');
  expect((await state(page)).project.shots.map((shot: { name: string }) => shot.name)).toEqual(['Shot 1']);
  expect((await state(page)).project.objects).toHaveLength(1);
  await page.getByRole('button', { name: 'Shot 1 shot', exact: true }).press('Delete');
  expect((await state(page)).project.shots).toBeUndefined();
  expect((await state(page)).project.objects).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('main edit fits the phone viewport and opens the shot precomp', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.getByRole('button', { name: 'Add shot', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('main-edit-mobile.png') });
  await page.getByRole('button', { name: 'Edit shot', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Back to main edit', exact: true })).toBeVisible();
});

test('autosave inside a precomp retains the full edit when the page reloads', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Add shot', exact: true }).click();
  await page.getByRole('button', { name: 'Edit shot', exact: true }).click();
  const saved = await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.setTransformValue([4, 3, 2]);
    await studio.persistNow();
    return studio.projectDocument();
  });
  expect((await state(page)).project.shots).toBeUndefined();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const restored = await state(page);
  expect(restored.editingShotId).toBeNull();
  expect(restored.project).toEqual(saved);
  expect(restored.project.shots).toHaveLength(2);
});
