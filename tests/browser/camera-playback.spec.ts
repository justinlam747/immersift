import { expect, test, type Page } from '@playwright/test';
import type { Project } from '../../src/core/project';

async function state(page: Page) {
  return page.evaluate(async () => {
    const storePath = '/src/core/store.ts', posePath = '/src/core/cameraPose.ts';
    const { studio } = await import(storePath), { cameraPoseAt } = await import(posePath);
    const s = studio.get();
    return { project: s.project as Project, playing: s.playing, time: s.time, undo: s.undoCount, pose: cameraPoseAt(s.project, s.time)! };
  });
}

async function ready(page: Page, mode: 'free' | 'target' | 'orbit' = 'free', animatedCamera = false) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async ({ mode, animatedCamera }) => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', lockPath = '/src/core/cameraLock.ts';
    const { studio } = await import(storePath), { makeProject, makeCamera, putKey, CAMERA_ID } = await import(projectPath);
    const { makeCameraLock } = await import(lockPath);
    let project: Project = { ...makeProject(), duration: 12, camera: { ...makeCamera(), position: [0, 1.25, 5], rotation: [0, 0, 0],
      ...(mode === 'free' ? {} : { cameraLock: { ...makeCameraLock('humanoid'), mode } }) } };
    if (mode !== 'free') project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 12, [3, .5, 1], 'linear');
    if (animatedCamera) project = putKey(putKey(project, 'model', 'position', 0, [0, 1.25, 5], 'linear', undefined, CAMERA_ID),
      'model', 'position', 12, [3, 1.25, 5], 'linear', undefined, CAMERA_ID);
    studio.openProject(project);
  }, { mode, animatedCamera });
}

const play = (page: Page) => page.getByRole('button', { name: /^Play (scene|timeline)$/ }).click();
const pause = (page: Page) => page.getByRole('button', { name: /^Pause (scene|timeline)$/ }).click();

async function move(page: Page) {
  const box = (await page.getByLabel('Interactive 3D character viewport', { exact: true }).boundingBox())!;
  const x = box.x + box.width * .4, y = box.y + box.height * .35;
  await page.mouse.click(x, y);
  await page.keyboard.down('KeyD'); await page.keyboard.down('KeyE');
  try { await page.waitForTimeout(300); }
  finally { await page.keyboard.up('KeyD'); await page.keyboard.up('KeyE'); }
  await page.mouse.move(x, y); await page.mouse.down();
  try { await page.mouse.move(x + 65, y + 25, { steps: 8 }); }
  finally { await page.mouse.up(); }
}

for (const mode of ['free', 'target', 'orbit'] as const) {
  test(`${mode} camera can be piloted during playback and keeps one final framing edit on pause`, async ({ page }) => {
    await ready(page, mode);
    const original = await state(page);
    await play(page);
    // Entering an existing camera must not interrupt the animation either.
    await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
    expect((await state(page)).playing).toBe(true);
    const initialTime = (await state(page)).time;
    const canvas = page.getByLabel('Interactive 3D character viewport', { exact: true });
    const before = mode === 'free' ? await canvas.screenshot() : undefined;
    await move(page);
    const moving = await state(page);
    expect(moving.playing).toBe(true); expect(moving.time).toBeGreaterThan(initialTime);
    expect(moving.project).toEqual(original.project); expect(moving.undo).toBe(0);
    const moved = mode === 'free' ? await canvas.screenshot() : undefined;
    if (before && moved) expect(moved.equals(before)).toBe(false);
    await expect.poll(async () => (await state(page)).time).toBeGreaterThan(moving.time + .15);
    expect((await state(page)).project).toEqual(original.project);
    await pause(page);
    await expect.poll(async () => (await state(page)).undo).toBe(1);
    const stopped = await state(page);
    expect(stopped.playing).toBe(false);
    expect(stopped.pose.position[1]).toBeGreaterThan(original.pose.position[1] + .1);
    expect(stopped.pose.rotation).not.toEqual(original.pose.rotation);
    expect(stopped.project.objects).toEqual(original.project.objects);
    const cameraTracks = stopped.project.tracks.filter(track => track.objectId === '__shot_camera__');
    expect(cameraTracks).toHaveLength(2);
    expect(cameraTracks.every(track => track.keys.at(-1)!.time >= stopped.time - 1 / 30)).toBe(true);
    if (mode !== 'free') {
      const aimError = await page.evaluate(async () => {
        const storePath = '/src/core/store.ts', posePath = '/src/core/cameraPose.ts', corePath = '/src/core/project.ts', threePath = '/node_modules/three/build/three.module.js';
        const { studio } = await import(storePath), { cameraPoseAt, cameraLockTarget } = await import(posePath), { toQuaternion } = await import(corePath), { Vector3 } = await import(threePath);
        const s = studio.get(), pose = cameraPoseAt(s.project, s.time)!, target = cameraLockTarget(s.project, s.time, s.project.camera.cameraLock)!;
        return new Vector3(0, 0, -1).applyQuaternion(toQuaternion(pose.rotation)).distanceTo(new Vector3(...target).sub(new Vector3(...pose.position)).normalize());
      });
      expect(aimError).toBeLessThan(1e-6);
    }
    await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
    expect((await state(page)).project).toEqual(original.project);
  });
}

