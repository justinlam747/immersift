import { expect, test, type Locator } from '@playwright/test';

async function openNodeMenu(panel: Locator) {
  const canvas = panel.getByLabel('Workflow canvas', { exact: true });
  await canvas.focus();
  await canvas.press('Shift+F10');
  await expect(panel.getByRole('dialog', { name: 'Add workflow node' })).toBeVisible();
}

test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    await page.screenshot({ path: info.outputPath('failure.png'), fullPage: true });
    await info.attach('workflow-errors', { body: await page.locator('.workflow-panel').innerText().catch(() => ''), contentType: 'text/plain' });
  }
});

test('Workflows is a pane view with inline Take, Object and Final Output controls', async ({ page }, info) => {
  test.setTimeout(120000);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(element => getComputedStyle(element).position)).toBe('absolute');
  await expect(page.getByRole('slider', { name: 'Timeline playhead' })).not.toBeVisible();
  await openNodeMenu(panel);
  await panel.getByLabel('Take recording seconds').fill('3');
  await panel.getByRole('button', { name: 'Record take', exact: true }).click();
  await expect(panel.locator('.workflow-recording-status')).toHaveCount(0, { timeout: 10000 });
  const take = panel.locator('.workflow-type-take');
  await expect(take).toHaveCount(1);
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(take.getByLabel('Take 1 prompt', { exact: true })).toBeVisible();
  await take.getByLabel('Take 1 prompt', { exact: true }).fill('Warm ceramic studio');
  await take.getByRole('button', { name: 'Optimize', exact: true }).click();
  await expect(take.getByLabel('Take 1 prompt', { exact: true })).toHaveValue(/Preserve the composition/);
  await take.getByLabel('Take 1 image provider').selectOption('flux');
  await take.getByRole('button', { name: 'Generate first frame', exact: true }).click();
  await expect(take.getByAltText('Take 1 first frame')).toBeVisible({ timeout: 60000 });
  await take.getByRole('button', { name: 'Generate video', exact: true }).click();
  const generated = panel.locator('.workflow-type-generated');
  await expect.poll(async () => {
    const error = panel.locator('.workflow-error[role="alert"]');
    return await error.count() ? await error.textContent() : await generated.count() ? 'generated' : 'waiting';
  }, { timeout: 60000 }).toBe('generated');
  await expect(generated.locator('video')).toBeVisible();
  expect(await generated.locator('video').evaluate(async (video: HTMLVideoElement) => {
    if (video.readyState < 1) await new Promise<void>(resolve => video.addEventListener('loadedmetadata', () => resolve(), { once: true }));
    return video.duration;
  })).toBeCloseTo(3, 1);
  await openNodeMenu(panel);
  await panel.getByRole('button', { name: 'Final Output', exact: true }).click();
  const output = panel.locator('.workflow-type-video-output');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await output.getByLabel('Final Output file name').fill('My workflow');
  await output.getByLabel('Final Output format').selectOption('webm');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', workflowPath = '/src/core/workflow.ts';
    const { studio } = await import(storePath), { connectWorkflow } = await import(workflowPath);
    studio.editWorkflowProject((project: any) => ({ ...project, workflow: connectWorkflow(project.workflow, { fromNodeId: project.workflow.nodes.find((node: any) => node.type === 'generated').id, fromPortId: 'sequence', toNodeId: project.workflow.nodes.find((node: any) => node.type === 'video-output').id, toPortId: 'clips' }) }));
  });
  const download = page.waitForEvent('download');
  await output.getByRole('button', { name: 'Compile & download', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('My workflow.webm');
  await openNodeMenu(panel);
  await panel.getByRole('button', { name: 'Object', exact: true }).click();
  const object = panel.locator('.workflow-type-object');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(object.locator('.workflow-object-skeleton')).toBeVisible();
  await object.getByLabel('Object prompt', { exact: true }).fill('A ceramic mug');
  await expect(object.getByRole('button', { name: 'Prompt to object', exact: true })).toHaveCount(0);
  await expect(object.getByText('Stable Fast 3D · Image to object')).toHaveCount(0);
  expect(await object.locator('.workflow-inline-controls').evaluate(element => ({ overflow: getComputedStyle(element).overflowY, scrolls: element.scrollHeight > element.clientHeight }))).toEqual({ overflow: 'visible', scrolls: false });
  await panel.getByRole('button', { name: 'Zoom Out', exact: true }).click();
  await panel.getByRole('button', { name: 'Zoom Out', exact: true }).click();
  await object.getByRole('button', { name: 'Generate image', exact: true }).click();
  await expect(object.getByAltText('Object concept')).toBeVisible({ timeout: 20000 });
  const imageButton = await object.getByRole('button', { name: 'Regenerate image', exact: true }).boundingBox();
  const objectButton = await object.getByRole('button', { name: 'Generate object', exact: true }).boundingBox();
  expect(imageButton!.y).toBeCloseTo(objectButton!.y, 0);
  await object.getByRole('button', { name: 'Generate object', exact: true }).click();
  await expect(object.getByRole('link', { name: 'Download 3D object' })).toBeVisible({ timeout: 20000 });
  await page.screenshot({ path: info.outputPath('workflow-creative-workspace.png'), fullPage: true });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('editor');
  await expect(panel).not.toBeVisible();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await expect(panel.locator('.workflow-type-generated')).toHaveCount(1);
});

