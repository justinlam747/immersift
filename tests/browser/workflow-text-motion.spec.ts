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

async function respondToMotionReplacement(page: Page, action: () => Promise<void>, accept = true) {
  await action();
  const confirmation = page.getByRole('alertdialog', { name: 'Replace current motion?', exact: true });
  await expect(confirmation).toBeVisible();
  const message = await confirmation.innerText();
  await confirmation.getByRole('button', { name: accept ? 'Replace motion' : 'Cancel', exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  return message;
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
  await respondToMotionReplacement(page, () => apply.click());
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
  await respondToMotionReplacement(page, () => prepare.click());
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
  await respondToMotionReplacement(page, () => apply.click());
  await expect(apply).toBeEnabled();
  const reapplied = await motionState(page);
  expect(reapplied.clips).toHaveLength(1);
  expect(reapplied.revisionIds).toEqual(applied.revisionIds);
  expect(requests).toHaveLength(1);
});

test('motion applies across split shots after the playhead changes, preserving cuts and continuous source timing', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let submissions = 0;
  await page.route('**/api/motion-jobs/**', route => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No saved motion job.' } } }));
  const { node } = await openMotionNode(page);
  const before = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts', motionPath = '/src/core/preparedMotion.ts';
    const { studio } = await import(storePath), { createShotSequence, splitShot } = await import(shotsPath);
    studio.editShots((project: any) => {
      const sequence = createShotSequence(project), split = splitShot(sequence, sequence.shots[0].id, 2);
      return { ...split, shots: split.shots.map((shot: any, index: number) => ({ ...shot, composition: {
        ...shot.composition, camera: { ...shot.composition.camera, position: [index * 4, 3, 8] },
      } })) };
    });
    return { animation: (await import(motionPath)).preparedMotion('walk', 5),
      shots: studio.projectDocument().shots.map(({ composition, ...shot }: any) => ({ ...shot, camera: composition.camera })) };
  });
  await page.route('**/api/motion-jobs', async route => {
    const input = route.request().postDataJSON(); submissions++;
    await held;
    await route.fulfill({ json: { ...input, projectId: input.project.id, status: 'completed', animation: before.animation } });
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
  const shotClips = () => page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return (await import(path)).studio.projectDocument().shots.map((shot: any) => shot.composition.clips ?? []);
  });
  const automatic = await shotClips();
  expect(automatic.map((clips: any[]) => clips.length)).toEqual([1, 1]);
  expect(automatic.every((clips: any[]) => clips[0].objectId === 'motion-support')).toBe(true);
  expect(automatic.map((clips: any[]) => clips[0].start)).toEqual(before.shots.map((shot: any) => shot.sourceStart));
  const continuity = await page.evaluate(async (animation) => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', shotsPath = '/src/core/shots.ts';
    const { studio } = await import(storePath), { sampleHumanoidPose, sampleTrack } = await import(projectPath), { shotPlayback } = await import(shotsPath), project = studio.projectDocument();
    return [1.75, 2.25].map(time => {
      const playback = shotPlayback(project, time), pose = sampleHumanoidPose(playback.project, playback.time, 'motion-support');
      return animation.tracks.filter((track: any) => track.channel === 'rotation').every((track: any) =>
        pose[track.target].every((value: number, index: number) => Math.abs(value - sampleTrack(track, time, [0, 0, 0])[index]) < 1e-6));
    });
  }, before.animation);
  expect(continuity).toEqual([true, true]);
  const after = await page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return (await import(path)).studio.projectDocument().shots.map(({ composition, ...shot }: any) => ({ ...shot, camera: composition.camera }));
  });
  expect(after).toEqual(before.shots);
  const ready = await motionState(page);
  await respondToMotionReplacement(page, () => apply.click());
  await expect(apply).toBeEnabled();
  const applied = await shotClips();
  expect(applied[0]).toHaveLength(1);
  expect(applied[1]).toHaveLength(1);
  expect(applied[0][0].objectId).toBe('motion-support');
  expect(applied[1][0].objectId).toBe('motion-support');
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
  expect(submissions).toBe(1);
});

