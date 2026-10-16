import { expect, test } from '@playwright/test';
import { CAMERA_ID, makeCamera, makeObject, makeProject, putKey } from '../../src/core/project';

for (const width of [1440, 390]) test(`manual and camera keyframes always return to blocks at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  const object = { ...makeObject('box'), name: 'Building in newyork city' };
  const project = putKey({ ...makeProject(), objects: [object], camera: makeCamera() }, 'model', 'position', 0, [0, 0, 0], 'smooth', undefined, object.id);
  await page.addInitScript(value => localStorage.setItem('take-one-scene-v1', JSON.stringify(value)), project);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  const back = page.getByRole('button', { name: 'All blocks', exact: true });
  await expect(back).toBeVisible();
  for (const mode of ['keys', 'value', 'velocity']) {
    await page.getByLabel('Timeline mode', { exact: true }).selectOption(mode);
    await back.click();
    await expect(page.getByRole('region', { name: 'Animation blocks timeline', exact: true })).toBeVisible();
    await page.getByRole('button', { name: object.name, exact: true }).click();
    await expect(page.getByLabel('Timeline mode', { exact: true })).toHaveValue('keys');
    await expect(page.getByRole('button', { name: 'Position key at 0.00 seconds', exact: true })).toBeVisible();
  }
  await page.getByLabel('Animated object', { exact: true }).selectOption(CAMERA_ID);
  await expect(page.getByRole('region', { name: 'Camera animation timeline', exact: true })).toBeVisible();
  await back.click();
  await expect(page.getByRole('region', { name: 'Animation blocks timeline', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Camera', exact: true }).click();
  await expect(back).toBeVisible();
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; })).toEqual(project);
});

for (const width of [1440, 390]) test(`long object names fit the keyframe ruler at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  const object = { ...makeObject('box'), name: 'Building in newyork city with a very long object name' };
  const project = putKey({ ...makeProject(), objects: [object], camera: makeCamera() }, 'model', 'position', 0, [0, 0, 0], 'smooth', undefined, object.id);
  await page.addInitScript(value => localStorage.setItem('take-one-scene-v1', JSON.stringify(value)), project);
  await page.goto('/#editor');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  for (const mode of ['keys', 'velocity']) {
    await page.getByLabel('Timeline mode', { exact: true }).selectOption(mode);
    const selector = page.getByLabel('Animated object', { exact: true });
    const bounds = (await selector.boundingBox())!, ruler = (await page.locator('.timeline-ruler').boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(ruler.y);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(ruler.y + ruler.height);
    expect(await selector.evaluate(element => getComputedStyle(element).whiteSpace)).toBe('nowrap');
    const label = (await selector.locator('button span').boundingBox())!;
    expect(bounds.x + bounds.width - label.x - label.width).toBeGreaterThanOrEqual(16);
    expect(label.height).toBeLessThanOrEqual(bounds.height);
    await expect(selector).toHaveAttribute('title', object.name);
    await selector.click();
    await expect(page.getByRole('option', { name: object.name, exact: true })).toBeVisible();
    await page.getByRole('option', { name: 'Camera', exact: true }).click();
    await expect(selector).toHaveValue(CAMERA_ID);
    await selector.selectOption(object.id);
  }
  await page.screenshot({ path: `test-results/timeline-long-name-${width}.png` });
});

for (const width of [1440, 390]) test(`timeline is collapsed by default and its visibility setting persists at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#editor');
  const timeline = page.locator('.timeline-panel');
  await expect(timeline).toBeVisible();
  await expect(timeline).toHaveClass(/is-collapsed/);
  await expect(page.getByRole('button', { name: 'Expand timeline', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await expect(timeline).not.toHaveClass(/is-collapsed/);
  const bounds = await timeline.boundingBox();
  expect(bounds!.y + bounds!.height).toBeCloseTo(900, 0);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  const setting = page.getByRole('button', { name: 'Show timeline', exact: true });
  await expect(setting).toHaveAttribute('aria-pressed', 'true');
  await setting.click();
  await expect(timeline).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.editor-main')).toBeVisible();
  await expect(timeline).toHaveCount(0);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await expect(setting).toHaveAttribute('aria-pressed', 'false');
  await setting.click();
  await expect(timeline).toBeVisible();
  await page.reload();
  await expect(timeline).toBeVisible();
  await expect(timeline).toHaveClass(/is-collapsed/);
});

for (const width of [1440, 390]) test(`camera view controls remain above the collapsed and expanded timeline at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#editor');
  const timeline = page.locator('.timeline-panel');
  const controls = page.locator('.camera-switch');
  await expect(timeline).toBeVisible();
  await expect(controls).toBeVisible();
  async function expectAbove() {
    const timelineBounds = await timeline.boundingBox();
    const controlsBounds = await controls.boundingBox();
    expect(controlsBounds!.y + controlsBounds!.height).toBeLessThan(timelineBounds!.y);
  }
  await expectAbove();
  await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await expectAbove();
  await page.getByRole('separator', { name: 'Resize timeline' }).press('ArrowUp');
  await expectAbove();
  await page.getByRole('button', { name: 'Minimize timeline', exact: true }).click();
  await expectAbove();
});

for (const width of [1440, 390]) test(`timeline overlays preserve scene framing when expanded, resized and hidden at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(project => localStorage.setItem('take-one-scene-v1', JSON.stringify(project)), { ...makeProject(), camera: makeCamera() });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const timeline = page.locator('.timeline-panel');
  async function geometry() {
    return page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const scene = document.querySelector('[aria-label="Scene editor"]')!;
      const canvas = scene.querySelector('canvas')!;
      const rect = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return { scene: rect(scene), canvas: rect(canvas), buffer: [canvas.width, canvas.height],
        views: rect(scene.querySelector('.composition-views')!), panes: [...scene.querySelectorAll('.composition-pane')].map(rect) };
    });
  }
  async function exerciseTimeline() {
    const before = await geometry();
    await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
    await expect.poll(geometry).toEqual(before);
    const handle = page.getByRole('separator', { name: 'Resize timeline', exact: true });
    await handle.press('End');
    await expect.poll(geometry).toEqual(before);
    await handle.press('Home');
    const startHeight = (await timeline.boundingBox())!.height, grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 100, { steps: 5 }); await page.mouse.up();
    expect((await timeline.boundingBox())!.height).toBeGreaterThan(startHeight + 80);
    await expect.poll(geometry).toEqual(before);
    await page.getByRole('button', { name: 'Minimize timeline', exact: true }).click();
    await expect.poll(geometry).toEqual(before);
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Show timeline', exact: true }).click();
    await expect(timeline).toHaveCount(0);
    await expect.poll(geometry).toEqual(before);
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Show timeline', exact: true }).click();
    await expect(timeline).toBeVisible();
    await expect.poll(geometry).toEqual(before);
    expect(before.views).toEqual(before.scene);
  }
  for (const view of ['editor', 'pov', `camera:${CAMERA_ID}`]) {
    await page.getByRole('combobox', { name: 'View 1 type', exact: true }).selectOption(view);
    await exerciseTimeline();
  }
  await page.getByRole('button', { name: 'Split view 1', exact: true }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('combobox', { name: 'View 1 type', exact: true }).selectOption('editor');
  await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('pov');
  await expect(page.locator('.composition-pane')).toHaveCount(2);
  await exerciseTimeline();
});
