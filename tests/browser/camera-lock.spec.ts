import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { Project } from '../../src/core/project';

async function ready(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
}
async function cameraState(page: Page) {
  return page.evaluate(async () => {
    const storePath = '/src/core/store.ts', posePath = '/src/core/cameraPose.ts';
    const { studio } = await import(storePath), { cameraPoseAt, cameraLockTarget } = await import(posePath);
    const state = studio.get(), camera = state.project.camera;
    return structuredClone({ project: state.project, undo: state.undoCount, time: state.time, targetEditing: state.cameraTargetEditing,
      pose: cameraPoseAt(state.project, state.time), target: camera?.cameraLock ? cameraLockTarget(state.project, state.time, camera.cameraLock) : undefined });
  });
}
async function controls(page: Page) {
  await page.getByRole('button', { name: 'Camera view', exact: true }).click();
  await page.getByRole('button', { name: 'Camera lock settings', exact: true }).click();
  return page.getByRole('complementary', { name: 'Pose controls', exact: true });
}

test('relative camera controls expose target offsets, custom orbit, guides and one-step undo with persistence', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  const island = await controls(page);
  await island.getByLabel('Relative camera mode').selectOption('orbit');
  await expect(island.getByLabel('Camera lock character')).toHaveValue('humanoid');
  const height = island.getByLabel('Lock point Y height', { exact: true });
  await height.fill('1.65'); await height.press('Enter');
  await island.getByLabel('Camera orbit axis').selectOption('custom');
  await island.getByLabel('Orbit axis X', { exact: true }).fill('1');
  await island.getByLabel('Orbit axis X', { exact: true }).press('Enter');
  await island.getByLabel('Orbit radius (m)').fill('4');
  await island.getByLabel('Orbit radius (m)').press('Enter');
  const before = await cameraState(page);
  await island.getByRole('button', { name: 'Rotate camera right 15 degrees', exact: true }).click();
  const rotated = await cameraState(page);
  expect(rotated.pose.position).not.toEqual(before.pose.position);
  expect(Math.hypot(...rotated.pose.position.map((value: number, index: number) => value - rotated.target[index]))).toBeCloseTo(4, 5);
  expect(rotated.undo).toBe(before.undo + 1);
  await page.keyboard.press('Control+z');
  expect((await cameraState(page)).project).toEqual(before.project);
  await page.keyboard.press('Control+y');
  expect((await cameraState(page)).project).toEqual(rotated.project);
  await page.evaluate(async () => {
    const navigationPath = '/src/scene/cameraNavigation.ts';
    await (await import(navigationPath)).changeCameraView('shot', '__shot_camera__');
  });
  const beforeDrag = await cameraState(page), canvas = page.getByLabel('Interactive 3D character viewport'), bounds = (await canvas.boundingBox())!;
  const axis = beforeDrag.project.camera.cameraLock.orbitAxis, axisLength = Math.hypot(...axis);
  const axial = (state: typeof beforeDrag) => state.pose.position.reduce((sum: number, value: number, index: number) => sum + (value - state.target[index]) * axis[index] / axisLength, 0);
  await page.mouse.move(bounds.x + bounds.width * .35, bounds.y + bounds.height * .3); await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .35 + 80, bounds.y + bounds.height * .3, { steps: 8 }); await page.mouse.up();
  const dragged = await cameraState(page);
  expect(dragged.pose.position).not.toEqual(beforeDrag.pose.position);
  expect(Math.hypot(...dragged.pose.position.map((value: number, index: number) => value - dragged.target[index]))).toBeCloseTo(4, 5);
  expect(axial(dragged)).toBeCloseTo(axial(beforeDrag), 5);
  await page.getByRole('button', { name: 'Camera lock settings', exact: true }).click();
  await island.getByLabel('Show camera link and orbit sphere').uncheck();
  expect((await cameraState(page)).project.camera.cameraLock.showGuide).toBe(false);
  await island.getByLabel('Show camera link and orbit sphere').check();
  await island.getByRole('button', { name: 'Move lock point', exact: true }).click();
  await expect(island.getByRole('button', { name: 'Finish moving lock point', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await cameraState(page)).targetEditing).toBe(true);
  await island.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
  await page.screenshot({ path: '.tmp/camera-lock-preview.png', fullPage: true });
  const saved = (await cameraState(page)).project;
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await cameraState(page)).project).toEqual(saved);
  expect(errors).toEqual([]);
});

