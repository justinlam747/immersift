import { expect, test } from '@playwright/test';
import { makeProject } from '../../src/core/project';

test('ordinary home previews defer Editor and the Spark renderer until needed', async ({ page, request }) => {
  const project = { ...makeProject(), name: 'Lazy loading ordinary preview' };
  await request.put(`/api/projects/${project.id}`, { data: project });
  await page.route('**/api/projects', async route => {
    const response = await route.fetch();
    const projects = await response.json();
    await route.fulfill({ response, json: projects.filter((summary: { id: string }) => summary.id === project.id) });
  });
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await page.goto('/');
  await expect(page.getByRole('img', { name: `Preview of ${project.name}` })).toHaveJSProperty('naturalWidth', 640);
  expect(requests.some(path => path.endsWith('/src/Editor.tsx'))).toBe(false);
  expect(requests.some(path => path.includes('/@sparkjsdev_spark.js'))).toBe(false);
  await page.getByRole('button', { name: `Open project ${project.name}`, exact: true }).click();
  const canvas = page.getByLabel('Interactive 3D character viewport', { exact: true });
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect(requests.some(path => path.endsWith('/src/Editor.tsx'))).toBe(true);
  expect(requests.some(path => path.includes('/@sparkjsdev_spark.js'))).toBe(false);
  await canvas.evaluate(element => { element.dataset.mount = 'original'; });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'All projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await page.getByRole('button', { name: `Open project ${project.name}`, exact: true }).click();
  await expect(canvas).toHaveAttribute('data-mount', 'original');
});

test('a direct Output link loads its editor and output workflow', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#output');
  await expect(page.getByRole('heading', { name: 'Output', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Output workflow' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect(errors).toEqual([]);
});