for (const context of ['actor in another shot', 'trimmed source near the duration limit'] as const) {
  test(`motion applies across shots with ${context}`, async ({ page }) => {
    let submissions = 0;
    await page.route('**/api/motion-jobs/**', route => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No saved motion job.' } } }));
    const { node } = await openMotionNode(page);
    const animation = await page.evaluate(async () => { const path = '/src/core/preparedMotion.ts'; return (await import(path)).preparedMotion('walk', 10); });
    await page.route('**/api/motion-jobs', async route => {
      const input = route.request().postDataJSON(); submissions++;
      await route.fulfill({ json: { ...input, projectId: input.project.id, status: 'completed', animation } });
    });
    await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
    await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
    await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Walk steadily');
    await nodeSettings(node);
    await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).fill('10');
    await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).press('Enter');
    await nodeSettings(node, false);
    const before = await page.evaluate(async (context) => {
      const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts';
      const { studio } = await import(storePath), { createShotSequence, appendShot, trimShot } = await import(shotsPath);
      studio.editShots((project: any) => {
        const sequence = createShotSequence(context === 'trimmed source near the duration limit' ? { ...project, duration: 60 } : project);
        if (context === 'trimmed source near the duration limit') return trimShot(sequence, sequence.shots[0].id, 55, 60);
        const appended = appendShot(sequence);
        return { ...appended, shots: appended.shots.map((shot: any, index: number) => index ? shot : { ...shot, composition: {
          ...shot.composition, objects: shot.composition.objects.filter((object: any) => object.id !== 'motion-support'),
        } }) };
      });
      return studio.projectDocument().shots.map(({ composition, ...shot }: any) => ({ ...shot, camera: composition.camera }));
    }, context);
    const prepare = node.getByRole('button', { name: 'Prepare motion', exact: true });
    await prepare.click();
    await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toBeEnabled();
    expect(submissions).toBe(1);
    const applied = await page.evaluate(async () => {
      const path = '/src/core/store.ts', project = (await import(path)).studio.projectDocument();
      return { counts: project.shots.map((shot: any) => (shot.composition.clips ?? []).length),
        starts: project.shots.flatMap((shot: any) => (shot.composition.clips ?? []).map((clip: any) => clip.start)),
        shots: project.shots.map(({ composition, ...shot }: any) => ({ ...shot, camera: composition.camera })) };
    });
    expect(applied.counts).toEqual(context === 'actor in another shot' ? [0, 1] : [1]);
    expect(applied.starts).toEqual([context === 'trimmed source near the duration limit' ? 55 : 0]);
    expect(applied.shots).toEqual(before);
  });
}

test('motion preparation rejects a character absent from every shot before generation', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/motion-jobs')) requests.push(request.url()); });
  const { panel, node } = await openMotionNode(page);
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
  await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Walk steadily');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts';
    const { studio } = await import(storePath), { createShotSequence } = await import(shotsPath);
    studio.editShots((project: any) => {
      const sequence = createShotSequence(project);
      return { ...sequence, shots: sequence.shots.map((shot: any) => ({ ...shot, composition: {
        ...shot.composition, objects: shot.composition.objects.filter((object: any) => object.id !== 'motion-support'),
      } })) };
    });
  });
  const prepare = node.getByRole('button', { name: 'Prepare motion', exact: true });
  await prepare.click();
  await expect(panel.getByText('Choose an available humanoid that appears in at least one shot before preparing motion.', { exact: true }).first()).toBeVisible();
  await expect(prepare).toBeEnabled();
  await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toHaveCount(0);
  expect(requests).toHaveLength(0);
  expect((await motionState(page)).revisionIds).toHaveLength(0);
});