test('target lock follows character motion while horizontal-only aim permits vertical camera movement and look', async ({ page }) => {
  await ready(page);
  const island = await controls(page);
  await island.getByLabel('Relative camera mode').selectOption('target');
  const original = await cameraState(page);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { putKey } = await import(projectPath);
    const moving = putKey(putKey(studio.get().project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [2, .5, 1], 'linear');
    studio.openProject(moving); studio.seek(2);
  });
  const followed = await cameraState(page);
  expect(followed.pose.position).toEqual(original.pose.position);
  expect(followed.pose.rotation).not.toEqual(original.pose.rotation);
  expect(followed.target).toEqual([2, 1.75, 1]);
  await page.getByRole('button', { name: 'Camera view', exact: true }).click();
  await page.getByRole('button', { name: 'Camera lock settings', exact: true }).click();
  await island.getByLabel('Lock vertical aim', { exact: true }).uncheck();
  const released = await cameraState(page);
  const canvas = page.getByLabel('Interactive 3D character viewport');
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width * .35, box.y + box.height * .3);
  await page.keyboard.down('KeyE'); await page.waitForTimeout(200); await page.keyboard.up('KeyE');
  const raised = await cameraState(page);
  expect(raised.pose.position[1]).toBeGreaterThan(released.pose.position[1]);
  expect(raised.project.camera.cameraLock).toMatchObject({ yaw: true, pitch: false });
  const angles = async () => page.evaluate(async () => {
    const posePath = '/src/core/cameraPose.ts', storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const { Euler } = await import(threePath), { toQuaternion } = await import(projectPath), { studio } = await import(storePath);
    const state = studio.get(), pose = (await import(posePath)).cameraPoseAt(state.project, state.time);
    const value = new Euler().setFromQuaternion(toQuaternion(pose.rotation), 'YXZ'); return { pitch: value.x, yaw: value.y };
  });
  const beforeLook = await angles();
  await page.mouse.move(box.x + box.width * .35, box.y + box.height * .3); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .35 + 60, box.y + box.height * .3 + 35, { steps: 6 }); await page.mouse.up();
  const afterLook = await angles();
  expect(Math.abs(afterLook.pitch - beforeLook.pitch)).toBeGreaterThan(.05);
  expect(afterLook.yaw).toBeCloseTo(beforeLook.yaw, 5);
});

