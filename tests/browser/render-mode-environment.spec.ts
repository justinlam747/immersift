import { expect, test, type Page } from '@playwright/test';
import { splatFixture } from '../fixtures/environment';
import { modelFixture } from '../fixtures/model';

test.use({ deviceScaleFactor: 2 });

test.beforeEach(async ({ page }) => {
  // Count real viewport GPU submissions without introducing application test APIs.
  await page.addInitScript(() => {
    const target = window as unknown as { environmentViewportDraws: number };
    target.environmentViewportDraws = 0;
    for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      for (const name of ['drawArrays', 'drawElements'] as const) {
        const original = prototype[name];
        prototype[name] = function (...args: unknown[]) {
          if ((this.canvas as HTMLCanvasElement).getAttribute('aria-label') === 'Interactive 3D character viewport') target.environmentViewportDraws++;
          return (original as (...args: unknown[]) => void).apply(this, args);
        };
      }
    }
  });
  await page.route('**/api/assets/render-mode-splat/file', route => route.fulfill({ contentType: 'application/octet-stream', body: splatFixture() }));
  await page.route('**/api/assets/render-mode-collider/file', route => route.fulfill({ contentType: 'model/gltf-binary', body: modelFixture(false, [6, .1, 6]) }));
});

async function draws(page: Page) {
  return page.evaluate(() => (window as unknown as { environmentViewportDraws: number }).environmentViewportDraws);
}
async function pixelRatio(page: Page) {
  return page.getByLabel('Interactive 3D character viewport').evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.clientWidth);
}
async function idle(page: Page) {
  await expect.poll(async () => {
    const before = await draws(page);
    await page.waitForTimeout(250);
    return await draws(page) - before;
  }).toBe(0);
  const settled = await draws(page);
  await page.waitForTimeout(250);
  expect(await draws(page)).toBe(settled);
}
async function continuous(page: Page) {
  // Two separate observation windows exclude a single asynchronous load redraw.
  for (let window = 0; window < 2; window++) {
    await expect.poll(async () => {
      const before = await draws(page);
      await page.waitForTimeout(250);
      return await draws(page) - before;
    }).toBeGreaterThan(0);
  }
}
async function loadEnvironment(page: Page, collider: boolean) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => pixelRatio(page)).toBe(2);
  await page.evaluate(async collider => {
    const storePath = '/src/core/store.ts', environmentPath = '/src/core/environment.ts';
    const { studio } = await import(storePath), { environmentSchema } = await import(environmentPath);
    const environment = environmentSchema.parse({ assetId: 'render-mode-splat', ...(collider ? { colliderAssetId: 'render-mode-collider' } : {}),
      name: 'Blue wall', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'Blue wall', prompt: 'Blue wall', quality: 'draft', model: 'marble-1.0-draft', worldId: 'render-mode-world' } });
    studio.import(JSON.stringify({ ...studio.get().project, environment, camera: { position: [0, 1.3, 4], rotation: [0, 0, 0] } }));
    studio.patch({ camera: 'shot', playing: false, selectionActive: false, showGrid: false, showRig: false });
  }, collider);
  await expect(page.locator('.skybox-status')).toHaveCount(0);
  await expect.poll(() => pixelRatio(page)).toBe(1);
  await continuous(page);
}
async function choose(page: Page, name: 'Solid' | 'Wireframe' | 'Rendered') {
  await page.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('data-render-mode', name.toLowerCase());
}

test('collider shading restores full pixel density and sleeps until splat rendering resumes', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await loadEnvironment(page, true);
  for (const mode of ['Solid', 'Wireframe'] as const) {
    const before = await draws(page);
    await choose(page, mode);
    await expect.poll(() => pixelRatio(page)).toBe(2);
    await expect.poll(() => draws(page)).toBeGreaterThan(before);
    await idle(page);
  }
  await choose(page, 'Rendered');
  await expect.poll(() => pixelRatio(page)).toBe(1);
  await continuous(page);
  expect(errors).toEqual([]);
});

test('geometry-free environments retain the splat density and continuous draws in every mode', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await loadEnvironment(page, false);
  for (const mode of ['Solid', 'Wireframe', 'Rendered'] as const) {
    await choose(page, mode);
    await expect.poll(() => pixelRatio(page)).toBe(1);
    await continuous(page);
  }
  expect(errors).toEqual([]);
});