test('applying within a precomp updates every shot atomically and persists after reload', async ({ page }) => {
  const { panel, node } = await openMotionNode(page);
  const opened = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts';
    const { studio } = await import(storePath), { createShotSequence, splitShot } = await import(shotsPath);
    studio.editShots((project: any) => { const sequence = createShotSequence(project); return splitShot(sequence, sequence.shots[0].id, 2); });
    const shotId = studio.get().project.shots[0].id;
    studio.openShot(shotId);
    return shotId;
  });
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  const snapshot = () => page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path), state = studio.get(), project = studio.projectDocument();
    return { editingShotId: state.editingShotId, shots: project.shots.map((shot: any) => (shot.composition.clips ?? []).length),
      rawClips: (project.clips ?? []).length, activeClips: (state.project.clips ?? []).length };
  });
  expect(await snapshot()).toEqual({ editingShotId: opened, shots: [1, 1], rawClips: 0, activeClips: 1 });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect(await snapshot()).toEqual({ editingShotId: opened, shots: [0, 0], rawClips: 0, activeClips: 0 });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.redo(); });
  expect(await snapshot()).toEqual({ editingShotId: opened, shots: [1, 1], rawClips: 0, activeClips: 1 });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(apply).toBeEnabled();
  expect(await snapshot()).toEqual({ editingShotId: null, shots: [1, 1], rawClips: 0, activeClips: 0 });
});

async function splitMotionShots(page: Page, openSecond = false) {
  return page.evaluate(async (openSecond) => {
    const storePath = '/src/core/store.ts', shotsPath = '/src/core/shots.ts';
    const { studio } = await import(storePath), { createShotSequence, splitShot } = await import(shotsPath);
    studio.editShots((project: any) => {
      const sequence = createShotSequence(project);
      return splitShot(sequence, sequence.shots[0].id, 2);
    });
    const shots = studio.projectDocument().shots.map(({ composition, ...shot }: any) => ({ ...shot, camera: composition.camera }));
    if (openSecond) studio.openShot(shots[1].id);
    return shots;
  }, openSecond);
}

async function motionShotState(page: Page) {
  return page.evaluate(async () => {
    const storePath = '/src/core/store.ts', { studio } = await import(storePath), document = studio.projectDocument();
    return {
      scope: studio.get().motionApplyScope,
      shots: document.shots.map(({ composition, ...shot }: any) => ({ ...shot, camera: composition.camera })),
      clips: document.shots.map((shot: any) => shot.composition.clips ?? []),
    };
  });
}

test('motion scope reuses a ready result, applies only the playhead shot, and persists independently of generation settings', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/motion-jobs')) requests.push(request.url()); });
  const { panel, node } = await openMotionNode(page);
  const scope = node.getByRole('combobox', { name: 'Motion application scope', exact: true });
  await expect(scope).toHaveValue('scene');
  await expect(scope.locator('option[value="shot"]')).toHaveAttribute('disabled', '');
  const cuts = await splitMotionShots(page);
  await expect(scope.locator('option[value="shot"]')).not.toHaveAttribute('disabled', '');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  const ready = await motionState(page), before = await motionShotState(page);
  expect(before.clips.map((clips: any[]) => clips.length)).toEqual([1, 1]);
  await scope.selectOption('shot');
  await expect(apply).toBeEnabled();
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.seek(2.25); });
  await expect(node.getByText(`This shot: ${cuts[1].name}.`, { exact: true })).toBeVisible();
  await respondToMotionReplacement(page, () => apply.click());
  await expect(apply).toBeEnabled();
  const applied = await motionShotState(page);
  expect(applied.scope).toBe('shot');
  expect(applied.shots).toEqual(cuts);
  expect(applied.clips[0]).toEqual(before.clips[0]);
  expect(applied.clips[1]).toHaveLength(1);
  expect(applied.clips[1][0].id).not.toBe(before.clips[1][0].id);
  expect(applied.clips[1][0].start).toBe(cuts[1].sourceStart);
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
  expect(requests).toHaveLength(0);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
  await page.reload();
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await expect(scope).toHaveValue('shot');
  await expect(apply).toBeEnabled();
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
});

