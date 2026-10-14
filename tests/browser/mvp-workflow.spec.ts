import { expect, test, type Page } from '@playwright/test';

async function project(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return structuredClone((await import(path)).studio.get().project);
  });
}

async function ready(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
}

async function composeCamera(page: Page) {
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { CAMERA_ID } = await import(projectPath);
    studio.addCamera(); studio.addBox();
    studio.cameraPose({ position: [0, 1.3, 4], rotation: [0, 0, 0] }, CAMERA_ID, 0);
    studio.cameraPose({ position: [1.2, 1.3, 3.2], rotation: [0, 0, 0] }, CAMERA_ID, 5);
    studio.seek(0); studio.selectObject(CAMERA_ID);
  });
}

async function workflow(page: Page) {
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'List', exact: true }).click();
  return panel;
}

async function waitForNode(page: Page, id: string, status = 'completed') {
  await expect.poll(async () => (await project(page)).workflow.nodes.find((node: { id: string }) => node.id === id)?.status,
    { timeout: 60000 }).toMatch(/^(completed|failed)$/);
  const node = (await project(page)).workflow.nodes.find((node: { id: string }) => node.id === id);
  expect(node.status, node.error?.message).toBe(status);
}

test('studio keeps Director, timeline, Gaussian and GLB controls alongside workflows', async ({ page }) => {
  await ready(page);
  await expect(page.getByRole('button', { name: 'Director', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Scene Knowledge', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Toggle Mapping feed', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Expand timeline', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Animate', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show timeline', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Show skeleton', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await expect(page.getByLabel('Objects section', { exact: true }).locator('option')).toHaveText(['Scene objects', 'Saved objects', 'Environment']);
  await page.getByLabel('Objects section', { exact: true }).selectOption('environment');
  await expect(page.getByRole('button', { name: 'Import GLB environment', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import environment', exact: true })).toBeVisible();
  await expect(page.getByLabel('Environment file', { exact: true })).toHaveAttribute('accept', '.spz,.ply,.splat');
  await expect(page.getByLabel('Mesh environment file', { exact: true })).toHaveAttribute('accept', '.glb');
  await expect(page.getByLabel('Environment view', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close objects panel', exact: true }).click();
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await expect(page.getByLabel('Phone role', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Hand tracking', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'POV hand tracking', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
  await page.goto('/#knowledge');
  await expect(page.getByRole('button', { name: 'Director', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Scene Knowledge/i })).toHaveCount(0);
});

test('take previews use their own playback range and protect source timeline edits', async ({ page }) => {
  await ready(page); await composeCamera(page);
  const panel = await workflow(page);
  await panel.getByRole('button', { name: 'Save camera take', exact: true }).click();
  const before = await project(page);
  await panel.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scene playback', exact: true })).toBeVisible();
  await expect(page.getByLabel('Scene playback time', { exact: true })).toHaveAttribute('max', '5');
  await expect(page.locator('.timeline-panel')).toHaveCount(0);
  await page.keyboard.press('k'); await page.keyboard.press('Delete');
  expect(await project(page)).toEqual(before);
  await expect(page.getByRole('button', { name: 'End preview', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'End preview', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand timeline', exact: true })).toBeVisible();
});

test('camera take cards render an actual reference, preserve generation branches and survive reload', async ({ page }, info) => {
  test.setTimeout(180000);
  const errors: string[] = [], submissions: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().endsWith('/api/jobs') && request.method() === 'POST') submissions.push(request.postDataJSON().id); });
  await ready(page); await composeCamera(page);
  const panel = await workflow(page);
  await panel.getByRole('button', { name: 'Save camera take', exact: true }).click();
  await expect(panel.getByLabel('Rename Camera take 1', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Duplicate Camera take 1', exact: true }).click();
  const renamed = panel.getByLabel('Rename Camera take 1 copy', { exact: true });
  await renamed.fill('Slow push'); await renamed.press('Tab');
  const takeCard = panel.locator('.workflow-card').filter({ has: page.getByLabel('Rename Slow push', { exact: true }) });
  await expect(takeCard).toContainText('5.0s');
  const takes = (await project(page)).cameraTakes;
  expect(takes).toHaveLength(2); expect(takes[1].samples).toEqual(takes[0].samples); expect(takes[1].id).not.toBe(takes[0].id);
  await takeCard.getByRole('button', { name: 'Reference branch', exact: true }).click();
  let state = await project(page);
  const renderId = state.workflow.nodes.find((node: { type: string }) => node.type === 'reference-render').id;
  const generationId = state.workflow.nodes.find((node: { type: string }) => node.type === 'ai-generation').id;
  const outputId = state.workflow.nodes.find((node: { type: string }) => node.type === 'output').id;
  await panel.getByRole('button', { name: 'Render reference', exact: true }).click();
  await waitForNode(page, renderId);
  state = await project(page);
  const referenceNode = state.workflow.nodes.find((node: { id: string }) => node.id === renderId);
  const referenceId = referenceNode.revisions[0].outputs.find((output: { type: string }) => output.type === 'reference-video').assetId;
  const asset = await (await page.request.get(`/api/assets/${referenceId}`)).json();
  expect(asset.mimeType).toBe('video/mp4'); expect(asset.width).toBe(1280); expect(asset.height).toBe(720); expect(asset.duration).toBeCloseTo(5, 2);
  const playback = await page.evaluate(async id => {
    const video = document.createElement('video'); video.muted = true;
    await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Reference MP4 did not decode')); video.src = `/api/assets/${id}/file`; video.load(); });
    const result = { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
    video.removeAttribute('src'); video.load(); return result;
  }, referenceId);
  expect(playback).toMatchObject({ width: 1280, height: 720 }); expect(playback.duration).toBeCloseTo(5, 2);
  expect(state.cameraTakes[1].referenceAssetIds).toContain(referenceId); expect(state.cameraTakes[0].referenceAssetIds ?? []).toEqual([]);
  await panel.getByRole('button', { name: 'Edit Generate Video', exact: true }).click();
  await panel.getByLabel('Workflow video prompt', { exact: true }).fill('Natural afternoon light');
  await panel.getByRole('button', { name: 'Generate video', exact: true }).click();
  await waitForNode(page, generationId);
  await panel.getByLabel('Workflow video prompt', { exact: true }).fill('Warm evening light');
  await panel.getByRole('button', { name: 'Regenerate video', exact: true }).click();
  await waitForNode(page, generationId);
  await expect(panel.locator('.workflow-history summary')).toHaveText('2 saved revisions');
  await panel.getByRole('button', { name: 'Branch', exact: true }).click();
  state = await project(page);
  const variationId = state.workflow.nodes.find((node: { type: string; id: string }) => node.type === 'ai-generation' && node.id !== generationId).id;
  await panel.getByLabel('Workflow video prompt', { exact: true }).fill('Blue hour, quiet atmosphere');
  await panel.getByRole('button', { name: 'Generate video', exact: true }).click();
  await waitForNode(page, variationId);
  await panel.getByRole('button', { name: 'Edit Compare Outputs', exact: true }).click();
  await panel.getByRole('button', { name: 'Compare branches', exact: true }).click();
  await waitForNode(page, outputId);
  await expect(panel.locator('.workflow-comparison figure')).toHaveCount(3);
  await expect(panel.locator('.workflow-comparison figcaption')).toHaveText(['Reference', 'Generated result', 'Generated result']);
  await panel.getByRole('button', { name: 'Select result', exact: true }).first().click();
  await expect(panel.getByRole('button', { name: 'Selected result', exact: true }).first()).toBeVisible();
  state = await project(page);
  expect(state.workflow.nodes.find((node: { id: string }) => node.id === renderId).revisions).toHaveLength(1);
  expect(state.workflow.nodes.find((node: { id: string }) => node.id === generationId).revisions).toHaveLength(2);
  expect(submissions).toHaveLength(3); expect(new Set(submissions).size).toBe(3);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/projects/${state.id}`)).json()).workflow.nodes.find((node: { id: string }) => node.id === outputId).config.selectedAssetId).toBeTruthy();
  await page.screenshot({ path: info.outputPath('workflow-comparison-desktop.png'), fullPage: true });
  await page.reload(); await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const reopened = await workflow(page);
  await expect(reopened.getByLabel('Rename Slow push', { exact: true })).toBeVisible();
  await reopened.getByRole('button', { name: 'Edit Compare Outputs', exact: true }).click();
  await expect(reopened.locator('.workflow-comparison figure')).toHaveCount(3);
  await expect(reopened.getByRole('button', { name: 'Selected result', exact: true }).first()).toBeVisible();
  expect((await project(page)).workflow.nodes.find((node: { id: string }) => node.id === generationId).revisions).toHaveLength(2);
  expect(submissions).toHaveLength(3); expect(errors).toEqual([]);
});

test('canvas rejects a camera trajectory connected to character motion with visible feedback', async ({ page }) => {
  await ready(page); await composeCamera(page);
  const panel = await workflow(page);
  await panel.getByRole('button', { name: 'Save camera take', exact: true }).click();
  await panel.getByLabel('New workflow node', { exact: true }).selectOption('character');
  await panel.getByRole('button', { name: 'Add node', exact: true }).click();
  const state = await project(page), cameraId = state.workflow.nodes.find((node: { type: string }) => node.type === 'camera-take').id;
  const characterId = state.workflow.nodes.find((node: { type: string }) => node.type === 'character').id;
  await panel.getByRole('button', { name: 'Close node settings', exact: true }).click();
  await panel.getByRole('button', { name: 'Canvas', exact: true }).click();
  const source = panel.locator(`.react-flow__node[data-id="${cameraId}"] .react-flow__handle[data-handleid="trajectory"]`);
  const target = panel.locator(`.react-flow__node[data-id="${characterId}"] .react-flow__handle[data-handleid="motion"]`);
  await expect(source).toBeVisible(); await expect(target).toBeVisible();
  await source.dragTo(target);
  await expect(panel.getByRole('alert')).toContainText('These workflow ports are not compatible');
  expect((await project(page)).workflow.connections).toEqual([]);
});

test('phone-sized workflow cards and node settings fit without horizontal overflow', async ({ page }, info) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page); await composeCamera(page);
  const menu = (await page.getByRole('button', { name: 'Scene menu', exact: true }).boundingBox())!;
  expect(menu.x + menu.width).toBeLessThanOrEqual(390);
  const panel = await workflow(page);
  await panel.getByRole('button', { name: 'Save camera take', exact: true }).click();
  await panel.getByRole('button', { name: 'Close node settings', exact: true }).click();
  const takeCard = panel.locator('.workflow-card').filter({ has: page.getByLabel('Rename Camera take 1', { exact: true }) });
  await takeCard.scrollIntoViewIfNeeded(); await expect(takeCard).toBeInViewport();
  const bounds = (await takeCard.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await takeCard.getByRole('button', { name: 'Reference branch', exact: true }).click();
  await expect(panel.getByLabel('Reference framing', { exact: true })).toBeInViewport();
  await panel.getByLabel('Reference framing', { exact: true }).selectOption('9:16');
  await panel.getByLabel('Reference frame rate', { exact: true }).selectOption('24');
  await panel.getByLabel('Reference duration', { exact: true }).fill('2');
  await panel.getByLabel('Reference duration', { exact: true }).press('Enter');
  await expect(panel.getByRole('button', { name: 'Render reference', exact: true })).toBeInViewport();
  const detail = (await panel.getByRole('complementary', { name: 'Node settings', exact: true }).boundingBox())!;
  expect(detail.x).toBeGreaterThanOrEqual(0); expect(detail.x + detail.width).toBeLessThanOrEqual(390); expect(detail.y + detail.height).toBeLessThanOrEqual(844);
  const renderId = (await project(page)).workflow.nodes.find((node: { type: string }) => node.type === 'reference-render').id;
  await panel.getByRole('button', { name: 'Render reference', exact: true }).click();
  await waitForNode(page, renderId);
  const revision = (await project(page)).workflow.nodes.find((node: { id: string }) => node.id === renderId).revisions[0];
  const assetId = revision.outputs.find((output: { type: string }) => output.type === 'reference-video').assetId;
  const asset = await (await page.request.get(`/api/assets/${assetId}`)).json();
  expect(asset.width).toBe(720); expect(asset.height).toBe(1280); expect(asset.duration).toBeCloseTo(2, 2);
  expect(revision.outputs.find((output: { type: string }) => output.type === 'render-metadata').metadata.fps).toBe(24);
  await page.screenshot({ path: info.outputPath('workflow-settings-mobile.png'), fullPage: true });
});
