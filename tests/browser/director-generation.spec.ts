import { expect, test, type Page } from '@playwright/test';
import type { Project } from '../../src/core/project';

async function scene(page: Page) { return page.evaluate<Project>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; }); }
async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message director' }).fill(text);
  await page.getByRole('button', { name: 'Send to director' }).click();
}

test('Director generates real model assets and edits the imported rig with undo, playback and saved-scene persistence', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const original = await scene(page);
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await ask(page, 'Generate a detailed helmet and a rigged astronaut, then pose the astronaut');
  const proposal = page.getByRole('region', { name: 'Director proposal' });
  await expect(proposal).toContainText('Tripo/Meshy');
  await expect(proposal.getByRole('button', { name: 'Preview', exact: true })).toHaveCount(0);
  expect((await scene(page)).objects).toEqual(original.objects);
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible({ timeout: 30000 });
  const generated = await scene(page), actor = generated.objects.find(object => object.id === 'director-actor')!;
  expect(generated.objects).toHaveLength(3);
  expect(actor.modelAssetId).toBeTruthy(); expect(generated.objects.find(object => object.id === 'director-helmet')!.modelAssetId).toBeTruthy();
  expect(generated.clips![0].objectId).toBe(actor.id); expect(generated.objects[0]).toEqual(original.objects[0]);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().objectId; })).toBe(actor.id);
  await expect.poll(() => page.evaluate(async () => {
    try { const path = '/src/scene/directorCapture.ts'; return (await import(path)).captureDirectorFrame().image.startsWith('data:image/jpeg'); } catch { return false; }
  })).toBe(true);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await page.getByLabel('Timeline playhead', { exact: true }).fill('1');
  await page.screenshot({ path: testInfo.outputPath('generated-rig.png'), fullPage: true });
  await ask(page, 'Move the generated astronaut to the left and lower its arm');
  await expect(proposal).toContainText('replace its arm motion');
  await proposal.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText('Suggestion preview · not applied')).toBeVisible();
  expect((await scene(page)).objects.find(object => object.id === actor.id)!.position).toEqual([1.5, 0, 0]);
  await proposal.getByRole('button', { name: 'End preview' }).click();
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  const edited = await scene(page), editedActor = edited.objects.find(object => object.id === actor.id)!;
  expect(editedActor).toMatchObject({ modelAssetId: actor.modelAssetId, position: [-2, 0, 0], rotation: [0, 30, 0], scale: [1.1, 1.1, 1.1] });
  expect(edited.clips![0].name).toBe('Lower left arm'); expect(edited.objects[0]).toEqual(original.objects[0]);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await scene(page)).objects).toEqual(generated.objects);
  await page.getByRole('button', { name: 'Director', exact: true }).focus(); await page.keyboard.press('Control+Shift+Z');
  expect((await scene(page)).objects).toEqual(edited.objects);
  await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().time; })).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
  await ask(page, 'Bend the generated astronaut right elbow at one second');
  await expect(proposal).toContainText('keeping the rest of the take');
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  const posed = await scene(page);
  expect(posed.clips![0].id).toBe(edited.clips![0].id);
  expect(posed.clips![0].tracks.find(track => track.target === 'forearm.R')!.keys[0].value).toEqual([-60, 0, 0]);
  expect(posed.clips![0].tracks.find(track => track.target === 'arm.L')).toEqual(edited.clips![0].tracks[0]);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saving project' })).toHaveCount(0);
  await page.reload(); await expect.poll(async () => (await scene(page)).objects.find(object => object.id === actor.id)?.modelAssetId).toBe(actor.modelAssetId);
  expect((await scene(page)).clips![0].name).toBe('Lower left arm'); expect(errors).toEqual([]);
});