test('camera relative controls are reachable from Objects and fit the mobile inspector', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await ready(page);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  const objects = page.getByRole('complementary', { name: 'Scene objects', exact: true });
  await objects.getByLabel('New object type').selectOption('camera');
  await objects.getByRole('button', { name: 'Add camera', exact: true }).click();
  await objects.getByLabel('Relative camera mode').selectOption('target');
  await expect(objects.getByLabel('Lock point Y height', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close objects panel', exact: true }).click();
  const island = page.getByRole('complementary', { name: 'Pose controls', exact: true });
  await expect(island.getByLabel('Relative camera mode')).toHaveValue('target');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const bounds = (await island.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
});

test('the visible lock point can be dragged with the world gizmo as one undoable change', async ({ page }) => {
  await ready(page);
  const island = await controls(page);
  await island.getByLabel('Relative camera mode').selectOption('orbit');
  await island.getByLabel('Orbit radius (m)').fill('4'); await island.getByLabel('Orbit radius (m)').press('Enter');
  await island.getByRole('button', { name: 'Move lock point', exact: true }).click();
  await expect(island.getByRole('button', { name: 'Finish moving lock point', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const before = await cameraState(page), box = (await page.getByLabel('Interactive 3D character viewport').boundingBox())!;
  const points = await page.evaluate(async ({ box, target }) => {
    const path = '/node_modules/three/build/three.module.js'; const { PerspectiveCamera, Vector3 } = await import(path);
    // The untouched Editor starts framed on the mannequin at this public scene view.
    const camera = new PerspectiveCamera(38, box.width / box.height, .05, 60); camera.position.set(3.1, 2.1, 5.2); camera.lookAt(0, 1, 0); camera.updateMatrixWorld(true);
    const project = (x: number) => { const point = new Vector3(target[0] + x, target[1], target[2]).project(camera); return { x: box.x + (point.x + 1) / 2 * box.width, y: box.y + (1 - point.y) / 2 * box.height }; };
    return { start: project(.09), end: project(.6) };
  }, { box, target: before.target });
  await page.mouse.move(points.start.x, points.start.y); await page.mouse.down();
  await page.mouse.move(points.end.x, points.end.y, { steps: 10 }); await page.mouse.up();
  const moved = await cameraState(page);
  expect(moved.project.camera.cameraLock.offset[0]).toBeGreaterThan(before.project.camera.cameraLock.offset[0] + .2);
  expect(moved.project.camera.cameraLock.offset[1]).toBeCloseTo(before.project.camera.cameraLock.offset[1], 3);
  expect(moved.project.camera.cameraLock.offset[2]).toBeCloseTo(before.project.camera.cameraLock.offset[2], 3);
  expect(moved.undo).toBe(before.undo + 1);
  await page.keyboard.press('Control+z'); expect((await cameraState(page)).project).toEqual(before.project);
});

test('a paired iPhone keeps a moving camera aimed at the character and saves that framing while JPEG preview stays live', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  const island = await controls(page);
  await island.getByLabel('Relative camera mode').selectOption('target');
  await island.getByRole('button', { name: 'Close pose controls', exact: true }).click();
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { putKey } = await import(projectPath);
    studio.openProject(putKey(putKey(studio.get().project, 'model', 'position', 0, [0, 0, 0], 'linear'),
      'model', 'position', 2, [2, .5, 1], 'linear'));
  });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('camera');
  const phoneInfo = () => page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
    return { state: phoneCamera.get(), pose: phoneCamera.pose() };
  });
  await expect.poll(async () => !!(await phoneInfo()).state.pairing).toBe(true);
  await page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('jpeg');
  });
  const code = (await phoneInfo()).state.pairing!.code;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(socket, 'open');
  let sequence = 0, position = [0, 0, 0], quaternion = [0, 0, 0, 1], previews = 0;
  socket.on('message', (_data, binary) => { if (binary) previews++; });
  const timer = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence,
      time: sequence / 30, tracking: 'normal', position, quaternion }));
  }, 34);
  const control = async (action: 'align' | 'record' | 'stop') => {
    socket.send(JSON.stringify({ type: 'control', action }));
    await expect.poll(async () => (await phoneInfo()).state).toMatchObject(action === 'align' ? { aligned: true }
      : action === 'record' ? { recording: true } : { aligned: false, recording: false });
  };
  try {
    await expect.poll(async () => (await phoneInfo()).state.tracking).toBe('normal');
    socket.send(JSON.stringify({ type: 'settings', translationScale: 1 }));
    await expect.poll(async () => (await phoneInfo()).state.translationScale).toBe(1);
    await control('align');
    await expect(page.getByRole('combobox', { name: 'View 1 type', exact: true })).toHaveValue('camera:__shot_camera__');
    await expect(page.locator('.composition-pane[data-view="camera:__shot_camera__"]')).toBeVisible();
    const start = (await phoneInfo()).pose!;
    await expect.poll(() => previews).toBeGreaterThan(1);
    const initialPreviews = previews;
    await control('record');
    position = [.6, .2, -.3]; quaternion = [0, Math.sin(.6), 0, Math.cos(.6)];
    await expect.poll(async () => (await phoneInfo()).pose!.position).not.toEqual(start.position);
    await expect.poll(async () => (await phoneInfo()).state.elapsed).toBeGreaterThan(.4);
    await expect.poll(() => previews).toBeGreaterThan(initialPreviews + 2);
    await control('stop');
    const recorded = await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', posePath = '/src/core/cameraPose.ts', threePath = '/node_modules/three/build/three.module.js';
      const { studio } = await import(storePath), { cameraLockTarget } = await import(posePath), { Vector3, Quaternion } = await import(threePath);
      const { project } = studio.get() as { project: Project }, take = project.cameraTakes!.at(-1)!, clip = project.clips!.find(clip => clip.cameraTakeId === take.id)!;
      const lock = project.camera!.cameraLock!;
      const aimErrors = take.samples.map(sample => {
        const target = cameraLockTarget(project, clip.start + sample.time, lock)!;
        const desired = new Vector3(...target).sub(new Vector3(...sample.position)).normalize();
        return new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...sample.quaternion)).distanceTo(desired);
      });
      return { take, aimErrors, startTarget: cameraLockTarget(project, clip.start, lock),
        endTarget: cameraLockTarget(project, clip.start + take.duration, lock) };
    });
    expect(recorded.take.recording.source).toBe('phone');
    expect(recorded.take.samples.length).toBeGreaterThan(10);
    expect(recorded.take.samples.at(-1)!.position).not.toEqual(recorded.take.samples[0].position);
    expect(recorded.endTarget).not.toEqual(recorded.startTarget);
    expect(Math.max(...recorded.aimErrors)).toBeLessThan(1e-6);
    expect(recorded.take.startingTransform.cameraLock).toBeUndefined();
    const stoppedPreviews = previews;
    await expect.poll(() => previews).toBeGreaterThan(stoppedPreviews + 1);
    expect(errors).toEqual([]);
  } finally {
    clearInterval(timer); socket.close();
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});