test('live framing overrides an animated camera until pause without recording a path', async ({ page }) => {
  await ready(page, 'free', true);
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  const original = await state(page);
  await play(page); await move(page);
  const during = await state(page);
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(during.time + .2);
  expect((await state(page)).project).toEqual(original.project);
  await pause(page);
  await expect.poll(async () => (await state(page)).undo).toBe(1);
  const stopped = await state(page);
  expect(stopped.pose.position[1]).toBeGreaterThan(1.4);
  const positions = stopped.project.tracks.find(track => track.objectId === '__shot_camera__' && track.channel === 'position')!;
  expect(positions.keys).toHaveLength(3);
  expect(positions.keys[0]).toEqual(original.project.tracks[0].keys[0]);
  expect(positions.keys.at(-1)).toEqual(original.project.tracks[0].keys.at(-1));
});

test('opening a project discards pending playback framing, including a reload of the same project ID', async ({ page }) => {
  await ready(page);
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  const original = await state(page);
  await play(page); await move(page);
  await page.evaluate(async project => { const path = '/src/core/store.ts'; (await import(path)).studio.openProject(project); }, original.project);
  await page.waitForTimeout(150);
  const opened = await state(page);
  expect(opened.project).toEqual(original.project); expect(opened.undo).toBe(0);
});

test('automatic playback end saves live framing once even while a movement key is held', async ({ page }) => {
  await ready(page);
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.seek(10.5); studio.patch({ loop: false }); });
  const original = await state(page);
  await play(page);
  const box = (await page.getByLabel('Interactive 3D character viewport').boundingBox())!;
  await page.mouse.click(box.x + box.width * .4, box.y + box.height * .35);
  expect((await state(page)).playing).toBe(true);
  await page.keyboard.down('KeyD');
  try { await expect.poll(async () => (await state(page)).playing).toBe(false); }
  finally { await page.keyboard.up('KeyD'); }
  await expect.poll(async () => (await state(page)).undo).toBe(1);
  const stopped = await state(page);
  expect(stopped.time).toBe(12); expect(stopped.pose.position[0]).toBeGreaterThan(.1);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect((await state(page)).project).toEqual(original.project);
});

test('pausing after a completed camera block retains framing at its held endpoint', async ({ page }) => {
  await ready(page);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', clipsPath = '/src/core/clips.ts', motionPath = '/src/core/phoneMotion.ts';
    const { studio } = await import(storePath), { insertClip } = await import(clipsPath), { cameraTake } = await import(motionPath);
    const asset = cameraTake(Array.from({ length: 31 }, (_, frame) => ({ time: frame / 30, position: [frame / 30, 1.25, 5], quaternion: [0, 0, 0, 1] })));
    studio.openProject(insertClip(studio.get().project, asset, '__shot_camera__', 0));
  });
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  const original = await state(page);
  await play(page);
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(1.1);
  await move(page); await pause(page);
  await expect.poll(async () => (await state(page)).undo).toBe(1);
  const stopped = await state(page);
  expect(stopped.time).toBeGreaterThan(1);
  expect(stopped.pose.position[1]).toBeGreaterThan(1.4);
  const position = stopped.project.clips![0].tracks.find(track => track.channel === 'position')!;
  expect(position.keys.at(-1)!.time).toBe(1);
  expect(stopped.project.clips![0].duration).toBe(1);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.undo(); });
  expect((await state(page)).project).toEqual(original.project);
});

test('starting export discards pending live framing before the viewport scheduler is suspended', async ({ page }) => {
  await ready(page);
  await page.locator('.camera-switch').getByRole('button', { name: 'Camera view', exact: true }).click();
  const original = await state(page);
  await play(page); await move(page);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ exporting: true, playing: false }); });
  await page.waitForTimeout(100);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ exporting: false }); });
  await page.waitForTimeout(150);
  const restored = await state(page);
  expect(restored.project).toEqual(original.project); expect(restored.undo).toBe(0);
});
