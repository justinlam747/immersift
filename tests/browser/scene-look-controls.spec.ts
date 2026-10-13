import { expect, test } from '@playwright/test';
import { splatFixture } from '../fixtures/environment';
import type { DirectorInput } from '../../src/core/director';
import type { Project } from '../../src/core/project';

async function project(page: import('@playwright/test').Page) {
  return page.evaluate<Project>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}

test('scene look controls grade a real splat scene, preserve assets, undo, persist, and send fresh measured probes to Director', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /THREE\.|WebGL|shader/i.test(message.text())) errors.push(message.text()); });
  await page.route('**/api/assets/look-wall/file', route => route.fulfill({ contentType: 'application/octet-stream', body: splatFixture() }));
  let turn: DirectorInput | undefined, paidRequests = 0;
  page.on('request', request => { if (request.method() === 'POST' && /\/environment-jobs$/.test(new URL(request.url()).pathname)) paidRequests++; });
  await page.route('**/api/director/turns', route => {
    turn = route.request().postDataJSON();
    return route.fulfill({ json: { message: 'The scene look is assessed without changing assets.', agent: { trace: [{ id: 'probe-read', name: 'probe_scene_surface', status: 'completed', at: new Date().toISOString(), durationMs: 1, summary: 'Read measured surface probes' }] } } });
  });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.setEnvironment({ name: 'Blue wall', assetId: 'look-wall', format: 'spz', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { source: 'imported', name: 'Blue wall', prompt: '', quality: 'draft', model: 'imported' } });
  });
  const before = await project(page);
  async function frame() {
    return page.evaluate(async () => { const path = '/src/scene/directorCapture.ts', capture = await import(path); await capture.prepareDirectorFrame(); return capture.captureDirectorFrame().image; });
  }
  await expect.poll(async () => { try { return (await frame()).startsWith('data:image/jpeg'); } catch { return false; } }, { timeout: 30000 }).toBe(true);
  const originalImage = await frame();
  await page.getByRole('button', { name: 'Director', exact: true }).click(); await page.getByText('Options', { exact: true }).click();
  await page.getByText('Scene look', { exact: true }).click();
  await page.getByLabel('Scene theme', { exact: true }).selectOption('cartoon');
  await page.getByRole('button', { name: 'Apply look', exact: true }).click();
  await expect.poll(async () => (await project(page)).sceneTheme?.preset).toBe('cartoon');
  const themed = await project(page);
  expect(themed.objects).toEqual(before.objects); expect(themed.tracks).toEqual(before.tracks); expect(themed.environment).toEqual(before.environment);
  expect(await frame()).not.toBe(originalImage);
  await page.getByRole('button', { name: 'Apply look', exact: true }).focus(); await page.keyboard.press('Control+Z');
  expect((await project(page)).sceneTheme).toBeUndefined();
  await page.keyboard.press('Control+Shift+Z'); expect((await project(page)).sceneTheme).toEqual(themed.sceneTheme);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.persistNow(); });
  await page.reload();
  await expect.poll(async () => (await project(page)).sceneTheme?.preset).toBe('cartoon');
  await expect.poll(async () => { try { await frame(); return true; } catch { return false; } }, { timeout: 30000 }).toBe(true);
  await page.getByRole('button', { name: 'Director', exact: true }).click(); await page.getByText('Options', { exact: true }).click();
  await page.getByText('Scene look', { exact: true }).click();
  await page.getByRole('button', { name: 'Assess look', exact: true }).click();
  await expect.poll(() => turn?.surfaceProbes?.probes.length).toBe(9);
  expect(turn?.surfaceProbes?.projectId).toBe(themed.id);
  expect(turn?.agent?.mode).toBe('explore');
  expect(turn?.surfaceProbes?.probes.some(probe => probe.hit?.source === 'splat')).toBe(true);
  expect(turn?.surfaceProbes?.probes.filter(probe => probe.hit?.source === 'splat').every(probe => probe.hit?.approximate && !probe.hit.normal)).toBe(true);
  await expect(page.getByRole('log')).toContainText('without changing assets');
  await page.screenshot({ path: testInfo.outputPath('scene-look-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('scene-look-mobile.png'), fullPage: true });
  expect(paidRequests).toBe(0); expect(errors).toEqual([]);
});
