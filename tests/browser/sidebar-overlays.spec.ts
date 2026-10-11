import { expect, test } from '@playwright/test';

type Rect = { x: number; y: number; width: number; height: number };
type SceneGeometry = { viewport: Rect; canvas: Rect; frame: Rect; drawingBuffer: [number, number] };
type SidebarProbe = { read: () => SceneGeometry; geometries: SceneGeometry[]; loading: string[]; stop: () => void };
type SidebarWindow = Window & { sidebarProbe: SidebarProbe };

const panels = [
  { menu: true, trigger: 'Objects', region: 'Scene objects', control: 'Selected object', close: 'Close objects panel' },
  { menu: true, trigger: 'Open saved project', region: 'Saved projects', close: 'Close projects panel' },
  { trigger: 'Director', region: 'Director', control: 'Message director', close: 'Close director' },
  { trigger: 'Phone mapping', region: 'Phone mapping', control: 'Phone role', close: 'Close phone mapping' },
  { trigger: 'Output', region: 'Output workflow', control: 'Video instructions', close: 'Close Output' },
];

for (const viewport of [1440, 1075, 1050, 900, 701, 700, 390].map(width => ({ width, height: width === 390 ? 844 : 1000 }))) {
  test(`sidebars render without another module download and preserve the scene framing at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/#editor');
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
    await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
    await expect(page.getByLabel('Camera frame', { exact: true })).toBeVisible();
    const before = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const scene = document.querySelector('[aria-label="Scene editor"]')!;
      const canvas = scene.querySelector('canvas')!;
      const frame = scene.querySelector('[aria-label="Camera frame"]')!;
      const rect = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const read = (): SceneGeometry => ({ viewport: rect(scene), canvas: rect(canvas), frame: rect(frame), drawingBuffer: [canvas.width, canvas.height] });
      const geometries: SceneGeometry[] = [], loading: string[] = [];
      const resize = new ResizeObserver(() => geometries.push(read()));
      for (const element of [scene, canvas, frame]) resize.observe(element);
      const fallback = '.assistant-panel[role="status"], .output-sidebar[role="status"]';
      const mutations = new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const matches = [...node.querySelectorAll(fallback), ...(node.matches(fallback) ? [node] : [])];
          loading.push(...matches.map(element => element.textContent ?? ''));
        }
      });
      mutations.observe(document.body, { childList: true, subtree: true });
      (window as unknown as SidebarWindow).sidebarProbe = { read, geometries, loading, stop: () => { resize.disconnect(); mutations.disconnect(); } };
      return read();
    });
    expect(before.viewport.width).toBe(viewport.width);
    expect(before.frame.width / before.frame.height).toBeCloseTo(16 / 9, 1);

    // A first click must work even if no further UI code can be downloaded.
    // API requests still run so the actual sidebar workflows remain available.
    const requestedModules: string[] = [];
    await page.route('**/*', route => {
      if (route.request().resourceType() === 'script') {
        requestedModules.push(new URL(route.request().url()).pathname);
        return route.abort();
      }
      return route.continue();
    });
    let sidebarWidth: number | undefined;
    for (const panel of panels) {
      await test.step(`${panel.region} opens over the existing scene`, async () => {
        if (panel.menu) await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
        await page.getByRole('button', { name: panel.trigger, exact: true }).click();
        const sidebar = page.getByRole('complementary', { name: panel.region, exact: true });
        await expect(sidebar).toBeVisible();
        if (panel.control) await expect(sidebar.getByLabel(panel.control, { exact: true })).toBeVisible();
        else await expect(sidebar.getByRole('heading', { name: panel.region, exact: true })).toBeVisible();
        const bounds = (await sidebar.boundingBox())!;
        sidebarWidth ??= bounds.width;
        expect(bounds.width).toBe(sidebarWidth);
        if (panel.trigger === 'Output') expect(await sidebar.evaluate(element => getComputedStyle(element).animationName)).toBe('none');
        expect(bounds.x).toBeGreaterThanOrEqual(before.canvas.x);
        expect(bounds.y).toBeGreaterThanOrEqual(before.canvas.y);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(before.canvas.x + before.canvas.width);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(before.canvas.y + before.canvas.height);
        if (viewport.width > 700) {
          const toolbar = (await page.locator('.header-actions').boundingBox())!;
          expect(toolbar.x).toBeGreaterThanOrEqual(bounds.x);
          expect(toolbar.y).toBeGreaterThanOrEqual(bounds.y);
          expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(bounds.x + bounds.width);
          expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(bounds.y + bounds.height);
          for (const name of ['Output', 'Phone mapping', 'Director', 'Scene menu']) {
            await page.getByRole('button', { name, exact: true }).click({ trial: true });
          }
          const heading = (await sidebar.getByRole('heading', { level: 2 }).boundingBox())!;
          expect(heading.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height);
        }
        expect(await page.evaluate(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return (window as unknown as SidebarWindow).sidebarProbe.read();
        })).toEqual(before);
        if (panel.trigger === 'Output') await page.screenshot({ path: info.outputPath(`sidebar-overlay-${viewport.width}.png`) });
        await sidebar.getByRole('button', { name: panel.close, exact: true }).click();
        await expect(sidebar).toBeHidden();
        expect(await page.evaluate(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return (window as unknown as SidebarWindow).sidebarProbe.read();
        })).toEqual(before);
      });
    }
    const observations = await page.evaluate(() => {
      const probe = (window as unknown as SidebarWindow).sidebarProbe;
      probe.stop();
      return { geometries: probe.geometries, loading: probe.loading };
    });
    expect(observations.loading).toEqual([]);
    for (const geometry of observations.geometries) expect(geometry).toEqual(before);
    expect(requestedModules).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    expect(errors).toEqual([]);
  });
}
