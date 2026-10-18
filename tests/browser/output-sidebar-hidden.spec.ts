import { expect, test, type Page } from '@playwright/test';
import { makeProject } from '../../src/core/project';
import type { Job } from '../../src/core/api';
import { workflowMenu } from './workflowUi';

async function ready(page: Page, hash = 'editor') {
  await page.goto(`/#${hash}`);
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
}

for (const width of [1440, 390]) test(`legacy Output links stay in the editor while workflow output remains available at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  let submissions = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/jobs')) submissions++; });
  await ready(page, 'output');
  await expect(page.getByRole('complementary', { name: 'Output workflow', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Output', exact: true })).toHaveCount(0);
  await expect(page.locator('.workspace')).not.toHaveClass(/with-panel/);
  await page.screenshot({ path: info.outputPath('editor-without-output-sidebar.png') });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Output');
  await menu.getByRole('button', { name: 'Final Output', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Compile & download', exact: true })).toBeVisible();
  expect(submissions).toBe(0);
});

test('project menus omit the hidden Output sidebar', async ({ page, request }) => {
  const project = { ...makeProject(), name: 'Hidden sidebar project' };
  expect((await request.put(`/api/projects/${project.id}`, { data: project })).ok()).toBe(true);
  await page.goto('/');
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Output', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
});

test('saved generation keeps polling and exposes its result without reopening the sidebar', async ({ page }) => {
  let checks = 0, submissions = 0;
  const at = new Date().toISOString();
  let job: Job = { id: 'hidden-sidebar-job', projectId: 'project', mode: 'live', status: 'queued', guideAssetId: 'hidden-guide', referenceAssetIds: [], prompt: 'Saved request', duration: 5, resolution: '480p', createdAt: at, submittedAt: at, queuePosition: 0, lastCheckedAt: at };
  await page.route('**/api/jobs/hidden-sidebar-job', route => { checks++; return route.fulfill({ json: job }); });
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/jobs')) submissions++; });
  await ready(page);
  job = { ...job, projectId: await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.id; }) };
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.generation({ guideAssetId: 'hidden-guide', sourceSignature: 'saved', jobId: 'hidden-sidebar-job' });
  });
  const progress = page.getByRole('region', { name: 'Generation progress', exact: true });
  await expect(progress).toContainText('Queued');
  await expect(page.getByRole('button', { name: 'Open Output', exact: true })).toHaveCount(0);
  job = { ...job, status: 'completed', outputAssetId: 'hidden-result', finishedAt: new Date().toISOString() };
  await expect(progress).toContainText('Video ready', { timeout: 15000 });
  await expect(progress.getByRole('link', { name: 'Download generated video', exact: true })).toHaveAttribute('href', /hidden-result/);
  await expect(page.getByRole('complementary', { name: 'Output workflow', exact: true })).toHaveCount(0);
  expect(checks).toBeGreaterThan(1);
  expect(submissions).toBe(0);
});
