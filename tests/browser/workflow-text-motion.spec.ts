import { expect, test, type Page } from '@playwright/test';
import { nodeSettings, workflowMenu } from './workflowUi';

const optimizedPrompt = 'The supporting character steps forward, plants both feet, raises the right hand to wave twice, then returns to a relaxed standing pose.';
const refinement = { prompt: optimizedPrompt, intent: 'Preserve the requested action and make its timing explicit.', qualities: {
  camera: 'Full body visible', distortion: 'Natural joint motion', quality: 'Continuous motion', mood: 'Friendly', lighting: 'Unchanged', texture: 'Unchanged',
} };

async function openMotionNode(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeObject } = await import(projectPath);
    studio.openProject({ ...studio.get().project, objects: [
      { ...makeObject('humanoid'), id: 'motion-lead', name: 'Lead character' },
      { ...makeObject('humanoid'), id: 'motion-support', name: 'Supporting character', position: [2, 0, 0] },
      { ...makeObject('humanoid'), id: 'motion-hidden', name: 'Hidden character', hidden: true },
      { ...makeObject('box'), id: 'motion-prop', name: 'Prop' },
    ] });
  });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Motion');
  await menu.getByRole('button', { name: 'Text to Motion', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  return { panel, node: panel.locator('.workflow-type-text-to-motion') };
}

async function motionConfig(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return (await import(path)).studio.get().project.workflow.nodes.find((node: any) => node.type === 'text-to-motion').config;
  });
}

async function motionState(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts', state = (await import(path)).studio.get();
    const node = state.project.workflow.nodes.find((node: any) => node.type === 'text-to-motion');
    return { clips: state.project.clips ?? [], revisionIds: node.revisions.map((revision: any) => revision.id), status: node.status,
      activeRevisionId: node.activeRevisionId, preview: !!state.preview };
  });
}

test('Text to Motion exposes its prompt and character, optimizes for that character, and saves the settings', async ({ page }, info) => {
  const requests: any[] = [];
  await page.route('**/api/output-prompts', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: refinement });
  });
  const { panel, node } = await openMotionNode(page);
  const prompt = node.getByRole('textbox', { name: 'Motion prompt', exact: true });
  const character = node.getByRole('combobox', { name: 'Motion character', exact: true });
  const source = node.getByRole('combobox', { name: 'Motion source', exact: true });
  await expect(prompt).toBeVisible();
  await expect(source).toHaveValue('prepared-clips');
  await expect(node.getByRole('combobox', { name: 'Existing clip', exact: true })).toBeVisible();
  await expect(character.locator('option')).toHaveText(['Lead character', 'Supporting character']);
  await expect(character).toHaveValue('motion-lead');
  await character.selectOption('motion-support');
  await source.selectOption('fal-ai/hunyuan-motion');
  await prompt.fill('Step forward and wave');
  await nodeSettings(node);
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).fill('0.5');
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).press('Enter');
  await nodeSettings(node, false);
  await node.getByRole('button', { name: 'Optimize motion prompt', exact: true }).click();
  await expect(prompt).toHaveValue(optimizedPrompt);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ target: 'motion', prompt: 'Step forward and wave', motion: { objectId: 'motion-support', duration: .5 } });
  await expect(character).toHaveValue('motion-support');
  await expect(source).toHaveValue('fal-ai/hunyuan-motion');
  expect(await motionConfig(page)).toMatchObject({ prompt: optimizedPrompt, objectId: 'motion-support', duration: .5, model: 'fal-ai/hunyuan-motion' });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(prompt).toHaveValue(optimizedPrompt);
  await expect(character).toHaveValue('motion-support');
  await expect(source).toHaveValue('fal-ai/hunyuan-motion');
  await page.screenshot({ path: info.outputPath('text-to-motion-prompt-character.png') });
});

