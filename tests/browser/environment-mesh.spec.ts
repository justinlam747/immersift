import { expect, test, type Page } from '@playwright/test';
import type { Project } from '../../src/core/project';

async function project(page: Page) {
  return page.evaluate<Project>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}
async function openEnvironment(page: Page) {
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
}
async function workshop(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByLabel('Message director').fill('A furnished workshop with an editable workbench');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect.poll(async () => !!(await project(page)).environment, { timeout: 30000 }).toBe(true);
  // Each generated mock world gets an independent mesh export cache.
  await page.evaluate(async () => {
    const s = '/src/core/store.ts', a = '/src/core/api.ts'; const { studio } = await import(s);
    const current = studio.get().project;
    studio.setEnvironment({ ...current.environment, provenance: { ...current.environment.provenance, worldId: `mesh-${current.id}` } });
    await (await import(a)).api.saveProject(studio.get().project);
  });
  return (await project(page)).environment!.provenance.worldId;
}

test('generates a Marble mesh explicitly, downloads it and saves mesh view through reload', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await workshop(page); await openEnvironment(page);
  await expect(page.getByText(/First export costs approximately \$2.80 USD/)).toBeVisible();
  await page.getByRole('button', { name: 'Generate textured mesh', exact: true }).click();
  const download = page.getByRole('link', { name: 'Download mesh GLB' }); await expect(download).toBeVisible();
  const generated = await project(page); expect(generated.environment!.meshAssetId).toBeTruthy();
  expect(generated.environment!.renderMode).toBeUndefined();
  const downloadEvent = page.waitForEvent('download'); await download.click();
  expect((await downloadEvent).suggestedFilename()).toMatch(/\.glb$/);
  await page.getByLabel('Environment view', { exact: true }).selectOption('mesh');
  await expect.poll(async () => (await page.request.get(`/api/projects/${generated.id}`)).json().then(saved => saved.environment.renderMode)).toBe('mesh');
  await page.reload(); await expect.poll(async () => (await project(page)).environment?.renderMode).toBe('mesh');
  await openEnvironment(page);
  await expect(page.getByLabel('Environment view', { exact: true })).toHaveValue('mesh');
  await expect(download).toBeVisible();
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('marble-mesh-panel.png') });
  await page.getByLabel('Environment view', { exact: true }).selectOption('splat');
  expect((await project(page)).environment!.meshAssetId).toBe(generated.environment!.meshAssetId);
  expect(errors).toEqual([]);
});

test('reopening the environment recovers an existing export and waits for phone capture to finish', async ({ page }) => {
  const worldId = await workshop(page), before = await project(page);
  const started = await page.request.post('/api/environment-mesh-jobs', { data: { project: before } }); expect(started.status()).toBe(202);
  let release!: () => void, requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), requestStarted = new Promise<void>(resolve => { requested = resolve; });
  let submitted = 0; page.on('request', request => { if (request.url().endsWith('/api/environment-mesh-jobs') && request.method() === 'POST') submitted++; });
  await page.route(`**/api/environment-mesh-jobs/${worldId}`, async route => { requested(); await gate; await route.continue(); });
  await openEnvironment(page); await requestStarted;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.setEnvironment({ ...studio.get().project.environment, position: [1, 2, 3] }); studio.patch({ phoneControl: true }); });
  release();
  await expect.poll(async () => (await page.request.get(`/api/environment-mesh-jobs/${worldId}`)).json().then(job => job.status)).toBe('completed');
  await expect(page.getByRole('status').filter({ hasText: 'Mesh ready. Finish capture or preview' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download mesh GLB' })).toHaveCount(0);
  expect((await project(page)).environment!.meshAssetId).toBeUndefined();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ phoneControl: false }); });
  await expect(page.getByRole('link', { name: 'Download mesh GLB' })).toBeVisible();
  expect((await project(page)).environment!.position).toEqual([1, 2, 3]); expect(submitted).toBe(0);
});

test('a late mesh submission cannot overwrite a switched environment', async ({ page }) => {
  const worldId = await workshop(page); await openEnvironment(page);
  let release!: () => void, requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), requestStarted = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/api/environment-mesh-jobs', async route => { const response = await route.fetch(); requested(); await gate; await route.fulfill({ response }); });
  await page.getByRole('button', { name: 'Generate textured mesh', exact: true }).click(); await requestStarted;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path), environment = studio.get().project.environment; studio.setEnvironment({ ...environment, name: 'Replacement world', provenance: { ...environment.provenance, worldId: `replacement-${studio.get().project.id}` } }); });
  release();
  await expect(page.getByRole('button', { name: 'Generate textured mesh', exact: true })).toBeEnabled();
  expect((await project(page)).environment!.provenance.worldId).not.toBe(worldId);
  expect((await project(page)).environment!.name).toBe('Replacement world');
  expect((await project(page)).environment!.meshAssetId).toBeUndefined();
  await expect(page.getByRole('link', { name: 'Download mesh GLB' })).toHaveCount(0);
});