test('This shot applies within the open precomp and leaves the other shot unchanged', async ({ page }, info) => {
  const { node } = await openMotionNode(page);
  const cuts = await splitMotionShots(page, true);
  const scope = node.getByRole('combobox', { name: 'Motion application scope', exact: true });
  await scope.selectOption('shot');
  await expect(node.getByText(`This shot: ${cuts[1].name}.`, { exact: true })).toBeVisible();
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toBeEnabled();
  const applied = await motionShotState(page);
  expect(applied.shots).toEqual(cuts);
  expect(applied.clips.map((clips: any[]) => clips.length)).toEqual([0, 1]);
  expect(applied.clips[1][0]).toMatchObject({ objectId: 'motion-support', start: cuts[1].sourceStart });
  await page.screenshot({ path: info.outputPath('text-to-motion-this-shot.png') });
});

test('changing the target shot during generation keeps the result ready without applying to the wrong shot', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let submissions = 0;
  await page.route('**/api/motion-jobs/**', route => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No saved motion job.' } } }));
  const { node } = await openMotionNode(page);
  const cuts = await splitMotionShots(page);
  const animation = await page.evaluate(async () => { const path = '/src/core/preparedMotion.ts'; return (await import(path)).preparedMotion('walk', 5); });
  await page.route('**/api/motion-jobs', async route => {
    const input = route.request().postDataJSON(); submissions++;
    await held;
    await route.fulfill({ json: { ...input, projectId: input.project.id, status: 'completed', animation } });
  });
  await node.getByRole('combobox', { name: 'Motion application scope', exact: true }).selectOption('shot');
  await node.getByRole('combobox', { name: 'Motion source', exact: true }).selectOption('fal-ai/hunyuan-motion');
  await node.getByRole('textbox', { name: 'Motion prompt', exact: true }).fill('Walk steadily');
  const submitted = page.waitForRequest(request => request.url().endsWith('/api/motion-jobs') && request.method() === 'POST');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  await submitted;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.seek(2.25); });
  release();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  const ready = await motionState(page), unapplied = await motionShotState(page);
  expect(unapplied.clips).toEqual([[], []]);
  expect(unapplied.shots).toEqual(cuts);
  await apply.click();
  await expect(apply).toBeEnabled();
  const applied = await motionShotState(page);
  expect(applied.clips.map((clips: any[]) => clips.length)).toEqual([0, 1]);
  expect(applied.shots).toEqual(cuts);
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
  expect(submissions).toBe(1);
});