test('a late optimization response preserves a newer motion prompt and character selection', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/output-prompts', async route => {
    await held;
    await route.fulfill({ json: refinement });
  });
  const { node } = await openMotionNode(page);
  const prompt = node.getByRole('textbox', { name: 'Motion prompt', exact: true });
  await prompt.fill('Step forward and wave');
  const sent = page.waitForRequest(request => request.url().endsWith('/api/output-prompts') && request.method() === 'POST');
  await node.getByRole('button', { name: 'Optimize motion prompt', exact: true }).click();
  await sent;
  await expect(node.getByRole('button', { name: 'Prepare motion', exact: true })).toBeDisabled();
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', workflowPath = '/src/core/workflow.ts';
    const { studio } = await import(storePath), { updateWorkflowNode } = await import(workflowPath);
    studio.editWorkflowProject((project: any) => ({ ...project, workflow: updateWorkflowNode(project.workflow,
      project.workflow.nodes.find((node: any) => node.type === 'text-to-motion').id,
      { prompt: 'Keep my new spin and stop', objectId: 'motion-support', model: 'fal-ai/hunyuan-motion' }) }));
  });
  await expect(prompt).toHaveValue('Keep my new spin and stop');
  const completed = page.waitForResponse(response => response.url().endsWith('/api/output-prompts'));
  release();
  await completed;
  await expect(node.getByRole('button', { name: 'Prepare motion', exact: true })).toBeEnabled();
  await expect(prompt).toHaveValue('Keep my new spin and stop');
  await expect(node.getByRole('combobox', { name: 'Motion character', exact: true })).toHaveValue('motion-support');
  expect(await motionConfig(page)).toMatchObject({ prompt: 'Keep my new spin and stop', objectId: 'motion-support', model: 'fal-ai/hunyuan-motion' });
});

test('preparing motion applies it to the selected humanoid and Apply reuses it until settings change', async ({ page }, info) => {
  const motionRequests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/motion-jobs')) motionRequests.push(request.url()); });
  const { panel, node } = await openMotionNode(page);
  const prompt = node.getByRole('textbox', { name: 'Motion prompt', exact: true });
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await prompt.fill('Walk steadily forward');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  const prepared = await motionState(page);
  expect(prepared.clips).toHaveLength(1);
  expect(prepared.clips[0]).toMatchObject({ objectId: 'motion-support' });
  expect(prepared.clips[0].tracks.every((track: any) => track.objectId === 'motion-support')).toBe(true);
  expect(prepared.preview).toBe(false);
  expect(prepared.status).toBe('completed');
  await apply.click();
  await expect(apply).toBeEnabled();
  const reapplied = await motionState(page);
  expect(reapplied.clips).toHaveLength(1);
  expect(reapplied.clips[0].objectId).toBe('motion-support');
  expect(reapplied.revisionIds).toEqual(prepared.revisionIds);
  expect(reapplied.activeRevisionId).toBe(prepared.activeRevisionId);
  expect(motionRequests).toHaveLength(0);

  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(apply).toBeEnabled();
  expect((await motionState(page)).clips).toHaveLength(1);
  await page.screenshot({ path: info.outputPath('text-to-motion-applied.png') });

  await prompt.fill('Walk with a faster pace');
  const prepare = node.getByRole('button', { name: 'Prepare motion', exact: true });
  await expect(prepare).toBeEnabled();
  await expect(apply).toHaveCount(0);
  expect((await motionState(page)).clips).toHaveLength(1);
  await prepare.click();
  await expect(apply).toBeEnabled();
  const regenerated = await motionState(page);
  expect(regenerated.clips).toHaveLength(1);
  expect(regenerated.clips[0].objectId).toBe('motion-support');
  expect(regenerated.revisionIds.length).toBe(prepared.revisionIds.length + 1);
  expect(motionRequests).toHaveLength(0);
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('run');
  await expect(prepare).toBeEnabled();
});

test('failed motion generation does not apply a clip or offer Apply', async ({ page }) => {
  await page.route('**/api/motion-jobs/**', route => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No saved motion job.' } } }));
  await page.route('**/api/motion-jobs', route => route.fulfill({ json: { status: 'failed', error: 'Test motion generation failed.' } }));
  const { panel, node } = await openMotionNode(page);
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
  await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Step forward, then wave');
  const prepare = node.getByRole('button', { name: 'Prepare motion', exact: true });
  await prepare.click();
  await expect(panel.getByText('Test motion generation failed.', { exact: true }).first()).toBeVisible();
  await expect(prepare).toBeEnabled();
  await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toHaveCount(0);
  const failed = await motionState(page);
  expect(failed.clips).toHaveLength(0);
  expect(failed.revisionIds).toHaveLength(0);
  expect(failed.status).toBe('failed');
});

test('generated motion applies after completion and Apply does not generate it again', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requests: any[] = [];
  await page.route('**/api/motion-jobs/**', route => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No saved motion job.' } } }));
  const { node } = await openMotionNode(page);
  const animation = await page.evaluate(async () => { const path = '/src/core/preparedMotion.ts'; return (await import(path)).preparedMotion('walk', .5); });
  await page.route('**/api/motion-jobs', async route => {
    const input = route.request().postDataJSON(); requests.push(input);
    await held;
    await route.fulfill({ json: { ...input, projectId: input.project.id, status: 'completed', animation } });
  });
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
  await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Step forward, then wave');
  await nodeSettings(node);
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).fill('0.5');
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).press('Enter');
  await nodeSettings(node, false);
  const submitted = page.waitForRequest(request => request.url().endsWith('/api/motion-jobs') && request.method() === 'POST');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  await submitted;
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toHaveCount(0);
  expect((await motionState(page)).clips).toHaveLength(0);
  release();
  await expect(apply).toBeEnabled();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ objectId: 'motion-support', prompt: 'Step forward, then wave', duration: .5 });
  const applied = await motionState(page);
  expect(applied.clips).toHaveLength(1);
  expect(applied.clips[0]).toMatchObject({ objectId: 'motion-support', duration: .5 });
  await apply.click();
  await expect(apply).toBeEnabled();
  const reapplied = await motionState(page);
  expect(reapplied.clips).toHaveLength(1);
  expect(reapplied.revisionIds).toEqual(applied.revisionIds);
  expect(requests).toHaveLength(1);
});

