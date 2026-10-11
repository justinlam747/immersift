import { expect, test, type Page } from '@playwright/test';
import { loadSampleScene, sampleAnimation, sampleScene } from './helpers/animation';

async function ready(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
}
async function state(page: Page) { return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); }); }
async function loadSequence(page: Page) {
  await ready(page); await loadSampleScene(page);
  await expect(page.getByRole('region', { name: 'Animation blocks timeline' })).toBeVisible();
  await expect(page.getByLabel('Camera frame', { exact: true })).toBeVisible();
}
async function openOutput(page: Page) {
  const output = page.getByRole('button', { name: 'Output', exact: true });
  if (!await output.isVisible()) await page.getByRole('button', { name: 'Scene menu' }).click();
  await output.click();
}
test('removes the retired library cache and controls while preserving the saved scene', async ({ page }) => {
  await page.addInitScript(project => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composition-animation-library-v1', '[{"id":"old-animation"}]');
      localStorage.setItem('take-one-scene-v1', JSON.stringify(project));
      localStorage.setItem('unrelated-setting', 'keep');
      sessionStorage.setItem('seeded', 'true');
    }
  }, sampleScene);
  await ready(page);
  expect((await state(page)).project).toEqual(sampleScene);
  await expect(page.getByRole('button', { name: 'Animations', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cache selected animation' })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('composition-animation-library-v1'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('unrelated-setting'))).toBe('keep');
  await page.reload();
  expect((await state(page)).project).toEqual(sampleScene);
  expect(await page.evaluate(() => localStorage.getItem('composition-animation-library-v1'))).toBeNull();
});

test('a generated animation payload drops into a fresh timeline without a library cache', async ({ page }) => {
  await ready(page);
  const target = page.getByLabel('Mannequin animation track', { exact: true }), bounds = (await target.boundingBox())!;
  const dataTransfer = await page.evaluateHandle(asset => {
    const data = new DataTransfer(); data.setData('application/x-composition-animation', JSON.stringify(asset)); return data;
  }, sampleAnimation);
  await target.dispatchEvent('drop', { dataTransfer, clientX: bounds.x + bounds.width * .1 });
  expect((await state(page)).project.clips).toHaveLength(1);
  expect((await state(page)).project.clips[0].start).toBeCloseTo(.5, 1);
  expect(await page.evaluate(() => localStorage.getItem('composition-animation-library-v1'))).toBeNull();
  await dataTransfer.dispose();
});

test('saved animation sequence supports playback, block stretch, move and split with undo and persistence', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await loadSequence(page);
  expect((await state(page)).project.clips).toHaveLength(3);
  expect((await state(page)).project.clips.every((clip: { source: string }) => clip.source === 'ai')).toBe(true);
  await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(.2);
  await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
  const before = (await state(page)).project;
  const rail = (await page.getByLabel('Mannequin animation track', { exact: true }).boundingBox())!;
  const edge = (await page.getByRole('button', { name: 'Resize end of Jump and land' }).boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2); await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - rail.width / 10, edge.y + edge.height / 2, { steps: 6 }); await page.mouse.up();
  let project = (await state(page)).project;
  expect(project.clips[2].duration).toBeCloseTo(4.5, 1); expect(project.clips[2].tracks).toEqual(before.clips[2].tracks);
  await page.getByRole('button', { name: 'Scene menu' }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); expect((await state(page)).project.clips[2].duration).toBe(5.5);
  await page.getByRole('button', { name: 'Scene menu' }).click();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  const block = page.getByRole('button', { name: 'Jump and land animation block', exact: true });
  const bounds = (await block.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + rail.width / 20, bounds.y + bounds.height / 2, { steps: 6 }); await page.mouse.up();
  expect((await state(page)).project.clips[2].start).toBeCloseTo(4, 1);
  await page.getByRole('slider', { name: 'Timeline playhead' }).fill('6');
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  project = (await state(page)).project; expect(project.clips).toHaveLength(4);
  expect(project.clips[2].sourceEnd).toBe(project.clips[3].sourceStart);
  await page.waitForTimeout(450); await page.reload();
  expect((await state(page)).project).toEqual(project);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await page.getByRole('slider', { name: 'Timeline playhead' }).fill('5');
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  await page.screenshot({ path: 'test-results-blocks/sequence-desktop.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('double-click opens independent keys and velocity edits persist in the scene', async ({ page }) => {
  await loadSequence(page);
  await page.getByRole('button', { name: 'Drop to floor animation block', exact: true }).dblclick();
  await expect(page.getByRole('region', { name: 'Drop to floor keyframes', exact: true })).toBeVisible();
  const key = page.getByRole('button', { name: 'Position key at 0.70 seconds', exact: true });
  const keyId = (await state(page)).project.clips[0].tracks[0].keys.find((value: { time: number }) => Math.abs(value.time - .7) < .0001).id;
  await key.press('Enter');
  await key.press('ArrowRight'); expect((await state(page)).project.clips[0].tracks[0].keys.find((value: { id: string }) => value.id === keyId).time).toBeCloseTo(22 / 30);
  await page.getByLabel('Timeline mode', { exact: true }).selectOption('velocity');
  await page.getByRole('button', { name: 'Add velocity key', exact: true }).click();
  await page.getByLabel('Velocity key speed', { exact: true }).fill('1.75');
  await page.getByLabel('Velocity key speed', { exact: true }).press('Enter');
  const velocityKeys = (await state(page)).project.clips[0].velocityKeys;
  expect(velocityKeys[0].speed).toBe(1.75);
  await page.getByRole('button', { name: 'All blocks', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('take-one-scene-v1')!).clips[0].velocityKeys)).toEqual(velocityKeys);
  await page.reload();
  expect((await state(page)).project.clips[0].velocityKeys).toEqual(velocityKeys);
});

test('mobile block timeline fits and exposes internal keys by button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await loadSequence(page);
  await page.getByRole('button', { name: 'Turn animation block', exact: true }).click();
  await page.getByRole('button', { name: 'Edit keyframes', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Turn keyframes', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results-blocks/sequence-mobile.png', fullPage: true });
});

test('the saved AI sequence exports a real guide video and renders its three actions', async ({ page }) => {
  test.setTimeout(120000); await loadSequence(page);
  for (const [name, time] of [['drop', '0.7'], ['turn', '3'], ['jump', '5'], ['land', '9']] as const) {
    await page.getByRole('slider', { name: 'Timeline playhead' }).fill(time);
    await page.waitForTimeout(100);
    await page.getByRole('region', { name: 'Scene editor', exact: true }).screenshot({ path: `test-results-blocks/sequence-${name}.png` });
  }
  await openOutput(page);

  await page.locator('.output-baseline-disclosure > summary').click();
  await page.getByRole('button', { name: 'Prepare motion guide', exact: true }).click();
  await expect(page.getByText('Motion guide ready. Reused until your scene changes.')).toBeVisible({ timeout: 90000 });
  const project = (await state(page)).project;
  const asset = await (await page.request.get(`/api/assets/${project.generation.guideAssetId}`)).json();
  expect(asset.width).toBe(1280); expect(asset.height).toBe(720); expect(asset.duration).toBeCloseTo(10, 1);
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByText('Scene camera · Includes camera motion', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Download composition MP4', exact: true })).toHaveCount(0);
});
