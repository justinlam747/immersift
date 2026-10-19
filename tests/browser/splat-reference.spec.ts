import { expect, test, type Page } from '@playwright/test';
import { workflowMenu } from './workflowUi';
import { panoramaPng } from '../fixtures/skybox';
import { execFileSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';

async function openSplatReference(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Scene');
  await menu.getByRole('button', { name: 'Splat Reference', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await panel.getByRole('button', { name: 'Edit scene references', exact: true }).click();
  return page.getByRole('main', { name: 'Splat Reference workspace', exact: true });
}

test('adds Splat Reference, uploads an image, generates a world and retains it after reopening', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  let generations = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/environment-jobs')) generations++; });
  const workspace = await openSplatReference(page);
  await expect(workspace).toBeVisible();
  await workspace.getByRole('button', { name: 'Add node', exact: false }).click();
  await workspace.getByLabel('Add scene photos or video', { exact: true }).setInputFiles({ name: 'office.png', mimeType: 'image/png', buffer: panoramaPng(96, 64) });
  await expect(workspace.getByRole('region', { name: 'Image reference', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  await workspace.getByLabel('Search nodes', { exact: true }).fill('world labs');
  await page.keyboard.press('Enter');
  await workspace.getByRole('button', { name: 'Fit View', exact: true }).click();
  await workspace.getByLabel('Image reference output', { exact: true }).dragTo(workspace.getByLabel('World Labs request input', { exact: true }));
  await expect(workspace.getByRole('button', { name: 'Generate scene', exact: true })).toBeEnabled();
  expect(generations).toBe(0);
  await workspace.getByRole('button', { name: 'Generate scene', exact: true }).click();
  await workspace.getByRole('region', { name: 'Image reference', exact: true }).locator('header').click();
  await workspace.getByRole('button', { name: 'Back to Workflows', exact: true }).click();
  await expect(workspace).toBeHidden();
  await page.getByLabel('Workflow canvas', { exact: true }).focus();
  await page.keyboard.press('Delete');
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.sceneKnowledge?.sources.length; })).toBe(1);
  await expect.poll(async () => page.evaluate(async () => { const path = '/src/core/store.ts'; return !!(await import(path)).studio.get().project.environment; })).toBe(true);
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await expect(panel.getByRole('button', { name: 'Open scene', exact: true })).toBeVisible();
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(panel.locator('.workflow-type-splat-reference')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Edit scene references', exact: true }).click();
  await expect(workspace.getByRole('region', { name: 'Image reference', exact: true })).toBeVisible();
  expect(generations).toBe(1); expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath('splat-reference-workspace.png') });
});

test('exposes video upload and sampled video frames in Splat Reference', async ({ page }) => {
  const video = execFileSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=24', '-t', '1', '-an', '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { windowsHide: true, timeout: 30000 });
  const workspace = await openSplatReference(page);
  await workspace.getByRole('button', { name: 'Add node', exact: false }).click();
  const input = workspace.getByLabel('Add scene photos or video', { exact: true });
  await expect(input).toHaveAttribute('accept', /video\/mp4/);
  await input.setInputFiles({ name: 'walkthrough.mp4', mimeType: 'video/mp4', buffer: video });
  await expect(workspace.getByRole('region', { name: 'Video reference', exact: true })).toBeVisible();
  await expect.poll(async () => page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.sceneKnowledge?.sources[0]?.frames?.length; })).toBe(3);
  const preview = await workspace.locator('video').elementHandle();
  await preview!.evaluate(async (video: HTMLVideoElement) => { video.muted = true; video.loop = true; await video.play(); });
  await workspace.getByRole('button', { name: 'Back to Workflows', exact: true }).click();
  await expect.poll(() => preview!.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);
});
