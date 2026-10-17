import { expect, test, type Page } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });
const viewport = (page: Page) => page.getByRole('region', { name: 'Scene editor', exact: true });

test('bounds high-density editing buffers and releases effects when camera views close', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const textures = new Map<WebGL2RenderingContext, Set<WebGLTexture>>();
    const create = WebGL2RenderingContext.prototype.createTexture, remove = WebGL2RenderingContext.prototype.deleteTexture;
    WebGL2RenderingContext.prototype.createTexture = function () {
      const texture = create.call(this);
      if (texture) { if (!textures.has(this)) textures.set(this, new Set()); textures.get(this)!.add(texture); }
      return texture;
    };
    WebGL2RenderingContext.prototype.deleteTexture = function (texture) { if (texture) textures.get(this)?.delete(texture); remove.call(this, texture); };
    (window as unknown as { editorTextures: () => number }).editorTextures = () => [...textures].filter(([context]) => (context.canvas as HTMLCanvasElement).getAttribute('aria-label') === 'Interactive 3D character viewport').reduce((sum, [, values]) => sum + values.size, 0);
  });
  const textures = () => page.evaluate(() => (window as unknown as { editorTextures: () => number }).editorTextures());
  await page.goto('/#editor'); await expect(viewport(page)).toHaveAttribute('aria-busy', 'false');
  const canvas = page.getByLabel('Interactive 3D character viewport', { exact: true });
  const size = await canvas.evaluate((element: HTMLCanvasElement) => ({ pixels: element.width * element.height, oldPixels: element.clientWidth * element.clientHeight * devicePixelRatio ** 2 }));
  expect(size.pixels).toBeLessThanOrEqual(1920 * 1080); expect(size.pixels).toBeLessThan(size.oldPixels);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addCamera(); });
  const view = page.getByLabel('View 1 type', { exact: true });
  await view.selectOption('camera:__shot_camera__');
  await expect.poll(textures).toBeGreaterThan(2);
  const cameraTextures = await textures();
  await view.selectOption('editor');
  await expect.poll(textures).toBeLessThanOrEqual(cameraTextures - 2);
  const editorTextures = await textures();
  for (let index = 0; index < 3; index++) {
    await view.selectOption('camera:__shot_camera__');
    await expect.poll(textures).toBeGreaterThanOrEqual(editorTextures + 2);
    await view.selectOption('editor'); await expect.poll(textures).toBe(editorTextures);
  }
  await info.attach('editing-buffer-measurements', { body: JSON.stringify({ ...size, cameraTextures, editorTextures }), contentType: 'application/json' });
  expect(errors).toEqual([]);
});

test('disposes offscreen model previews and recreates them when visible', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor'); await expect(viewport(page)).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  const preview = page.getByRole('complementary', { name: 'Scene objects' }).locator('.object-model-preview');
  await expect(preview.locator('canvas')).toHaveCount(1);
  await preview.evaluate(element => { (element as HTMLElement).style.transform = 'translateX(10000px)'; });
  await expect(preview.locator('canvas')).toHaveCount(0);
  await preview.evaluate(element => { (element as HTMLElement).style.transform = ''; });
  await expect(preview.locator('canvas')).toHaveCount(1);
  expect(errors).toEqual([]);
});
