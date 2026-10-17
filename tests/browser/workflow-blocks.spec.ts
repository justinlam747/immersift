import { expect, test, type Page } from '@playwright/test';

async function project(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return structuredClone((await import(path)).studio.get().project);
  });
}

async function completed(page: Page, id: string) {
  await expect.poll(async () => (await project(page)).workflow.nodes.find((node: { id: string }) => node.id === id)?.status,
    { timeout: 120000 }).toMatch(/^(completed|failed)$/);
  const node = (await project(page)).workflow.nodes.find((node: { id: string }) => node.id === id);
  expect(node.status, node.error?.message).toBe('completed');
  return node;
}

test('camera blocks import independently, render or generate, and join in a saved playback order', async ({ page }, info) => {
  test.setTimeout(180000);
  const errors: string[] = [], assemblies: string[][] = [], submissions: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/api/workflow/assemble')) assemblies.push(request.postDataJSON().assetIds);
    if (request.url().endsWith('/api/jobs')) submissions.push(request.postDataJSON().id);
  });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', clipsPath = '/src/core/clips.ts';
    const { studio } = await import(storePath), { makeProject, makeCamera, makeObject, CAMERA_ID, uid } = await import(projectPath), { insertClip } = await import(clipsPath);
    const box = makeObject('box'); box.position = [0, 0, 0];
    let scene = { ...makeProject(), camera: makeCamera(), cameraTakes: [], objects: [box] };
    const tracks = [{ objectId: CAMERA_ID, target: 'model', channel: 'position', keys: [
      { id: uid(), time: 0, value: [0, 1.4, 4], ease: 'linear' }, { id: uid(), time: 4, value: [1, 1.4, 3], ease: 'linear' },
    ] }];
    scene = insertClip(scene, { id: uid(), name: 'Detail push', kind: 'camera', source: 'edited', duration: 4, range: { start: 1, end: 2, duration: .5 }, tracks }, CAMERA_ID, 1);
    scene = insertClip(scene, { id: uid(), name: 'Wide orbit', kind: 'camera', source: 'edited', duration: 4, tracks }, CAMERA_ID, 2);
    studio.import(JSON.stringify(scene));
  });
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await panel.getByRole('button', { name: 'List', exact: true }).click();
  await panel.getByRole('button', { name: 'Import camera blocks', exact: true }).click();
  const picker = panel.getByRole('region', { name: 'Import camera blocks', exact: true });
  await expect(picker.getByRole('checkbox')).toHaveCount(2);
  await picker.getByRole('button', { name: 'Select all', exact: true }).click();
  await picker.getByRole('button', { name: 'Import 2 blocks', exact: true }).click();
  await expect(picker).toHaveCount(0);
  let state = await project(page);
  expect(state.cameraTakes.map((take: { duration: number }) => take.duration)).toEqual([.5, 4]);
  const render = state.workflow.nodes.find((node: { type: string; config: { duration: number } }) => node.type === 'reference-render' && node.config.duration === .5);
  const generation = state.workflow.nodes.find((node: { type: string }) => node.type === 'ai-generation');
  await expect(panel.getByLabel('Reference duration', { exact: true })).toHaveValue('0.5');
  await expect(panel.getByText('AI video generation needs a reference', { exact: false })).toBeVisible();
  await panel.getByRole('button', { name: 'Render reference', exact: true }).click();
  const rendered = await completed(page, render.id);
  const referenceId = rendered.revisions.at(-1).outputs.find((output: { type: string }) => output.type === 'reference-video').assetId;
  await expect(panel.getByRole('complementary', { name: 'Node settings', exact: true }).getByRole('link', { name: `Download ${render.label} MP4`, exact: true })).toBeVisible();
  expect(submissions).toEqual([]);
  await panel.getByRole('button', { name: `Edit ${generation.label}`, exact: true }).click();
  await panel.getByLabel('Workflow video prompt', { exact: true }).fill('Preserve the product and camera motion, warm studio light.');
  await panel.getByRole('button', { name: 'Generate video', exact: true }).click();
  const generated = await completed(page, generation.id);
  const generatedId = generated.revisions.at(-1).outputs.find((output: { type: string }) => output.type === 'generated-video').assetId;
  expect(submissions).toHaveLength(1);

  await panel.getByLabel('New workflow node', { exact: true }).selectOption('video-output');
  await panel.getByRole('button', { name: 'Add node', exact: true }).click();
  const detail = panel.getByRole('complementary', { name: 'Node settings', exact: true });
  for (const id of [render.id, generation.id]) {
    await detail.getByLabel('Connect workflow input', { exact: true }).selectOption(`${id}/video/clips`);
    await detail.getByRole('button', { name: 'Connect input', exact: true }).click();
  }
  await expect(detail.getByRole('list', { name: 'Output clip order' }).locator('li')).toHaveText([
    render.label, generation.label,
  ]);
  await detail.getByRole('button', { name: `Move ${generation.label} earlier`, exact: true }).click();
  await expect(detail.getByRole('list', { name: 'Output clip order' }).locator('li')).toHaveText([
    generation.label, render.label,
  ]);
  const output = (await project(page)).workflow.nodes.find((node: { type: string }) => node.type === 'video-output');
  await detail.getByRole('button', { name: 'Join videos', exact: true }).click();
  const joined = await completed(page, output.id);
  expect(assemblies).toEqual([[generatedId, referenceId]]);
  expect(submissions).toHaveLength(1);
  const joinedVideo = detail.locator('.workflow-node-video');
  await expect(joinedVideo).toBeVisible();
  await expect.poll(() => joinedVideo.evaluate((video: HTMLVideoElement) => video.duration)).toBeCloseTo(4.5, 1);
  const downloadPromise = page.waitForEvent('download');
  await detail.getByRole('link', { name: 'Download Output MP4', exact: true }).click();
  expect((await downloadPromise).suggestedFilename()).toMatch(/output-.*\.mp4/);
  expect(joined.revisions).toHaveLength(1);
  await page.screenshot({ path: info.outputPath('camera-block-output.png'), fullPage: true });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  await panel.getByRole('button', { name: 'List', exact: true }).click();
  await panel.getByRole('button', { name: 'Edit Output', exact: true }).click();
  await expect(detail.getByRole('list', { name: 'Output clip order' }).locator('li')).toHaveText([generation.label, render.label]);
  await expect(detail.getByRole('link', { name: 'Download Output MP4', exact: true })).toBeVisible();
  state = await project(page);
  expect(state.workflow.nodes.find((node: { id: string }) => node.id === output.id).config.clipOrder).toEqual(output.config.clipOrder);
  expect(errors).toEqual([]);
});