test('the in-app replacement alert preserves prepared motion on Cancel, Escape, and close, while confirmed replacement can be undone', async ({ page }, info) => {
  const requests: string[] = [];
  const nativeDialogs: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/motion-jobs')) requests.push(request.url()); });
  page.on('dialog', async dialog => { nativeDialogs.push(dialog.message()); await dialog.dismiss(); });
  const { node } = await openMotionNode(page);
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('run');
  await nodeSettings(node);
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).fill('0.5');
  await node.getByRole('spinbutton', { name: 'Motion duration', exact: true }).press('Enter');
  await nodeSettings(node, false);
  const original = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', clipsPath = '/src/core/clips.ts', motionPath = '/src/core/preparedMotion.ts';
    const { studio } = await import(storePath), { insertClip } = await import(clipsPath), { preparedMotion } = await import(motionPath);
    studio.editWorkflowProject((project: any) => insertClip(insertClip(project, preparedMotion('walk', .5), 'motion-support', 0), preparedMotion('idle', .5), 'motion-lead', 0));
    return studio.get().project.clips;
  });
  const notice = page.getByRole('status', { name: 'Scene application notification', exact: true });
  const firstMessage = await respondToMotionReplacement(page, () => node.getByRole('button', { name: 'Prepare motion', exact: true }).click(), false);
  expect(firstMessage).toContain('across the whole scene');
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  const ready = await motionState(page);
  expect(ready.clips).toEqual(original);
  expect(ready.revisionIds).toHaveLength(1);
  expect(ready.status).toBe('completed');
  await expect(notice).toHaveCount(0);
  const preview = node.getByRole('region', { name: 'Motion preview', exact: true });
  await expect(preview.getByRole('button', { name: 'Pause motion preview', exact: true })).toBeEnabled();
  const document = () => page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.projectDocument(); });
  const preparedDocument = await document();

  await respondToMotionReplacement(page, () => apply.click(), false);
  await expect(apply).toBeEnabled();
  await expect(apply).toBeFocused();
  expect(await document()).toEqual(preparedDocument);
  await expect(notice).toHaveCount(0);
  const alert = page.getByRole('alertdialog', { name: 'Replace current motion?', exact: true });
  for (const dismiss of ['escape', 'close'] as const) {
    await apply.click();
    await expect(alert).toBeVisible();
    expect(await alert.evaluate(element => element.matches(':modal'))).toBe(true);
    await expect(alert.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Control+z');
    expect(await document()).toEqual(preparedDocument);
    if (dismiss === 'close') await page.screenshot({ path: info.outputPath('text-to-motion-replacement-alert.png') });
    if (dismiss === 'escape') await page.keyboard.press('Escape');
    else await alert.getByRole('button', { name: 'Close replacement alert', exact: true }).click();
    await expect(alert).toHaveCount(0);
    await expect(apply).toBeFocused();
    expect(await document()).toEqual(preparedDocument);
    await expect(notice).toHaveCount(0);
  }
  await respondToMotionReplacement(page, () => apply.click());
  await expect(notice).toBeVisible();
  const replaced = await motionState(page);
  expect(replaced.revisionIds).toEqual(ready.revisionIds);
  expect(replaced.clips.filter((clip: any) => clip.objectId === 'motion-lead')).toEqual(original.filter((clip: any) => clip.objectId === 'motion-lead'));
  expect(replaced.clips.find((clip: any) => clip.objectId === 'motion-support').id).not.toBe(original.find((clip: any) => clip.objectId === 'motion-support').id);
  await notice.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(notice).toHaveCount(0);
  expect(await motionState(page)).toEqual(ready);
  await expect(apply).toBeEnabled({ timeout: 15000 });
  expect(requests).toHaveLength(0);
  expect(nativeDialogs).toEqual([]);
});

test('replacement confirmation follows the selected character and shot scope', async ({ page }) => {
  const { node } = await openMotionNode(page);
  const cuts = await splitMotionShots(page);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', clipsPath = '/src/core/clips.ts', motionPath = '/src/core/preparedMotion.ts';
    const { studio } = await import(storePath), { insertClip } = await import(clipsPath), { preparedMotion } = await import(motionPath);
    studio.editShots((project: any) => ({ ...project, shots: project.shots.map((shot: any, index: number) => ({ ...shot,
      composition: insertClip(shot.composition, preparedMotion('idle', 5), index === 0 ? 'motion-lead' : 'motion-support', 0),
    })) }));
    studio.seek(2.25);
  });
  const original = await motionShotState(page);
  const scope = node.getByRole('combobox', { name: 'Motion application scope', exact: true });
  await scope.selectOption('shot');
  await expect(node.getByText(`This shot: ${cuts[1].name}.`, { exact: true })).toBeVisible();
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  const unexpected: string[] = [];
  const dismissUnexpected = async (dialog: import('@playwright/test').Dialog) => { unexpected.push(dialog.message()); await dialog.dismiss(); };
  page.on('dialog', dismissUnexpected);
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  page.off('dialog', dismissUnexpected);
  expect(unexpected).toEqual([]);
  const first = await motionShotState(page);
  expect(first.clips[0]).toEqual(original.clips[0]);
  expect(first.clips[1].filter((clip: any) => clip.objectId === 'motion-support')).toEqual(original.clips[1]);
  expect(first.clips[1].filter((clip: any) => clip.objectId === 'motion-lead')).toHaveLength(1);

  const shotMessage = await respondToMotionReplacement(page, () => apply.click());
  expect(shotMessage).toContain('in this shot');
  await expect(apply).toBeEnabled();
  expect((await motionShotState(page)).clips[0]).toEqual(original.clips[0]);
  await scope.selectOption('scene');
  const sceneMessage = await respondToMotionReplacement(page, () => apply.click());
  expect(sceneMessage).toContain('across the whole scene');
  await expect(apply).toBeEnabled();
  const replaced = await motionShotState(page);
  expect(replaced.clips[0][0].id).not.toBe(original.clips[0][0].id);
  expect(replaced.clips[1].filter((clip: any) => clip.objectId === 'motion-support')).toEqual(original.clips[1]);
});

