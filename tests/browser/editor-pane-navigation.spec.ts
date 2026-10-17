import { expect, test } from '@playwright/test';
import { CAMERA_ID, makeCamera, makeProject } from '../../src/core/project';

for (const width of [1440, 390]) test(`each split Editor has independent Orbit and Camera controls at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  const project = { ...makeProject(), camera: makeCamera(), cameras: [{ ...makeCamera(), id: 'side-camera', name: 'Side camera' }] };
  await page.addInitScript(project => localStorage.setItem('take-one-scene-v1', JSON.stringify(project)), project);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Split view 1', exact: true }).focus(); await page.keyboard.press('Enter');
  const panes = page.locator('.composition-pane'), groups = page.getByRole('group', { name: /View \d+ navigation/ });
  await expect(groups).toHaveCount(2);
  const first = page.getByRole('group', { name: 'View 1 navigation', exact: true });
  const second = page.getByRole('group', { name: 'View 2 navigation', exact: true });
  const paneRects = await panes.evaluateAll(elements => elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height };
  }));
  for (let index = 0; index < 2; index++) {
    const box = (await groups.nth(index).boundingBox())!, pane = paneRects[index];
    expect(box.x).toBeGreaterThanOrEqual(pane.x); expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
    await expect(groups.nth(index).getByRole('button', { name: 'Orbit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await second.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect(panes.nth(0)).toHaveAttribute('data-view', 'editor');
  await expect(panes.nth(1)).toHaveAttribute('data-view', `camera:${CAMERA_ID}`);
  await expect(first.getByRole('button', { name: 'Orbit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('camera:side-camera');
  await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('editor');
  await second.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect(panes.nth(1)).toHaveAttribute('data-view', 'camera:side-camera');
  await second.getByRole('button', { name: 'Orbit', exact: true }).click();
  await second.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect(panes.nth(1)).toHaveAttribute('data-view', 'camera:side-camera');
  await first.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect(panes.nth(0)).toHaveAttribute('data-view', `camera:${CAMERA_ID}`);
  await expect(panes.nth(1)).toHaveAttribute('data-view', 'camera:side-camera');
  await first.getByRole('button', { name: 'Orbit', exact: true }).click();
  await second.getByRole('button', { name: 'Orbit', exact: true }).click();
  await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  const timeline = (await page.locator('.timeline-panel').boundingBox())!;
  for (const group of [first, second]) {
    const box = (await group.boundingBox())!; expect(box.y + box.height).toBeLessThan(timeline.y);
  }
  await page.screenshot({ path: info.outputPath('editor-pane-controls.png') });
  await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('pov');
  await expect(groups).toHaveCount(1);
  await page.getByRole('button', { name: 'Close view 1', exact: true }).click();
  await expect(groups).toHaveCount(0);
});