test('records independent 5s and 3s whole-composition takes and works in split views on mobile', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await openNodeMenu(panel);
  await panel.getByLabel('Take recording seconds').fill('5');
  await panel.getByRole('button', { name: 'Record take', exact: true }).click();
  await expect(panel.locator('.workflow-type-take')).toHaveCount(1, { timeout: 10000 });
  await openNodeMenu(panel);
  await panel.getByLabel('Take recording seconds').fill('3');
  await panel.getByRole('button', { name: 'Record take', exact: true }).click();
  await expect(panel.locator('.workflow-type-take')).toHaveCount(2, { timeout: 10000 });
  expect(await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    return studio.get().project.cameraTakes.map((take: any) => ({ duration: take.duration, objects: take.composition.project.objects.length, camera: !!take.composition.project.camera }));
  })).toEqual([{ duration: 5, objects: 1, camera: true }, { duration: 3, objects: 1, camera: true }]);
  const bounds = await panel.boundingBox(); expect(bounds!.width).toBe(390);
  await page.screenshot({ path: info.outputPath('workflow-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Split view 1', exact: true }).focus();
  await page.getByRole('button', { name: 'Split view 1', exact: true }).press('Enter');
  await page.getByLabel('View 2 type', { exact: true }).selectOption('editor');
  await expect(page.locator('.composition-pane[data-view="workflows"]')).toHaveCount(1);
  await expect(page.locator('.composition-pane[data-view="editor"]')).toHaveCount(1);
});

test('canvas context menu creates nodes and dismisses with Escape and outside click', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await expect(panel.locator('.workflow-creation-toolbar, .workflow-more-nodes, .workflow-heading')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Close workflow', exact: true })).toBeVisible();
  const canvas = panel.getByLabel('Workflow canvas', { exact: true });
  await canvas.locator('.react-flow__pane').click({ button: 'right', position: { x: 180, y: 140 } });
  const menu = panel.getByRole('dialog', { name: 'Add workflow node' });
  await expect(menu).toBeVisible();
  const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().includes('/api/projects/') && request.postDataJSON()?.workflow?.nodes.some((node: any) => node.type === 'object'));
  await menu.getByRole('button', { name: 'Object', exact: true }).click();
  const savedRequest = await saved;
  expect((await savedRequest.response())?.ok()).toBe(true);
  const persisted = await page.request.get(savedRequest.url());
  expect((await persisted.json()).workflow.nodes.some((node: any) => node.type === 'object')).toBe(true);
  await expect(menu).not.toBeVisible();
  await expect(panel.locator('.workflow-type-object')).toHaveCount(1);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); return studio.get().project.workflow.nodes.find((node: any) => node.type === 'object').position; })).toEqual({ x: 180, y: 140 });
  await openNodeMenu(panel);
  await page.keyboard.press('Escape');
  await expect(menu).not.toBeVisible();
  await openNodeMenu(panel);
  await canvas.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await expect(menu).not.toBeVisible();
});

test('Object node generates from a prompt with one action and keeps scrolling inside the prompt', async ({ page }, info) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await openNodeMenu(panel);
  await panel.getByRole('button', { name: 'Object', exact: true }).click();
  const object = panel.locator('.workflow-type-object');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const prompt = object.getByLabel('Object prompt', { exact: true });
  await prompt.fill('A classic red leather punching bag with stitched seams. '.repeat(35));
  expect(await prompt.evaluate(element => ({ scrolls: element.scrollHeight > element.clientHeight, overflow: getComputedStyle(element).overflowY }))).toEqual({ scrolls: true, overflow: 'auto' });
  await object.getByRole('button', { name: 'Generate object', exact: true }).click();
  const download = object.getByRole('link', { name: 'Download 3D object', exact: true });
  await expect(download).toBeVisible({ timeout: 20000 });
  await expect(download).toHaveText('');
  await expect(download.locator('svg')).toBeVisible();
  await expect(object.getByRole('button', { name: 'Regenerate image', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('object-node.png'), fullPage: true });
});

test('adding, selecting and deleting nodes preserves canvas pan and zoom', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const pane = panel.locator('.react-flow__pane');
  await pane.dragTo(pane, { sourcePosition: { x: 1200, y: 850 }, targetPosition: { x: 1300, y: 900 } });
  await panel.getByRole('button', { name: 'Zoom Out', exact: true }).click();
  const viewport = panel.locator('.react-flow__viewport');
  const transform = await viewport.evaluate(element => element.style.transform);
  async function unchanged() {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await viewport.evaluate(element => element.style.transform)).toBe(transform);
  }
  await pane.click({ button: 'right', position: { x: 160, y: 160 } });
  await panel.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Object', exact: true }).click();
  await expect(panel.locator('.workflow-type-object')).toBeVisible();
  await unchanged();
  await pane.click({ button: 'right', position: { x: 800, y: 160 } });
  await panel.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Final Output', exact: true }).click();
  await expect(panel.locator('.workflow-type-video-output')).toBeVisible();
  await unchanged();
  await panel.locator('.workflow-type-object .workflow-canvas-node-heading strong').click();
  await expect(panel.locator('.workflow-type-object')).toHaveClass(/selected/);
  await unchanged();
  await panel.getByRole('button', { name: 'Delete Final Output', exact: true }).click();
  await expect(panel.locator('.workflow-type-video-output')).toHaveCount(0);
  await unchanged();
});