test('the motion preview animates the selected humanoid locally and pauses without changing the scene timeline', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/motion-jobs')) requests.push(request.url()); });
  const { node } = await openMotionNode(page);
  await node.getByRole('combobox', { name: 'Motion character', exact: true }).selectOption('motion-support');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  await expect(node.getByRole('button', { name: 'Apply motion', exact: true })).toBeEnabled();
  const preview = node.getByRole('region', { name: 'Motion preview', exact: true });
  const canvas = preview.locator('canvas');
  const pause = preview.getByRole('button', { name: 'Pause motion preview', exact: true });
  const play = preview.getByRole('button', { name: 'Play motion preview', exact: true });
  const time = preview.getByLabel('Motion preview time', { exact: true });
  await expect(canvas).toBeVisible();
  await expect(pause).toBeEnabled();
  await pause.click();
  await expect(play).toBeEnabled();
  const scene = () => page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path), state = studio.get();
    return { project: studio.projectDocument(), time: state.time, playing: state.playing, preview: state.preview };
  });
  const original = await scene(), pausedTime = await time.innerText();
  const still = await canvas.screenshot();
  await play.click();
  await expect.poll(async () => parseFloat(await time.innerText())).toBeGreaterThan(parseFloat(pausedTime) + .25);
  await pause.click();
  await expect(play).toBeEnabled();
  const movedTime = await time.innerText();
  const moved = await canvas.screenshot({ path: info.outputPath('text-to-motion-animated-preview.png') });
  expect(moved.equals(still)).toBe(false);
  expect(movedTime).not.toBe(pausedTime);
  expect(await scene()).toEqual(original);
  await preview.getByRole('button', { name: 'Replay motion preview', exact: true }).click();
  await expect(pause).toBeEnabled();
  await expect.poll(async () => parseFloat(await time.innerText())).toBeLessThan(parseFloat(movedTime));
  await pause.click();
  const replayPausedTime = await time.innerText();
  await page.evaluate(() => new Promise<void>(resolve => {
    let frames = 0;
    const next = () => { if (++frames === 6) resolve(); else requestAnimationFrame(next); };
    requestAnimationFrame(next);
  }));
  await expect.poll(scene).toEqual(original);
  await expect(time).toHaveText(replayPausedTime);
  expect(requests).toEqual([]);
});

test('confirming an alert after its target shot changes preserves both shots for review', async ({ page }) => {
  const { panel, node } = await openMotionNode(page);
  await splitMotionShots(page);
  await node.getByRole('combobox', { name: 'Motion application scope', exact: true }).selectOption('shot');
  await node.getByRole('combobox', { name: 'Existing clip', exact: true }).selectOption('walk');
  await node.getByRole('button', { name: 'Prepare motion', exact: true }).click();
  const apply = node.getByRole('button', { name: 'Apply motion', exact: true });
  await expect(apply).toBeEnabled();
  const original = await motionShotState(page), ready = await motionState(page);
  await apply.click();
  const alert = page.getByRole('alertdialog', { name: 'Replace current motion?', exact: true });
  await expect(alert).toBeVisible();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.seek(2.25); });
  await alert.getByRole('button', { name: 'Replace motion', exact: true }).click();
  await expect(alert).toHaveCount(0);
  await expect(panel.getByText('The motion target changed. Apply the prepared motion to the intended shot.', { exact: true }).first()).toBeVisible();
  await expect(apply).toBeEnabled();
  expect(await motionShotState(page)).toEqual(original);
  expect((await motionState(page)).revisionIds).toEqual(ready.revisionIds);
});
