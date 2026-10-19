import { expect, test, type Page } from '@playwright/test';

interface GpuFrame { triangles: number; lineCalls: number; lineIndices: number }
interface GpuStats { totalDraws: number; current: GpuFrame; last: GpuFrame; pending: boolean }
const modeNames = ['Solid', 'Wireframe', 'Rendered'] as const;

test.beforeEach(async ({ page }) => {
  // Observe real draw submissions without exposing application internals for tests.
  await page.addInitScript(() => {
    const target = window as unknown as { viewportGpu: GpuStats };
    const empty = () => ({ triangles: 0, lineCalls: 0, lineIndices: 0 });
    const stats: GpuStats = target.viewportGpu = { totalDraws: 0, current: empty(), last: empty(), pending: false };
    for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      for (const name of ['drawArrays', 'drawElements'] as const) {
        const original = prototype[name];
        prototype[name] = function (...args: unknown[]) {
          if ((this.canvas as HTMLCanvasElement).getAttribute('aria-label') === 'Interactive 3D character viewport') {
            stats.totalDraws++;
            const count = Number(args[name === 'drawElements' ? 1 : 2]);
            if (args[0] === this.LINES) { stats.current.lineCalls++; stats.current.lineIndices += count; }
            if (args[0] === this.TRIANGLES) stats.current.triangles += count / 3;
            if (!stats.pending) {
              stats.pending = true;
              requestAnimationFrame(() => { stats.last = stats.current; stats.current = empty(); stats.pending = false; });
            }
          }
          return (original as (...args: unknown[]) => void).apply(this, args);
        };
      }
    }
  });
});

async function gpu(page: Page) { return page.evaluate(() => (window as unknown as { viewportGpu: GpuStats }).viewportGpu); }
async function idle(page: Page) {
  await expect.poll(async () => {
    const before = (await gpu(page)).totalDraws;
    await page.waitForTimeout(250);
    return (await gpu(page)).totalDraws - before;
  }).toBe(0);
}
async function ready(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('button', { name: 'Rendered', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    const project = studio.get().project;
    studio.import(JSON.stringify({ ...project, camera: { position: [0, 1, 4], rotation: [0, 0, 0] },
      objects: project.objects.map((object: { kind: string }) => object.kind === 'humanoid'
        ? { ...object, appearance: { preset: 'clay', bodyColor: '#e02a2a', accentColor: '#e02a2a' } } : object) }));
    studio.patch({ camera: 'shot', selectionActive: false, showGrid: false, showRig: false });
  });
  await expect(page.locator('.humanoid-status')).toHaveCount(0);
  await idle(page);
}
async function choose(page: Page, name: typeof modeNames[number]) {
  await page.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('data-render-mode', name.toLowerCase());
  for (const other of modeNames) await expect(page.getByRole('button', { name: other, exact: true })).toHaveAttribute('aria-pressed', String(other === name));
  await idle(page);
}
async function sceneState(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path), state = studio.get();
    return { project: state.project, undoCount: state.undoCount, redoCount: state.redoCount };
  });
}
async function redPixels(page: Page, source: string) {
  return page.evaluate(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] > 110 && pixels[index] > pixels[index + 1] * 1.5 && pixels[index] > pixels[index + 2] * 1.5) red++;
    }
    return red;
  }, source);
}
async function editorRedPixels(page: Page) {
  const image = await page.getByLabel('Interactive 3D character viewport').screenshot();
  return redPixels(page, `data:image/png;base64,${image.toString('base64')}`);
}
async function directorRedPixels(page: Page) {
  const frame = await page.evaluate(async () => {
    const path = '/src/scene/directorCapture.ts', director = await import(path);
    await director.prepareDirectorFrame(); return director.captureDirectorFrame().image;
  });
  return redPixels(page, frame);
}

test('render modes change real shading and topology while Director captures retain scene materials', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  const original = await sceneState(page), renderedRed = await editorRedPixels(page);
  expect(renderedRed).toBeGreaterThan(1000);
  expect((await gpu(page)).last.triangles).toBeGreaterThan(1000);

  await choose(page, 'Solid');
  expect(await editorRedPixels(page)).toBeLessThan(renderedRed * .1);
  expect(await directorRedPixels(page)).toBeGreaterThan(1000);
  await page.getByLabel('Interactive 3D character viewport').screenshot({ path: info.outputPath('solid.png') });

  await choose(page, 'Wireframe');
  expect((await gpu(page)).last.lineIndices).toBeGreaterThan(1000);
  expect(await directorRedPixels(page)).toBeGreaterThan(1000);
  await page.getByLabel('Interactive 3D character viewport').screenshot({ path: info.outputPath('wireframe.png') });

  await choose(page, 'Rendered');
  expect(await editorRedPixels(page)).toBeGreaterThan(renderedRed * .95);
  expect((await gpu(page)).last.lineIndices).toBe(0);
  expect(await sceneState(page)).toEqual(original);
  expect(errors).toEqual([]);
});

test('new props, camera changes and playback preserve the selected mode', async ({ page }) => {
  await ready(page); await choose(page, 'Wireframe');
  const before = (await gpu(page)).last;
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', { studio } = await import(storePath);
    studio.spawn({ ...(await import(projectPath)).makeObject('box'), id: 'late-box', position: [1, .5, 0] });
    studio.patch({ selectionActive: false });
  });
  await idle(page);
  expect((await gpu(page)).last.lineCalls).toBeGreaterThan(before.lineCalls);
  expect((await gpu(page)).last.lineIndices).toBeGreaterThan(before.lineIndices);
  const project = (await sceneState(page)).project;
  await page.locator('.camera-switch').getByRole('button', { name: 'Orbit', exact: true }).click();
  await idle(page);
  expect((await gpu(page)).last.lineIndices).toBeGreaterThan(1000);
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  await idle(page);
  const draws = (await gpu(page)).totalDraws;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ playing: true }); });
  await expect.poll(async () => (await gpu(page)).totalDraws).toBeGreaterThan(draws + 30);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ playing: false }); });
  await idle(page);
  await expect(page.getByRole('button', { name: 'Wireframe', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await gpu(page)).last.lineIndices).toBeGreaterThan(1000);
  expect((await sceneState(page)).project).toEqual(project);
});

test('all rendering controls remain reachable and affect the viewport on mobile', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 }); await ready(page);
  const editor = (await page.getByRole('region', { name: 'Scene editor', exact: true }).boundingBox())!;
  for (const name of modeNames) {
    const control = page.getByRole('button', { name, exact: true });
    await expect(control).toBeVisible();
    const bounds = (await control.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(editor.x);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(editor.x + editor.width);
    expect(bounds.y).toBeGreaterThanOrEqual(editor.y);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(editor.y + editor.height);
    const hit = await control.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const top = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return { reachable: top?.closest('button') === element, name: element.getAttribute('aria-label'), top: top?.outerHTML.slice(0, 300), x: bounds.x, y: bounds.y };
    });
    expect(hit.reachable, JSON.stringify(hit)).toBe(true);
  }
  const original = await sceneState(page), renderedRed = await editorRedPixels(page);
  expect(renderedRed).toBeGreaterThan(100);
  await choose(page, 'Solid'); expect(await editorRedPixels(page)).toBeLessThan(renderedRed * .1);
  await choose(page, 'Wireframe'); expect((await gpu(page)).last.lineIndices).toBeGreaterThan(1000);
  await page.screenshot({ path: info.outputPath('wireframe-mobile.png') });
  await choose(page, 'Rendered'); expect(await editorRedPixels(page)).toBeGreaterThan(renderedRed * .95);
  expect(await sceneState(page)).toEqual(original);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
