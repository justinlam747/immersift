import { expect, test } from '@playwright/test';
import { nodeSettings as setNodeSettings, workflowMenu as openNodeMenu } from './workflowUi';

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
  await openNodeMenu(panel, false, 'Motion');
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
  await setNodeSettings(take, true);
  await take.getByLabel('Take 1 image provider').selectOption('flux');
  await setNodeSettings(take, false);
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
  await openNodeMenu(panel, false, 'Output');
  await panel.getByRole('button', { name: 'Final Output', exact: true }).click();
  const output = panel.locator('.workflow-type-video-output');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await setNodeSettings(output, true);
  await output.getByLabel('Final Output file name').fill('My workflow');
  await output.getByLabel('Final Output format').selectOption('webm');
  await setNodeSettings(output, false);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', workflowPath = '/src/core/workflow.ts';
    const { studio } = await import(storePath), { connectWorkflow } = await import(workflowPath);
    studio.editWorkflowProject((project: any) => ({ ...project, workflow: connectWorkflow(project.workflow, { fromNodeId: project.workflow.nodes.find((node: any) => node.type === 'generated').id, fromPortId: 'sequence', toNodeId: project.workflow.nodes.find((node: any) => node.type === 'video-output').id, toPortId: 'clips' }) }));
  });
  const download = page.waitForEvent('download');
  await output.getByRole('button', { name: 'Compile & download', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('My workflow.webm');
  await openNodeMenu(panel, false, 'Scene');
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
  await openNodeMenu(panel, false, 'Motion');
  await panel.getByLabel('Take recording seconds').fill('5');
  await panel.getByRole('button', { name: 'Record take', exact: true }).click();
  await expect(panel.locator('.workflow-type-take')).toHaveCount(1, { timeout: 10000 });
  await openNodeMenu(panel, false, 'Motion');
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
  await menu.getByRole('button', { name: 'Scene', exact: true }).click();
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
  await openNodeMenu(panel, false, 'Scene');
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

test('nodes share visible borders, typography and canvas shadows with image, prompt and actions first', async ({ page }, info) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', workflowPath = '/src/core/workflow.ts';
    const { studio } = await import(storePath);
    const { createWorkflow, createWorkflowNode, connectWorkflow } = await import(workflowPath);
    studio.editWorkflowProject((project: any) => {
      const types = ['object', 'take', 'generated', 'video-output', 'reference', 'character', 'text-to-motion', 'camera-take', 'reference-render', 'ai-generation', 'output', 'scene'];
      let workflow = { ...createWorkflow('node-style-fixture'), nodes: types.map((type, index) => createWorkflowNode(type,
        type === 'character' ? { objectId: project.objects.find((object: any) => object.kind === 'humanoid').id } : {},
        { id: `style-${type}`, position: { x: 40 + (index % 4) * 480, y: 48 + Math.floor(index / 4) * 760 } })) };
      workflow = connectWorkflow(workflow, { fromNodeId: 'style-scene', fromPortId: 'scene', toNodeId: 'style-reference-render', toPortId: 'scene' });
      return { ...project, workflow };
    });
  });
  const cards = panel.locator('.workflow-canvas-card');
  await expect(cards).toHaveCount(12);
  const styles = await cards.evaluateAll(elements => elements.map(element => {
    const card = getComputedStyle(element), title = getComputedStyle(element.querySelector('.workflow-canvas-node-heading strong')!);
    return { width: card.width, borders: [card.borderTopWidth, card.borderRightWidth, card.borderBottomWidth, card.borderLeftWidth], shadow: card.boxShadow, font: title.fontFamily, titleSize: title.fontSize };
  }));
  for (const style of styles) {
    expect(style.width).toBe('420px');
    expect(style.borders).toEqual(['1px', '1px', '1px', '1px']);
    expect(style.shadow).not.toBe('none');
    expect(style.shadow).not.toContain('inset');
    expect(style.font).toContain('Manrope');
    expect(style.titleSize).toBe('14px');
  }

  const object = panel.locator('.workflow-type-object');
  const settings = object.locator('details.workflow-node-settings');
  await expect(settings).toHaveJSProperty('open', false);
  await expect(object.getByLabel('Object image provider')).not.toBeVisible();
  expect(await object.evaluate(element => {
    const preview = element.querySelector('.workflow-object-preview')!;
    const prompt = element.querySelector('.workflow-node-prompt')!;
    const actions = element.querySelector('.workflow-node-actions')!;
    const settings = element.querySelector('.workflow-node-settings')!;
    const precedes = (first: Element, second: Element) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { previewBeforePrompt: precedes(preview, prompt), promptBeforeActions: precedes(prompt, actions), actionsBeforeSettings: precedes(actions, settings) };
  })).toEqual({ previewBeforePrompt: true, promptBeforeActions: true, actionsBeforeSettings: true });

  const prompt = object.getByLabel('Object prompt', { exact: true });
  await prompt.fill('A simple low-poly tree with a wide canopy and a short trunk. '.repeat(40));
  const promptStyle = await prompt.evaluate(element => {
    const style = getComputedStyle(element), scrollbar = getComputedStyle(element, '::-webkit-scrollbar');
    return { font: style.fontFamily, size: style.fontSize, border: style.borderTopWidth, overflow: style.overflowY, scrolls: element.scrollHeight > element.clientHeight, themedScrollbar: style.scrollbarWidth === 'thin' || style.scrollbarColor !== 'auto' || (parseFloat(scrollbar.width) > 0 && parseFloat(scrollbar.width) <= 8) };
  });
  expect(promptStyle).toMatchObject({ font: expect.stringContaining('Manrope'), size: '12px', border: '0px', overflow: 'auto', scrolls: true, themedScrollbar: true });
  expect(await object.locator('.workflow-inline-controls').evaluate(element => ({ overflow: getComputedStyle(element).overflowY, scrolls: element.scrollHeight > element.clientHeight }))).toEqual({ overflow: 'visible', scrolls: false });
  const promptLabel = await object.locator('.workflow-node-prompt-heading').boundingBox();
  const optimize = await object.getByRole('button', { name: 'Optimize', exact: true }).boundingBox();
  expect(optimize!.y).toBeGreaterThanOrEqual(promptLabel!.y);
  expect(optimize!.y + optimize!.height).toBeLessThanOrEqual(promptLabel!.y + promptLabel!.height + 1);

  await setNodeSettings(object, true);
  await expect(object.getByLabel('Object image provider')).toBeVisible();
  await object.getByLabel('Object image provider').selectOption('flux');
  await setNodeSettings(object, false);
  await object.locator('.workflow-canvas-node-heading strong').click();
  await expect(object).toHaveClass(/selected/);
  expect(await object.evaluate(element => {
    const style = getComputedStyle(element);
    return { border: style.borderTopWidth, outline: style.outlineWidth, shadow: style.boxShadow };
  })).toMatchObject({ border: '1px', outline: '0px', shadow: expect.not.stringContaining('inset') });
  await page.screenshot({ path: info.outputPath('bordered-object-node.png'), fullPage: true });
});

