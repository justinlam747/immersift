import { expect, test, type Page } from '@playwright/test';
import type { EnvironmentJob } from '../../src/core/environment';
import type { DirectorExecution } from '../../src/core/director';
import type { Project } from '../../src/core/project';
import { panoramaPng } from '../fixtures/skybox';

async function scene(page: Page): Promise<Project> {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}
async function prepareWorkflow(page: Page) {
  // Existing scenarios use a fully wired scene; new canvas scenarios start blank.
  await expect(page.getByRole('main', { name: 'Scene Knowledge workspace' })).toBeVisible();
  await expect.poll(async () => !!(await scene(page)).sceneKnowledge).toBe(true);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', knowledgePath = '/src/core/sceneKnowledge.ts';
    const { studio } = await import(storePath), { sceneGraph } = await import(knowledgePath);
    const knowledge = studio.get().project.sceneKnowledge;
    studio.setSceneKnowledge({ ...knowledge, graph: sceneGraph({ ...knowledge, graph: undefined, brief: knowledge.brief || 'Fixture' }) });
  });
  await fitGraph(page);
}
async function openKnowledge(page: Page, prepared = true) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene Knowledge', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Scene Knowledge workspace' })).toBeVisible();
  if (prepared) await prepareWorkflow(page);
}
async function fitGraph(page: Page) {
  await page.getByRole('button', { name: 'Fit View', exact: true }).click();
}
async function uploadPhotos(page: Page, names: string[]) {
  await page.getByRole('button', { name: 'Add node', exact: false }).click();
  await page.getByLabel('Add scene photos or video', { exact: true }).first().setInputFiles(names.map((name, index) => ({ name, mimeType: 'image/png', buffer: panoramaPng(64 + index, 48) })));
  await expect(page.getByRole('status').filter({ hasText: 'References saved' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Image reference', exact: true })).toHaveCount(names.length);
  await prepareWorkflow(page);
  await fitGraph(page);
}

test('starts blank and adds searchable nodes with editable, persistent connectors', async ({ page }) => {
  await openKnowledge(page, false);
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  await expect(page.getByText('Add your first node', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Search nodes', exact: true }).fill('description');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Scene description', exact: true }).fill('The same red cup on the wooden café table.');
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Search nodes', exact: true }).fill('world labs');
  await page.keyboard.press('Enter');
  await fitGraph(page);
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeDisabled();
  const output = page.getByLabel('Scene description output', { exact: true });
  const input = page.getByLabel('World Labs request input', { exact: true });
  await output.dragTo(input);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(/The same red cup/);
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeEnabled();
  await page.reload();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(/The same red cup/);
  await page.locator('.react-flow__edge-interaction').click();
  await expect(page.locator('.react-flow__edge')).toHaveClass(/selected/);
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Remove Scene description', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  expect((await scene(page)).sceneKnowledge!.brief).toContain('same red cup');
  await page.getByRole('button', { name: 'Add node', exact: false }).click();
  await page.getByRole('textbox', { name: 'Search nodes', exact: true }).fill('description');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Scene description', exact: true })).toHaveValue(/same red cup/);
  expect((await scene(page)).sceneKnowledge!.graph!.edges).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Add node', exact: false }).click();
  await expect(page.getByRole('region', { name: 'Add a scene node', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('adds media without automatic wiring and routes only connected composition images', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openKnowledge(page, false);
  await page.getByRole('button', { name: 'Add node', exact: false }).click();
  await page.getByLabel('Add scene photos or video', { exact: true }).setInputFiles({ name: 'cup.png', mimeType: 'image/png', buffer: panoramaPng(64, 48) });
  await expect(page.getByRole('region', { name: 'Image reference', exact: true })).toBeVisible();
  expect((await scene(page)).sceneKnowledge!.graph!.edges).toEqual([]);
  for (const query of ['understanding', 'world labs']) {
    await page.keyboard.press('Control+k');
    await page.getByLabel('Search nodes', { exact: true }).fill(query);
    await page.keyboard.press('Enter');
  }
  await fitGraph(page);
  await expect(page.getByRole('button', { name: 'Analyze references', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeDisabled();
  await page.getByLabel('Image reference output', { exact: true }).dragTo(page.getByLabel('World Labs request input', { exact: true }));
  await expect(page.getByRole('img', { name: 'World Labs conditioning image 1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeEnabled();
  await page.getByLabel('Image reference output', { exact: true }).dragTo(page.getByLabel('Scene understanding input', { exact: true }));
  await expect(page.getByRole('button', { name: 'Analyze references', exact: true })).toBeEnabled();
  await page.getByLabel('Reference purpose for cup.png', { exact: true }).selectOption('product');
  await expect(page.getByRole('img', { name: 'World Labs conditioning image 1', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeDisabled();
  expect((await scene(page)).sceneKnowledge!.graph!.edges.map(edge => edge.target)).toEqual(['understanding']);
  expect(errors).toEqual([]);
});

test('optimizes the scene description without overwriting edits or starting a generation', async ({ page }) => {
  let calls = 0, generations = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const optimized = 'Preserve the ceramic cup and table composition in a warm café with soft window light.';
  await page.route('**/api/output-prompts', async route => {
    const input = route.request().postDataJSON();
    expect(input.target).toBe('scene'); expect(input.project.generation).toBeUndefined();
    calls++;
    if (calls === 1) await held;
    if (calls === 3) return route.fulfill({ status: 503, json: { error: { code: 'TEST_PROMPT_ERROR', message: 'Prompt service unavailable' } } });
    return route.fulfill({ json: { prompt: optimized, intent: 'Preserve the scene', qualities: { camera: '', distortion: '', quality: '', mood: 'Warm', lighting: 'Window light', texture: 'Ceramic' } } });
  });
  await page.route('**/api/environment-jobs', route => { generations++; return route.continue(); });
  await openKnowledge(page, false);
  for (const query of ['description', 'world labs']) {
    await page.keyboard.press('Control+k'); await page.getByLabel('Search nodes', { exact: true }).fill(query); await page.keyboard.press('Enter');
  }
  await fitGraph(page);
  const description = page.getByRole('region', { name: 'Scene description', exact: true });
  await expect(description.getByRole('button', { name: 'Optimize prompt', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Scene description', exact: true }).fill('cup in cafe');
  await page.getByLabel('Scene description output', { exact: true }).dragTo(page.getByLabel('World Labs request input', { exact: true }));
  await description.getByRole('button', { name: 'Optimize prompt', exact: true }).click();
  await expect(description.getByRole('button', { name: 'Optimizing prompt…', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Scene description', exact: true }).fill('My newer description');
  release();
  await expect(description.getByText(/Scene inputs changed during optimization/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Scene description', exact: true })).toHaveValue('My newer description');
  await description.getByRole('button', { name: 'Optimize prompt', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Scene description', exact: true })).toHaveValue(optimized);
  await expect(description.getByRole('button', { name: 'Optimize prompt', exact: true })).toBeEnabled();
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(new RegExp(optimized));
  await description.getByRole('button', { name: 'Optimize prompt', exact: true }).click();
  await expect(description.getByText('Prompt service unavailable', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Scene description', exact: true })).toHaveValue(optimized);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Scene description', exact: true })).toHaveValue(optimized);
  expect(calls).toBe(3); expect(generations).toBe(0);
});

test('switching workspaces preserves the camera, scene edits and saved knowledge draft', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.addBox(); studio.addCamera(); studio.patch({ time: 2.5, camera: 'shot' });
  });
  const before = await scene(page);
  await page.getByRole('button', { name: 'Scene Knowledge', exact: true }).click();
  await prepareWorkflow(page);
  await page.getByRole('textbox', { name: 'Scene description', exact: true }).fill('Keep the ceramic cup and the original table arrangement.');
  await page.getByLabel('Scene theme', { exact: true }).fill('A quiet, familiar café');
  await page.getByRole('button', { name: 'Scene Editor', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toBeVisible();
  const after = await scene(page);
  expect({ id: after.id, objects: after.objects, camera: after.camera, tracks: after.tracks }).toEqual({ id: before.id, objects: before.objects, camera: before.camera, tracks: before.tracks });
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().time; })).toBe(2.5);
  await page.getByRole('button', { name: 'Scene Knowledge', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Scene description', exact: true })).toHaveValue('Keep the ceramic cup and the original table arrangement.');
  await expect(page.getByLabel('Scene theme', { exact: true })).toHaveValue('A quiet, familiar café');
  expect((await scene(page)).camera).toEqual(before.camera);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('shows uploaded references and only submits composition views in the selected anchor order', async ({ page }) => {
  await openKnowledge(page);
  await uploadPhotos(page, ['room.png', 'reverse.png', 'product.png', 'mood.png']);
  const sources = (await scene(page)).sceneKnowledge!.sources;
  for (const source of sources) {
    const image = page.getByRole('img', { name: source.label, exact: true });
    await expect(image).toHaveAttribute('src', `/api/assets/${source.assetId}/file`);
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
  }
  await page.getByLabel('Reference purpose for product.png', { exact: true }).selectOption('product');
  await page.getByLabel('Reference purpose for mood.png', { exact: true }).selectOption('style');
  await page.getByLabel('Use reverse.png as composition anchor', { exact: true }).check();
  await page.getByRole('textbox', { name: 'Scene description', exact: true }).fill('Preserve the cup on the table near the window.');
  await page.getByLabel('Scene lighting', { exact: true }).fill('Soft morning light from the left');
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(/Lighting direction: Soft morning light from the left/);
  const requestNode = page.getByRole('region', { name: 'World Labs request', exact: true });
  await expect(requestNode.getByRole('img', { name: /^World Labs conditioning image / })).toHaveCount(2);
  await expect(requestNode.getByRole('img', { name: 'World Labs conditioning image 1', exact: true })).toHaveAttribute('src', `/api/assets/${sources[1].assetId}/file`);
  await expect(requestNode.getByRole('img', { name: 'World Labs conditioning image 2', exact: true })).toHaveAttribute('src', `/api/assets/${sources[0].assetId}/file`);
  await requestNode.getByText('Inspect provider request', { exact: true }).click();
  const providerRequest = JSON.parse(await requestNode.locator('pre').innerText());
  expect(providerRequest.world_prompt.type).toBe('multi-image');
  expect(providerRequest.world_prompt.multi_image_prompt.map((entry: { content: { assetId: string } }) => entry.content.assetId)).toEqual([sources[1].assetId, sources[0].assetId]);
  await page.getByLabel('World Labs final prompt', { exact: true }).fill('Keep this exact cup and furniture arrangement, with warm light.');
  await page.getByLabel('Scene theme', { exact: true }).fill('Evening café');
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue('Keep this exact cup and furniture arrangement, with warm light.');
  expect(JSON.parse(await requestNode.locator('pre').innerText()).world_prompt.text_prompt).toBe('Keep this exact cup and furniture arrangement, with warm light.');
  await page.reload();
  await expect(page.getByLabel('Reference purpose for product.png', { exact: true })).toHaveValue('product');
  await expect(page.getByLabel('Reference purpose for mood.png', { exact: true })).toHaveValue('style');
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue('Keep this exact cup and furniture arrangement, with warm light.');
  expect((await scene(page)).sceneKnowledge!.anchorSourceId).toBe(sources[1].id);
  await page.evaluate(async id => {
    const path = '/src/core/sceneKnowledgeSession.ts';
    (await import(path)).sceneKnowledgeSession.moveNode(`source-${id}`, { x: -350, y: 20 });
  }, sources[3].id);
  await fitGraph(page);
  await page.getByRole('button', { name: 'Remove mood.png', exact: true }).click();
  const remaining = (await scene(page)).sceneKnowledge!;
  expect(remaining.sources).toHaveLength(3);
  expect(remaining.layout).not.toHaveProperty(`source-${sources[3].id}`);
});

test('analysis exposes evidence and preserves corrected details when refreshed', async ({ page }) => {
  let analyzed = 0;
  await page.route('**/api/scene-knowledge/analyze', route => {
    const { knowledge } = route.request().postDataJSON(); analyzed++;
    return route.fulfill({ json: [{ id: `observed-${analyzed}`, text: analyzed === 1 ? 'The cup sits beside the window.' : 'The table is made of wood.', sourceIds: [knowledge.sources[0].id], certainty: 'observed', locked: false }, { id: `unknown-${analyzed}`, text: 'The back of the cup is not visible.', sourceIds: [knowledge.sources[0].id], certainty: 'unknown', locked: false }] });
  });
  await openKnowledge(page);
  await uploadPhotos(page, ['cup-scene.png']);
  await page.getByRole('button', { name: 'Analyze references', exact: true }).click();
  await expect(page.getByLabel('Scene detail 1', { exact: true })).toHaveValue('The cup sits beside the window.');
  await expect(page.getByLabel('Certainty for scene detail 2', { exact: true })).toHaveValue('unknown');
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(/Uncertain; do not invent: The back of the cup is not visible\./);
  await page.getByRole('region', { name: 'Scene understanding', exact: true }).getByText('1 supporting reference', { exact: true }).first().click();
  await expect(page.getByRole('region', { name: 'Scene understanding', exact: true }).getByRole('checkbox', { name: 'cup-scene.png', exact: true })).toBeChecked();
  await page.getByLabel('Scene detail 1', { exact: true }).fill('Preserve the cup to the right of the table centre.');
  await page.getByRole('button', { name: 'Analyze again', exact: true }).click();
  await expect(page.getByLabel('Scene detail 1', { exact: true })).toHaveValue('Preserve the cup to the right of the table centre.');
  await expect(page.getByLabel('Scene detail 2', { exact: true })).toHaveValue('The table is made of wood.');
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(/Preserve: Preserve the cup to the right of the table centre\./);
  const knowledge = (await scene(page)).sceneKnowledge!;
  expect(knowledge.facts[0]).toMatchObject({ locked: true, sourceIds: [knowledge.sources[0].id] });
  expect(analyzed).toBe(2);
});

test('generation keeps an immutable request through draft edits and reload, then opens the result in the editor', async ({ page }) => {
  let release!: () => void, savedJob: EnvironmentJob | undefined, submissions = 0, complete = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/environment-jobs', async route => {
    submissions++;
    const response = await route.fetch(); savedJob = await response.json();
    await held; await route.fulfill({ response });
  });
  await page.route('**/api/environment-jobs/*', route => !complete && savedJob ? route.fulfill({ json: savedJob }) : route.continue());
  await openKnowledge(page);
  await uploadPhotos(page, ['product-scene.png']);
  const original = await scene(page), source = original.sceneKnowledge!.sources[0];
  const prompt = 'Keep this product and table arrangement in soft daylight.';
  await page.getByLabel('World Labs final prompt', { exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Generate scene', exact: true }).click();
  await expect.poll(() => !!savedJob).toBe(true);
  await page.getByLabel('World Labs final prompt', { exact: true }).fill('A different draft for the next generation.');
  await page.getByLabel('Scene theme', { exact: true }).fill('Warm evening');
  release();
  await expect(page.getByRole('button', { name: 'Check generation progress', exact: true })).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue('A different draft for the next generation.');
  const recovered = (await scene(page)).sceneKnowledge!;
  expect(recovered.run!.request).toMatchObject({ prompt, sourceAssetIds: [source.assetId] });
  expect(recovered.run!.id).toBe(savedJob!.id);
  expect(recovered.look.theme).toBe('Warm evening');
  await page.getByText('Saved generation inputs', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Generated scene', exact: true }).locator('pre').first()).toHaveText(prompt);
  complete = true;
  await page.getByRole('button', { name: 'Check generation progress', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open in Scene Editor', exact: true })).toBeEnabled();
  const generated = await scene(page);
  expect(generated.environment!.provenance).toMatchObject({ prompt, sourceAssetIds: [source.assetId] });
  expect(generated.objects).toEqual(original.objects);
  expect(submissions).toBe(1);
  await page.evaluate(async () => { const path = '/src/core/sceneKnowledgeSession.ts'; (await import(path)).sceneKnowledgeSession.disconnect('request', 'world'); });
  await expect(page.getByRole('button', { name: 'Open in Scene Editor', exact: true })).toBeDisabled();
  await expect(page.getByText('Connect World Labs request to view its saved result.', { exact: true })).toBeVisible();
  expect((await scene(page)).sceneKnowledge!.run!.job!.environment!.assetId).toBe(generated.environment!.assetId);
  await page.evaluate(async () => { const path = '/src/core/sceneKnowledgeSession.ts'; (await import(path)).sceneKnowledgeSession.connect('request', 'world'); });
  await expect(page.getByRole('button', { name: 'Open in Scene Editor', exact: true })).toBeEnabled();
  await fitGraph(page);
  await page.getByRole('button', { name: 'Open in Scene Editor', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await scene(page)).environment!.assetId).toBe(generated.environment!.assetId);
  expect((await scene(page)).id).toBe(original.id);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  const undone = await scene(page);
  expect(undone.environment).toBeUndefined();
  expect(undone.sceneKnowledge!.run!.applied).toBe(false);
  expect(undone.sceneKnowledge!.run!.job!.environment!.assetId).toBe(generated.environment!.assetId);
  await page.getByRole('button', { name: 'Scene Knowledge', exact: true }).click();
  await page.getByRole('button', { name: 'Apply generated scene', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open in Scene Editor', exact: true })).toBeEnabled();
  expect((await scene(page)).environment!.assetId).toBe(generated.environment!.assetId);
  expect((await scene(page)).sceneKnowledge!.run!.applied).toBe(true);
  expect(submissions).toBe(1);
});

test('a save failure before submission keeps the request and recovers it once after reload', async ({ page }) => {
  const submissions: { id: string; projectId: string; prompt: string; sourceAssetIds: string[] }[] = [];
  await page.route('**/api/environment-jobs', route => { submissions.push(route.request().postDataJSON()); return route.continue(); });
  await openKnowledge(page);
  await uploadPhotos(page, ['composition.png']);
  const prompt = 'Preserve the same product, table and room composition.';
  await page.getByLabel('World Labs final prompt', { exact: true }).fill(prompt);
  let rejectSave = true;
  await page.route('**/api/projects/*', route => {
    if (route.request().method() === 'PUT' && rejectSave) {
      rejectSave = false;
      return route.fulfill({ status: 503, json: { error: { code: 'TEST_SAVE_FAILED', message: 'Test scene save failed' } } });
    }
    return route.continue();
  });
  await page.getByRole('button', { name: 'Generate scene', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Test scene save failed' })).toBeVisible();
  const pending = await scene(page), run = pending.sceneKnowledge!.run!;
  expect(run.request.prompt).toBe(prompt);
  expect(run.job).toBeUndefined();
  expect(submissions).toHaveLength(0);
  await page.reload();
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue(prompt);
  expect((await scene(page)).sceneKnowledge!.run!.id).toBe(run.id);
  await page.getByRole('button', { name: 'Check generation progress', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open in Scene Editor', exact: true })).toBeEnabled({ timeout: 15000 });
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({ id: run.id, projectId: pending.id, prompt, sourceAssetIds: run.request.sourceAssetIds });
  expect((await scene(page)).environment!.provenance.prompt).toBe(prompt);
});

test('Director captures and applies a scene from a fresh knowledge workspace and after returning to the editor', async ({ page }) => {
  const images: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/director/turns', route => {
    images.push(route.request().postDataJSON().image ?? '');
    return route.continue();
  });
  await page.goto('/#knowledge');
  await expect(page.getByRole('main', { name: 'Scene Knowledge workspace' })).toBeVisible();
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director', exact: true }).fill('Frame the character with the camera');
  await page.getByRole('button', { name: 'Send to director', exact: true }).click();
  await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
  await page.getByRole('button', { name: 'Scene Editor', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; const { studio } = await import(path), current = studio.get().project;
    studio.import(JSON.stringify({ ...current, camera: { ...current.camera, position: [2, 2, 5] } }));
  });
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director', exact: true }).fill('Frame the character with the camera');
  await page.getByRole('button', { name: 'Send to director', exact: true }).click();
  await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
  expect(images).toHaveLength(2);
  for (const image of images) expect(image).toMatch(/^data:image\/jpeg;base64,.{100,}/);
  expect(errors).toEqual([]);
});

test('shows the actual Director world request during generation while keeping the next draft editable', async ({ page }) => {
  let execution: DirectorExecution | undefined, complete = false;
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch(), result: DirectorExecution = await response.json();
    if (route.request().postDataJSON().decision === 'approve') {
      execution = { ...result, status: 'running' };
      await route.fulfill({ json: execution });
    } else await route.fulfill({ response });
  });
  await page.route('**/api/director/executions/*', route => complete ? route.continue() : route.fulfill({ json: execution }));
  await openKnowledge(page);
  await uploadPhotos(page, ['composition.png']);
  const source = (await scene(page)).sceneKnowledge!.sources[0];
  const draft = 'Preserve the original product and composition in warm light.';
  await page.getByLabel('World Labs final prompt', { exact: true }).fill(draft);
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByText('Options', { exact: true }).click();
  await expect(page.getByLabel('Director environment quality', { exact: true })).toHaveValue('standard');
  await expect(page.locator('.director-quality')).toContainText('$1.26');
  await page.getByLabel('Director environment quality', { exact: true }).selectOption('draft');
  await expect(page.getByLabel('World Labs quality', { exact: true })).toHaveValue('draft');
  await expect(page.locator('.director-quality')).toContainText('$0.18');
  await page.getByRole('textbox', { name: 'Message director', exact: true }).fill('A furnished workshop with an editable workbench');
  await page.getByRole('button', { name: 'Send to director', exact: true }).click();
  await expect.poll(() => execution?.status).toBe('running');
  const action = execution!.proposal.actions.find(action => action.kind === 'generate_environment')!;
  expect(action.quality).toBe('draft');
  const actualPrompt = page.getByRole('textbox', { name: 'Director World Labs prompt', exact: true });
  await expect(actualPrompt).toHaveValue(action.prompt);
  await expect(actualPrompt).toHaveAttribute('readonly', '');
  expect(action.sourceAssetIds).toEqual([source.assetId]);
  const actualRequest = page.getByRole('region', { name: 'Active Director World Labs request', exact: true });
  await expect(actualRequest.getByRole('img', { name: 'Director generation image 1', exact: true })).toHaveAttribute('src', `/api/assets/${source.assetId}/file`);
  await expect(page.getByRole('button', { name: 'Generate scene', exact: true })).toBeDisabled();
  await fitGraph(page);
  await actualRequest.getByText('Inspect Director provider request', { exact: true }).click();
  const providerRequest = JSON.parse(await actualRequest.locator('pre').innerText());
  expect(providerRequest.world_prompt).toMatchObject({ type: 'image', text_prompt: action.prompt, image_prompt: { assetId: source.assetId } });
  await page.getByLabel('World Labs final prompt', { exact: true }).fill('A revised next-generation draft.');
  await page.getByLabel('Scene theme', { exact: true }).fill('A warm evening café');
  await page.getByLabel('World Labs quality', { exact: true }).selectOption('standard');
  await expect(page.getByLabel('Director environment quality', { exact: true })).toHaveValue('standard');
  await page.getByRole('region', { name: 'Image reference', exact: true }).getByRole('checkbox', { name: 'Include this reference', exact: true }).uncheck();
  await expect(actualPrompt).toHaveValue(action.prompt);
  await expect(actualRequest.getByRole('img', { name: 'Director generation image 1', exact: true })).toHaveAttribute('src', `/api/assets/${source.assetId}/file`);
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue('A revised next-generation draft.');
  expect((await scene(page)).environment).toBeUndefined();
  complete = true;
  await expect.poll(async () => (await scene(page)).environment?.provenance.prompt, { timeout: 15000 }).toBe(action.prompt);
  const knowledge = (await scene(page)).sceneKnowledge!;
  expect(knowledge.promptOverride).toBe('A revised next-generation draft.');
  expect(knowledge.look.theme).toBe('A warm evening café');
  expect(knowledge.quality).toBe('standard');
  expect(knowledge.sources.find(value => value.id === source.id)!.enabled).toBe(false);
  const { kind: _kind, ...submitted } = action;
  expect(knowledge.run!.request).toEqual(submitted);
  expect(knowledge.run!.applied).toBe(true);
  await expect(page.getByLabel('World Labs final prompt', { exact: true })).toHaveValue('A revised next-generation draft.');
  await expect(page.getByLabel('Scene theme', { exact: true })).toHaveValue('A warm evening café');
  await expect(page.getByLabel('World Labs quality', { exact: true })).toHaveValue('standard');
});
