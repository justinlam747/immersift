import { expect, test } from '@playwright/test';

for (const mobile of [false, true]) test(`whole-character position shifts all frames and key editing stays relative on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const original = await page.evaluate(async () => {
    const s = '/src/core/store.ts', p = '/src/core/project.ts', c = '/src/core/clips.ts';
    const { studio } = await import(s), { makeProject, putKey } = await import(p), { animationFromTracks, insertClip } = await import(c);
    const source = putKey(putKey(makeProject(), 'model', 'position', 0, [1, 0, 0], 'linear'), 'model', 'position', 5, [6, 0, 0], 'linear');
    const project = insertClip(makeProject(), animationFromTracks(source, 'humanoid', 'Walk', 'edited'), 'humanoid', 0);
    studio.openProject(project); studio.seek(2); return structuredClone(project);
  });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Edit transforms', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Pose controls' });
  await expect(inspector.getByRole('button', { name: /^(Move|Rotate|Scale|Edit position keys)$/ })).toHaveCount(0);
  await expect(inspector.getByLabel('Selected joint')).toHaveValue('model');
  await expect(inspector.getByLabel('Selected joint').locator('option:checked')).toHaveText('World');
  await inspector.getByLabel('Transform coordinate space').selectOption('local');
  await expect(inspector.getByLabel('Transform coordinate space')).toHaveValue('local');
  await inspector.getByLabel('Transform coordinate space').selectOption('world');
  await expect(inspector.getByText('Global position', { exact: true })).toBeVisible();
  const x = inspector.getByRole('spinbutton', { name: 'position X', exact: true });
  await x.fill('4'); await x.press('Enter');
  const read = () => page.evaluate(async () => {
    const s = '/src/core/store.ts', p = '/src/core/project.ts'; const { studio } = await import(s), { sample } = await import(p);
    return { project: structuredClone(studio.get().project), positions: [0, 2, 5].map(time => sample(studio.get().project, 'model', 'position', time)) };
  });
  const moved = await read(); expect(moved.project.clips).toEqual(original.clips); expect(moved.positions).toEqual([[5, 0, 0], [7, 0, 0], [10, 0, 0]]);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ positionMode: 'keyframe', selectedKey: null }); });
  await expect(x).toHaveValue('3.00');
  await x.fill('4'); await x.press('Enter');
  const keyed = await read(); expect(keyed.project.objects[0].globalPosition).toEqual([4, 0, 0]); expect(keyed.positions).toEqual([[5, 0, 0], [8, 0, 0], [10, 0, 0]]);
  await page.evaluate(async () => { const s = '/src/core/store.ts'; const { studio } = await import(s); studio.undo(); });
  expect((await read()).project).toEqual(moved.project);
  await page.evaluate(async () => { const s = '/src/core/store.ts'; const { studio } = await import(s); studio.undo(); });
  expect((await read()).project).toEqual(original);
  await page.evaluate(async () => { const s = '/src/core/store.ts'; const { studio } = await import(s); studio.redo(); studio.persistNow(); });
  await page.reload(); expect((await read()).positions).toEqual(moved.positions);
});