test('saved generations keep recovery enabled while fields are locked and closed Settings unmounted', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', workflowPath = '/src/core/workflow.ts';
    const { studio } = await import(storePath), { createWorkflow, createWorkflowNode, beginWorkflowNode } = await import(workflowPath);
    studio.editWorkflowProject((project: any) => {
      let workflow = { ...createWorkflow('recovery-style-fixture'), nodes: [
        createWorkflowNode('object', { prompt: 'A low-poly tree' }, { id: 'recover-object', position: { x: 40, y: 80 } }),
        createWorkflowNode('ai-generation', { prompt: 'A gray city scene' }, { id: 'recover-video', position: { x: 520, y: 80 } }),
      ] };
      for (const [nodeId, kind] of [['recover-object', 'concept'], ['recover-video', 'generation']]) {
        workflow = beginWorkflowNode(workflow, nodeId, { jobId: `${nodeId}-job`, kind, configRevision: 1, inputRevisionIds: [], startedAt: new Date().toISOString() });
      }
      return { ...project, workflow };
    });
  });
  const object = panel.locator('.workflow-type-object'), video = panel.locator('.workflow-type-ai-generation');
  await expect(object.getByRole('button', { name: 'Resume saved request', exact: true })).toBeEnabled();
  await expect(video.getByRole('button', { name: 'Resume saved run', exact: true })).toBeEnabled();
  await expect(object.getByLabel('Object prompt', { exact: true })).toBeDisabled();
  await expect(video.getByLabel('Workflow video prompt', { exact: true })).toBeDisabled();
  await expect(object.getByLabel('Object image provider')).toHaveCount(0);
  await expect(video.getByLabel('Workflow video model')).toHaveCount(0);
  await setNodeSettings(object);
  await setNodeSettings(video);
  await expect(object.getByLabel('Object image provider')).toBeDisabled();
  await expect(video.getByLabel('Workflow video model')).toBeDisabled();
  await expect(object.getByRole('button', { name: 'Resume saved request', exact: true })).toBeEnabled();
  await expect(video.getByRole('button', { name: 'Resume saved run', exact: true })).toBeEnabled();
  await setNodeSettings(object, false);
  await setNodeSettings(video, false);
  await expect(object.locator('.workflow-node-settings-body')).toHaveCount(0);
  await expect(video.locator('.workflow-node-settings-body')).toHaveCount(0);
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
  await panel.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Scene', exact: true }).click();
  await panel.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Object', exact: true }).click();
  await expect(panel.locator('.workflow-type-object')).toBeVisible();
  await unchanged();
  await pane.click({ button: 'right', position: { x: 800, y: 160 } });
  await panel.getByRole('dialog', { name: 'Add workflow node' }).getByRole('button', { name: 'Output', exact: true }).click();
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
