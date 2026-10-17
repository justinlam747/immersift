import { expect, test, type Page } from '@playwright/test';
import { panoramaPng } from '../fixtures/skybox';

async function viewportDraws(page: Page) {
  return page.evaluate(() => (window as unknown as { viewportDraws: number }).viewportDraws);
}

async function waitForIdle(page: Page) {
  await expect.poll(async () => {
    const before = await viewportDraws(page);
    await page.waitForTimeout(250);
    return await viewportDraws(page) - before;
  }).toBe(0);
}

test.beforeEach(async ({ page }) => {
  // Count actual GPU draw submissions without adding test-only application APIs.
  await page.addInitScript(() => {
    const counters = window as unknown as { viewportDraws: number };
    counters.viewportDraws = 0;
    for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      for (const name of ['drawArrays', 'drawElements'] as const) {
        const original = prototype[name];
        prototype[name] = function (...args: unknown[]) {
          if ((this.canvas as HTMLCanvasElement).getAttribute('aria-label') === 'Interactive 3D character viewport') counters.viewportDraws++;
          return (original as (...args: unknown[]) => void).apply(this, args);
        };
      }
    }
  });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => viewportDraws(page)).toBeGreaterThan(0);
  await waitForIdle(page);
});

test('settled scenes sleep, and edits, orbit damping, playback and resize wake them', async ({ page }) => {
  let before = await viewportDraws(page);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.setTransformValue([.5, 0, 0]); });
  await expect.poll(() => viewportDraws(page)).toBeGreaterThan(before);
  await waitForIdle(page);

  const canvas = page.getByLabel('Interactive 3D character viewport');
  const bounds = (await canvas.boundingBox())!;
  before = await viewportDraws(page);
  await page.mouse.move(bounds.x + bounds.width * .75, bounds.y + bounds.height * .4);
  await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width * .75 + 80, bounds.y + bounds.height * .4 + 40, { steps: 5 }); await page.mouse.up();
  await expect.poll(() => viewportDraws(page)).toBeGreaterThan(before);
  await waitForIdle(page);

  before = await viewportDraws(page);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ playing: true }); });
  await page.waitForTimeout(350);
  expect(await viewportDraws(page)).toBeGreaterThan(before + 30);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().time; })).toBeGreaterThan(.15);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ playing: false }); });
  await waitForIdle(page);

  before = await viewportDraws(page);
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect.poll(() => viewportDraws(page)).toBeGreaterThan(before);
  await waitForIdle(page);
});

test('camera piloting wakes a dormant view and export suspension resumes without a time jump', async ({ page }) => {
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  await waitForIdle(page);
  const before = await viewportDraws(page);
  const position = await page.evaluate(async () => {
    const path = '/src/core/store.ts', projectPath = '/src/core/project.ts', { studio } = await import(path), { sample, CAMERA_ID } = await import(projectPath);
    return sample(studio.get().project, 'model', 'position', studio.get().time, CAMERA_ID);
  });
  await page.getByLabel('Interactive 3D character viewport').focus();
  await page.keyboard.down('KeyW'); await page.waitForTimeout(200); await page.keyboard.up('KeyW');
  await expect.poll(() => viewportDraws(page)).toBeGreaterThan(before);
  expect(await page.evaluate(async () => {
    const path = '/src/core/store.ts', projectPath = '/src/core/project.ts', { studio } = await import(path), { sample, CAMERA_ID } = await import(projectPath);
    return sample(studio.get().project, 'model', 'position', studio.get().time, CAMERA_ID);
  })).not.toEqual(position);
  await waitForIdle(page);

  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ playing: true }); });
  await page.waitForTimeout(150);
  const stopped = await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.patch({ exporting: true }); return studio.get().time;
  });
  await page.waitForTimeout(300);
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().time; })).toBe(stopped);
  const pausedDraws = await viewportDraws(page);
  await page.waitForTimeout(150); expect(await viewportDraws(page)).toBe(pausedDraws);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ exporting: false }); });
  await expect.poll(() => viewportDraws(page)).toBeGreaterThan(pausedDraws);
  await page.waitForTimeout(100);
  const resumed = await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); const time = studio.get().time; studio.patch({ playing: false }); return time; });
  expect(resumed - stopped).toBeGreaterThan(0); expect(resumed - stopped).toBeLessThan(.25);
  await waitForIdle(page);
});

test('late texture and skybox loads wake a scene after it settles', async ({ page }) => {
  for (const asset of ['late-texture', 'late-sky']) {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/assets/${asset}/file`, async route => {
      await held; await route.fulfill({ contentType: 'image/png', body: panoramaPng() });
    });
    const requested = page.waitForRequest(`**/api/assets/${asset}/file`);
    await page.evaluate(async asset => {
      const path = '/src/core/store.ts', { studio } = await import(path);
      if (asset === 'late-texture') {
        studio.selectObject('humanoid'); studio.object({ appearance: { preset: 'mannequin', textureAssetId: asset } });
      } else {
        studio.patch({ project: { ...studio.get().project, skybox: { assetId: asset, name: 'Sky', rotation: 0, brightness: 1, lighting: true, showFloor: true } } });
      }
    }, asset);
    await requested;
    const status = page.locator(asset === 'late-texture' ? '.humanoid-status' : '.skybox-status:not(.humanoid-status)');
    await expect(status).toContainText('Loading');
    await waitForIdle(page);
    const before = await viewportDraws(page);
    release();
    await expect(status).toHaveCount(0);
    await expect.poll(() => viewportDraws(page)).toBeGreaterThan(before);
    await waitForIdle(page);
  }
});
