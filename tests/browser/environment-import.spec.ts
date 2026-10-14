import { expect, test, type Page } from '@playwright/test';
import { splatFixture } from '../fixtures/environment';
import { gaussianPlyFixture as gaussianPly, rawSplatFixture as rawSplat } from '../fixtures/environmentImport';
import type { Project } from '../../src/core/project';
import { modelFixture } from '../fixtures/model';

async function project(page: Page) {
  return page.evaluate<Project>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}
async function openEnvironment(page: Page) {
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
}
async function start(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await openEnvironment(page);
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeEnabled();
}
async function capturedColor(page: Page) {
  return page.evaluate(async () => {
    const directorPath = '/src/scene/directorCapture.ts', storePath = '/src/core/store.ts';
    (await import(storePath)).studio.patch({ camera: 'shot' });
    const director = await import(directorPath); await director.prepareDirectorFrame();
    const image = new Image(); image.src = director.captureDirectorFrame().image; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(image.width * .5, image.height * .2, 1, 1).data);
  });
}

test('GLB imports coexist with Gaussian controls and remain mesh-only after reload', async ({ page, request }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await start(page);
  await page.getByLabel('Mesh environment file', { exact: true }).setInputFiles({ name: 'Studio.glb', mimeType: 'model/gltf-binary', buffer: modelFixture(true, [20, 6, 15]) });
  await expect.poll(async () => (await project(page)).environment?.format).toBe('glb');
  const imported = await project(page);
  expect(imported.environment?.renderMode).toBe('mesh');
  await expect(page.getByRole('link', { name: 'Download mesh GLB', exact: true })).toBeVisible();
  await expect(page.getByLabel('Environment view', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeEnabled();
  await expect.poll(async () => (await (await request.get(`/api/projects/${imported.id}`)).json()).environment).toEqual(imported.environment);
  await page.reload();
  await expect.poll(async () => (await project(page)).environment).toEqual(imported.environment);
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const format of ['spz', 'ply', 'splat'] as const) test(`imports a real ${format.toUpperCase()} file, renders it and saves its format without paid calls`, async ({ page, request }) => {
  const errors: string[] = [], paid: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/\/api\/environment(?:-mesh)?-jobs/.test(request.url())) paid.push(request.url()); });
  await page.route('**/api/capabilities', route => route.fulfill({ json: { environments: false, characters: false, gemini: false, fal: false, hunyuanMotion: false, director: false, directorVoice: false, videoExport: false } }));
  await start(page);
  const buffer = format === 'spz' ? splatFixture() : format === 'ply' ? gaussianPly() : rawSplat();
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: `Blue wall.${format}`, mimeType: 'application/octet-stream', buffer });
  await expect.poll(async () => (await project(page)).environment?.format).toBe(format);
  const imported = await project(page), environment = imported.environment!;
  expect(environment.name).toBe('Blue wall');
  expect(environment.provenance.source).toBe('imported');
  expect(environment.provenance.worldId).toBeUndefined();
  expect(environment.provenance.filename).toBe(`Blue wall.${format}`);
  await expect(page.getByRole('button', { name: 'Generate textured mesh', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Environment file', { exact: true })).toHaveValue('');
  await expect.poll(async () => (await (await request.get(`/api/projects/${imported.id}`)).json()).environment?.format).toBe(format);
  expect(await (await request.get(`/api/assets/${environment.assetId}/file`)).body()).toEqual(buffer);
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  const color = await capturedColor(page); expect(color[2]).toBeGreaterThan(color[0] + 20);
  await page.getByText('Edit transforms', { exact: true }).click();
  await page.getByLabel('Environment metric scale', { exact: true }).fill('1.2');
  await page.getByLabel('Environment ground offset', { exact: true }).fill('0.3');
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await (await request.get(`/api/projects/${imported.id}`)).json()).environment?.groundOffset).toBe(.3);
  await page.reload();
  await expect.poll(async () => (await project(page)).environment).toEqual({ ...environment, metricScale: 1.2, groundOffset: .3 });
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  expect(paid).toEqual([]); expect(errors).toEqual([]);
});

test('a rejected file preserves the environment and a replacement is one undoable change', async ({ page }) => {
  await start(page);
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Original.spz', mimeType: 'application/octet-stream', buffer: splatFixture() });
  await expect.poll(async () => (await project(page)).environment?.name).toBe('Original');
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeEnabled();
  const original = await project(page);
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Broken.ply', mimeType: 'application/octet-stream', buffer: Buffer.from('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n') });
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await project(page)).toEqual(original);
  await expect(page.getByLabel('Environment file', { exact: true })).toHaveValue('');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ name: 'Foreground edited before import' }); });
  const beforeReplacement = await project(page);
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Replacement.ply', mimeType: 'application/octet-stream', buffer: gaussianPly() });
  await expect.poll(async () => (await project(page)).environment?.name).toBe('Replacement');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect(await project(page)).toEqual(beforeReplacement);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.redo(); });
  expect((await project(page)).objects).toEqual(beforeReplacement.objects);
  expect((await project(page)).environment?.format).toBe('ply');
});

test('late uploads preserve environment edits and release the import control', async ({ page }) => {
  await start(page);
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Original.spz', mimeType: 'application/octet-stream', buffer: splatFixture() });
  await expect.poll(async () => (await project(page)).environment?.name).toBe('Original');
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeEnabled();
  let release!: () => void, requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), requestStarted = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/api/environment-imports?*', async route => { const response = await route.fetch(); requested(); await gate; await route.fulfill({ response }).catch(() => {}); });
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Late.ply', mimeType: 'application/octet-stream', buffer: gaussianPly() });
  await requestStarted;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.setEnvironment({ ...studio.get().project.environment, position: [1, 2, 3] }); });
  release();
  await expect(page.getByRole('status').filter({ hasText: 'scene changed during import' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeEnabled();
  expect((await project(page)).environment?.name).toBe('Original');
  expect((await project(page)).environment?.position).toEqual([1, 2, 3]);
});

test('foreground edits made during an upload survive import and its undo', async ({ page }) => {
  await start(page);
  let release!: () => void, requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), requestStarted = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/api/environment-imports?*', async route => { const response = await route.fetch(); requested(); await gate; await route.fulfill({ response }); });
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Incoming.ply', mimeType: 'application/octet-stream', buffer: gaussianPly() });
  await requestStarted;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.object({ name: 'Edited while uploading' }); });
  const foreground = await project(page); release();
  await expect.poll(async () => (await project(page)).environment?.name).toBe('Incoming');
  expect((await project(page)).objects).toEqual(foreground.objects);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect(await project(page)).toEqual(foreground);
});

test('a delayed import cannot replace a newly opened project after the import panel unmounts', async ({ page }) => {
  await start(page);
  let release!: () => void, requested!: () => void, delivered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), requestStarted = new Promise<void>(resolve => { requested = resolve; }), responseDelivered = new Promise<void>(resolve => { delivered = resolve; });
  await page.route('**/api/environment-imports?*', async route => { const response = await route.fetch(); requested(); await gate; await route.fulfill({ response }).catch(() => {}); delivered(); });
  await page.getByLabel('Environment file', { exact: true }).setInputFiles({ name: 'Incoming.ply', mimeType: 'application/octet-stream', buffer: gaussianPly() });
  await requestStarted;
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts'; const { studio } = await import(storePath);
    const path = '/src/core/project.ts'; studio.openProject({ ...(await import(path)).makeProject(), name: 'Newly opened project' });
  });
  const newlyOpened = await project(page);
  release(); await responseDelivered;
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeEnabled();
  expect(await project(page)).toEqual(newlyOpened);
});
