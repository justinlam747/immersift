import { expect, test, type Page } from '@playwright/test';
import { panoramaPng } from '../fixtures/skybox';
import { referenceCity } from '../fixtures/referenceScene';
import type { Project } from '../../src/core/project';
import { buildReferenceScene } from '../../src/core/referenceScene';

const expectedShapes = () => buildReferenceScene(referenceCity, 'fixture');

async function project(page: Page): Promise<Project> {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}
async function uploadReference(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const canvas = page.getByLabel('Workflow canvas', { exact: true });
  await canvas.focus(); await canvas.press('Shift+F10');
  await page.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Scene', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Reference', exact: true }).click();
  await page.getByLabel('Workflow reference image', { exact: true }).setInputFiles({ name: 'city.png', mimeType: 'image/png', buffer: panoramaPng(96, 64) });
  const source = page.locator('.workflow-type-reference');
  await expect(source).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Node settings', exact: true })).toHaveCount(0);
  await expect(source.getByRole('button', { name: 'Create reference scene', exact: true })).toBeEnabled();
  await page.getByRole('region', { name: 'Workflow editor', exact: true }).getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(source.getByRole('button', { name: 'Create reference scene', exact: true })).toBeInViewport();
  return source;
}

test('creates an editable gray scene from a photo, saves it and reopens it', async ({ page, request }, info) => {
  const paidGeneration: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/api\/(?:environment-jobs|object-jobs|image-jobs)$/.test(request.url())) paidGeneration.push(request.url()); });
  const source = await uploadReference(page);
  const original = await project(page);
  await source.getByLabel('Reference description', { exact: true }).pressSequentially('A city with a bridge');
  const planning = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/scene-references'));
  await source.getByRole('button', { name: 'Create reference scene', exact: true }).click();
  expect((await planning).postDataJSON().description).toBe('A city with a bridge');
  await expect(page.getByRole('region', { name: 'Workflow editor', exact: true })).not.toBeVisible();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toBeVisible();
  await expect(page.getByLabel('View 1 type', { exact: true })).toHaveValue('camera:__shot_camera__');
  const created = await project(page), objects = created.objects.filter(object => !original.objects.some(existing => existing.id === object.id));
  expect(objects.map(object => object.name)).toEqual(expectedShapes().map(object => object.name));
  const solids = objects.slice(0, -1);
  expect(new Set(solids.map(object => (Math.round(Math.atan2(object.position[0], -object.position[2]) / (Math.PI / 2)) + 4) % 4)).size).toBe(4);
  expect(created.camera!.position[2]).toBeLessThan(4);
  expect(objects.every(object => object.kind === 'box' && object.geometry?.lowPoly && !object.modelAssetId)).toBe(true);
  expect(new Set(objects.flatMap(object => object.geometry!.parts.map(part => part.color))).size).toBe(1);
  expect(created.objects[0]).toEqual(original.objects[0]);
  expect(created.camera).toBeDefined();
  expect(paidGeneration).toEqual([]);
  const saved = await request.get(`/api/projects/${created.id}`);
  expect((await saved.json()).objects).toEqual(created.objects);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.screenshot({ path: info.outputPath('reference-scene.png'), fullPage: true });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await project(page)).objects).toEqual(created.objects);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.selectObject(studio.get().project.objects.find((object: { name: string }) => object.name === 'City hall')!.id); studio.object({ name: 'Edited city hall' }); });
  expect((await project(page)).objects.some(object => object.name === 'Edited city hall')).toBe(true);
});

test('shows planning failures inside the Reference node beside the prompt and allows retry', async ({ page }, info) => {
  const source = await uploadReference(page), before = await project(page);
  await page.route('**/api/scene-references', route => route.fulfill({ status: 503, json: { error: { code: 'GEMINI_NOT_CONFIGURED', message: 'Configure Gemini to create a scene reference.' } } }));
  await source.getByRole('button', { name: 'Create reference scene', exact: true }).click();
  await expect(source.getByRole('alert')).toContainText('Configure Gemini');
  await expect(source.getByRole('alert')).toBeInViewport();
  await expect(page.locator('.workflow-error[role=alert]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('reference-inline-error.png'), fullPage: true });
  expect((await project(page)).objects).toEqual(before.objects);
  await page.unroute('**/api/scene-references');
  await source.getByRole('button', { name: 'Create reference scene', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toBeVisible();
  expect((await project(page)).objects.length).toBe(before.objects.length + expectedShapes().length);
});

test('retries a failed save without generating the scene twice', async ({ page }) => {
  const source = await uploadReference(page), before = await project(page);
  let plans = 0, rejectSave = true;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/scene-references')) plans++; });
  await page.route('**/api/projects/*', route => {
    const request = route.request();
    if (rejectSave && request.method() === 'PUT' && request.postDataJSON().objects.some((object: { name: string }) => object.name === 'Clock tower')) {
      return route.fulfill({ status: 503, json: { error: { code: 'SAVE_FAILED', message: 'Temporary save failure.' } } });
    }
    return route.continue();
  });
  await source.getByRole('button', { name: 'Create reference scene', exact: true }).click();
  await expect(source.getByRole('alert')).toContainText('retry saving without regenerating');
  const added = (await project(page)).objects;
  expect(added.length).toBe(before.objects.length + expectedShapes().length);
  rejectSave = false;
  await source.getByRole('button', { name: 'Create reference scene', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Workflow editor', exact: true })).not.toBeVisible();
  expect((await project(page)).objects).toEqual(added);
  expect(plans).toBe(1);
});