test('a completed motion waits for explicit Apply after the playhead changes to another shot', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let submissions = 0;
  await page.route('**/api/motion-jobs/**', route => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No saved motion job.' } } }));
  const { panel, node } = await openMotionNode(page);
  const animation = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts', motionPath = '/src/core/preparedMotion.ts';
    const { studio } = await import(storePath), { appendShot } = await import(shotsPath);
    studio.editShots((project: any) => appendShot(project));
    return (await import(motionPath)).preparedMotion('walk', .5);
  });
  await page.route('**/api/motion-jobs', async route => {
    const input = route.request().postDataJSON(); submissions++;
    await held;
    await route.fulfill({ json: { ...input, projectId: input.project.id, status: 'completed', animation } });
  });
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
  await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Walk steadily');
  const submitted = page.waitForRequest(request => request.url().endsWith('/api/motion-jobs') && request.method() === 'POST');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  await submitted;
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.seek(studio.get().project.shots[0].duration + .25);
  });
  release();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  await expect(panel.getByText('The scene or motion settings changed. Prepare the current motion before applying it.', { exact: true })).toBeVisible();
  const shotClips = () => page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return (await import(path)).studio.get().project.shots.map((shot: any) => shot.composition.clips ?? []);
  });
  expect(await shotClips()).toEqual([[], []]);
  const ready = await motionState(page);
  await apply.click();
  await expect(apply).toBeEnabled();
  const applied = await shotClips();
  expect(applied[0]).toHaveLength(0);
  expect(applied[1]).toHaveLength(1);
  expect(applied[1][0].objectId).toBe('motion-support');
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
  expect(submissions).toBe(1);
});

for (const problem of ['missing actor', 'source duration limit'] as const) {
  test(`motion preparation validates the active shot's ${problem} before generation`, async ({ page }) => {
    const motionRequests: string[] = [];
    page.on('request', request => { if (request.url().includes('/api/motion-jobs')) motionRequests.push(request.url()); });
    const { panel, node } = await openMotionNode(page);
    await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
    await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
    await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Walk steadily');
    await nodeSettings(node);
    await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).fill('10');
    await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).press('Enter');
    await nodeSettings(node, false);
    await page.evaluate(async (problem) => {
      const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts';
      const { studio } = await import(storePath), { createShotSequence, trimShot } = await import(shotsPath);
      studio.editShots((project: any) => {
        const sequence = createShotSequence(problem === 'source duration limit' ? { ...project, duration: 60 } : project);
        if (problem === 'source duration limit') return trimShot(sequence, sequence.shots[0].id, 55, 60);
        const shot = sequence.shots[0];
        return { ...sequence, shots: [{ ...shot, composition: { ...shot.composition, objects: shot.composition.objects.filter((object: any) => object.id !== 'motion-support') } }] };
      });
    }, problem);
    const prepare = node.getByRole('button', { name: 'Prepare motion', exact: true });
    await prepare.click();
    const error = problem === 'missing actor' ? 'Choose an available humanoid in the current shot before preparing motion.' : 'This shot supports 60 seconds of source motion. Shorten the motion or choose an earlier source window.';
    await expect(panel.getByText(error, { exact: true })).toBeVisible();
    await expect(prepare).toBeEnabled();
    await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toHaveCount(0);
    expect(motionRequests).toHaveLength(0);
    const unchanged = await motionState(page);
    expect(unchanged.clips).toHaveLength(0);
    expect(unchanged.revisionIds).toHaveLength(0);
    const clips = await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.shots.flatMap((shot: any) => shot.composition.clips ?? []); });
    expect(clips).toHaveLength(0);
  });
}
