import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { Project } from '../../src/core/project';
import type { EditorState } from '../../src/core/store';
import type { PhoneMapping } from '../../src/scene/phoneCamera';

declare global { interface Window { desktopRecordingProject?: Project } }

async function scene(page: Page): Promise<EditorState> {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}

interface PhoneSnapshot {
  id: string;
  state: ReturnType<PhoneMapping['controller']['get']>;
  pose: ReturnType<PhoneMapping['controller']['pose']>;
  pov: ReturnType<PhoneMapping['controller']['pov']>;
}

async function phones(page: Page): Promise<PhoneSnapshot[]> {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneMappings } = await import(path);
    return phoneMappings.get().map((mapping: PhoneMapping) => ({ id: mapping.id, state: mapping.controller.get(),
      pose: mapping.controller.pose(), pov: mapping.controller.pov() }));
  });
}

async function connectPhone(page: Page, id: string) {
  const mapping = (await phones(page)).find(phone => phone.id === id)!;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${mapping.state.pairing!.code}`);
  await once(socket, 'open');
  let sequence = 0, position = [0, 0, 0], quaternion = [0, 0, 0, 1], frames = 0, preview = '';
  socket.on('message', (data, binary) => {
    if (!binary) return;
    const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    preview = bytes.toString('base64'); frames++;
  });
  const timer = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence,
      time: sequence / 30, tracking: 'normal', position, quaternion }));
  }, 34);
  const sender = {
    pose(next: number[], rotation = [0, 0, 0, 1]) { position = next; quaternion = rotation; },
    frames: () => frames, preview: () => preview,
    async control(action: 'align' | 'record' | 'stop' | 'pause' | 'resume') {
      socket.send(JSON.stringify({ type: 'control', action }));
      const expected = action === 'align' ? { aligned: true } : action === 'record' ? { recording: true }
        : action === 'pause' ? { paused: true } : action === 'resume' ? { aligned: true, paused: false }
        : { aligned: false, recording: false };
      await expect.poll(async () => (await phones(page)).find(phone => phone.id === id)!.state).toMatchObject(expected);
    },
    close() { clearInterval(timer); socket.close(); },
  };
  try {
    await expect.poll(async () => (await phones(page)).find(phone => phone.id === id)!.state.tracking).toBe('normal');
    socket.send(JSON.stringify({ type: 'settings', translationScale: 1 }));
    await expect.poll(async () => (await phones(page)).find(phone => phone.id === id)!.state.translationScale).toBe(1);
    return sender;
  } catch (error) { sender.close(); throw error; }
}

async function pairPov(page: Page, cameraBeforeAlignment = false) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  if (cameraBeforeAlignment) await page.getByRole('button', { name: 'Add scene camera', exact: true }).click();
  await expect.poll(async () => !!(await phones(page))[0].state.pairing).toBe(true);
  const id = (await phones(page))[0].id;
  // This simulated phone consumes JPEG packets and has no WebRTC receiver.
  await page.evaluate(async id => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneMappings } = await import(path);
    await phoneMappings.get().find((mapping: PhoneMapping) => mapping.id === id)!.controller.configurePreview('jpeg');
  }, id);
  const sender = await connectPhone(page, id);
  await sender.control('align');
  return { id, sender };
}

async function cameraPose(page: Page, id: string) {
  return page.evaluate(async id => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { sample } = await import(projectPath);
    const { project, time } = studio.get();
    return { position: sample(project, 'model', 'position', time, id), rotation: sample(project, 'model', 'rotation', time, id) };
  }, id);
}

async function settledCameraFrame(page: Page) {
  const frame = page.getByLabel('Camera frame', { exact: true });
  const pane = page.getByRole('region', { name: 'Camera pane', exact: true });
  await expect(frame).toBeVisible(); await expect(pane).toBeVisible();
  let previous: number[] | undefined, stable = 0;
  await expect.poll(async () => {
    const bounds = (await frame.boundingBox())!, area = (await pane.boundingBox())!;
    const current = [bounds.x, bounds.y, bounds.width, bounds.height, area.x, area.width];
    stable = previous && current.every((value, index) => Math.abs(value - previous![index]) < .5) ? stable + 1 : 0;
    previous = current;
    return stable >= 2 && bounds.width > 20 && bounds.x >= area.x - 1
      && bounds.x + bounds.width <= area.x + area.width + 1;
  }, { intervals: [100, 100, 100, 200] }).toBe(true);
  return (await frame.boundingBox())!;
}

async function pilot(page: Page, keys: string[] = ['w', 'e']) {
  const canvas = page.getByLabel('Interactive 3D character viewport', { exact: true });
  const frame = await settledCameraFrame(page);
  // Desktop input belongs to the right-hand camera pane; the left pane stays phone-controlled.
  await page.mouse.click(frame.x + frame.width * .45, frame.y + frame.height * .5);
  await expect(canvas).toBeFocused();
  for (const key of keys) await page.keyboard.down(key);
  try { await page.waitForTimeout(250); }
  finally { for (const key of keys) await page.keyboard.up(key); }
  await page.mouse.move(frame.x + frame.width * .3, frame.y + frame.height * .55);
  await page.mouse.down();
  try { await page.mouse.move(frame.x + frame.width * .5, frame.y + frame.height * .67, { steps: 8 }); }
  finally { await page.mouse.up(); }
}

async function cameraFrameCrop(page: Page) {
  return page.getByLabel('Camera frame', { exact: true }).evaluate(element => {
    const frame = element.getBoundingClientRect();
    const canvas = element.closest('.viewport')?.querySelector('canvas') ?? document.querySelector('canvas[aria-label="Interactive 3D character viewport"]');
    if (!canvas) throw new Error('Viewport canvas is missing');
    const bounds = canvas.getBoundingClientRect();
    return { x: frame.x - bounds.x, y: frame.y - bounds.y, width: frame.width, height: frame.height };
  });
}

async function pixelDifference(page: Page, first: string, second: string,
  crop?: { x: number; y: number; width: number; height: number }) {
  return page.evaluate(async ({ first, second, crop }) => {
    async function pixels(source: string, frame?: typeof crop) {
      const image = new Image(); image.src = source; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 36;
      const context = canvas.getContext('2d')!;
      const area = frame ?? { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
      context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, 64, 36);
      return context.getImageData(0, 0, 64, 36).data;
    }
    const a = await pixels(first), b = await pixels(second, crop);
    let total = 0, count = 0;
    // A crop isolates the camera pane from the separately rendered POV pane.
    for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) for (let channel = 0; channel < 3; channel++) {
      const index = (y * 64 + x) * 4 + channel; total += Math.abs(a[index] - b[index]); count++;
    }
    return total / count;
  }, { first, second, crop });
}

test('one live POV phone can add and pilot a stationary desktop camera while its JPEG feed retains the character view', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { id: phoneId, sender } = await pairPov(page);
  try {
    // Freeze breathing/bounce while comparing preview pixels across desktop navigation.
    await sender.control('pause');
    const original = (await scene(page)).project, initialPhone = (await phones(page))[0];
    expect(original.camera).toBeUndefined(); expect(original.cameras ?? []).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Add scene camera', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Add scene camera', exact: true }).click();
    const camera = (await scene(page)).project.cameras![0];
    expect((await phones(page)).map(phone => phone.id)).toEqual([phoneId]);
    await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toHaveValue('pov');
    await expect(page.getByRole('combobox', { name: 'POV character', exact: true })).toHaveValue('humanoid');
    const starting = await cameraPose(page, camera.id);
    const beforeFrames = sender.frames();
    await expect.poll(sender.frames).toBeGreaterThan(beforeFrames + 2);
    const phonePreview = sender.preview();

    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(camera.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    await expect(viewport.getByRole('separator', { name: 'Resize POV and camera views', exact: true })).toBeVisible();
    expect((await settledCameraFrame(page)).width).toBeGreaterThan(300);
    await expect(viewport.getByRole('region', { name: 'Character POV pane', exact: true })).toBeVisible();
    await pilot(page);
    await expect.poll(async () => (await cameraPose(page, camera.id)).position).not.toEqual(starting.position);
    const saved = await cameraPose(page, camera.id);
    expect(saved.rotation).not.toEqual(starting.rotation);
    const savedProject = (await scene(page)).project;
    expect(savedProject.tracks.every(track => track.objectId === camera.id)).toBe(true);
    expect(savedProject.objects).toEqual(original.objects);
    expect(savedProject.camera).toBeUndefined();
    const livePhone = (await phones(page))[0];
    expect(livePhone.state.connected).toBe(true); expect(livePhone.state.aligned).toBe(true);
    expect(livePhone.state.targetId).toBe(initialPhone.state.targetId);
    expect(livePhone.pov).toEqual({ ...initialPhone.pov, time: livePhone.pov!.time,
      view: { ...initialPhone.pov!.view, time: livePhone.pov!.view.time } });

    const movedFrames = sender.frames();
    await expect.poll(sender.frames).toBeGreaterThan(movedFrames + 2);
    expect(await pixelDifference(page, `data:image/jpeg;base64,${phonePreview}`, `data:image/jpeg;base64,${sender.preview()}`)).toBeLessThan(.1);
    const canvas = viewport.getByLabel('Interactive 3D character viewport', { exact: true });
    const screenshot = await canvas.screenshot();
    const crop = await cameraFrameCrop(page);
    expect(await pixelDifference(page, `data:image/jpeg;base64,${sender.preview()}`, `data:image/png;base64,${screenshot.toString('base64')}`, crop)).toBeGreaterThan(2);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
    expect((await scene(page)).project).toEqual(savedProject);

    await sender.control('resume');
    sender.pose([.2, .7, -.1], [0, Math.sin(.2), 0, Math.cos(.2)]);
    await expect.poll(async () => (await phones(page))[0].pov!.position).not.toEqual(initialPhone.pov!.position);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
    await viewport.getByRole('combobox', { name: 'Desktop camera', exact: true }).selectOption('');
    await expect(viewport.locator('.pov-view-label')).toHaveText('Character POV');
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeHidden();
    await viewport.getByRole('combobox', { name: 'Desktop camera', exact: true }).selectOption(camera.id);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
    await viewport.getByRole('button', { name: 'Close split view', exact: true }).click();
    await page.getByRole('button', { name: 'Add scene camera', exact: true }).click();
    const added = (await scene(page)).project.cameras!.find(view => view.id !== camera.id)!;
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(added.id);
    await settledCameraFrame(page);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
    expect((await phones(page))[0].state).toMatchObject({ connected: true, aligned: true, targetId: initialPhone.state.targetId });
    expect(errors).toEqual([]);
  } finally { sender.close(); }
});

test('desktop piloting during POV recording preserves the take project and saves its camera change as a separate undo step', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { sender } = await pairPov(page);
  try {
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    // Camera view creates an independent camera even when no scene camera was added first.
    await viewport.getByRole('button', { name: 'Camera view', exact: true }).click();
    const original = (await scene(page)).project, camera = original.cameras![0];
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(camera.id);
    const initial = await cameraPose(page, camera.id), undoCount = (await scene(page)).undoCount;
    await sender.control('record');
    await page.evaluate(async () => {
      const path = '/src/core/store.ts'; window.desktopRecordingProject = (await import(path)).studio.get().project;
    });
    await expect(page.getByRole('button', { name: 'Add scene camera', exact: true })).toBeDisabled();
    await pilot(page);
    sender.pose([.3, .8, -.2], [0, Math.sin(.15), 0, Math.cos(.15)]);
    await expect.poll(async () => (await phones(page))[0].pov!.headRotation).not.toEqual([0, 0, 0]);
    expect((await scene(page)).project).toEqual(original);
    expect(await cameraPose(page, camera.id)).toEqual(initial);
    expect(await page.evaluate(async () => {
      const path = '/src/core/store.ts'; return (await import(path)).studio.get().project === window.desktopRecordingProject;
    })).toBe(true);

    await sender.control('stop');
    await expect.poll(async () => (await scene(page)).project.tracks.some(track => track.objectId === camera.id)).toBe(true);
    const saved = (await scene(page)).project, take = saved.clips![0];
    expect(take.name).toBe('Phone POV take'); expect(take.objectId).toBe('humanoid');
    expect(take.tracks.find(track => track.channel === 'position')!.keys.at(-1)!.value)
      .not.toEqual(take.tracks.find(track => track.channel === 'position')!.keys[0].value);
    expect((await scene(page)).undoCount).toBe(undoCount + 2);
    expect(await cameraPose(page, camera.id)).not.toEqual(initial);
    expect(saved.objects).toEqual(original.objects); expect(saved.cameras).toEqual(original.cameras);
    // Re-aligning an extra-only scene still allows its saved camera without creating a main camera.
    await sender.control('align');
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(camera.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    expect((await scene(page)).project.camera).toBeUndefined();
    await sender.control('stop');
    expect((await scene(page)).project).toEqual(saved);
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await scene(page)).project.clips).toEqual(saved.clips);
    expect((await scene(page)).project.tracks).toEqual(original.tracks);
    expect(await cameraPose(page, camera.id)).toEqual(initial);
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await scene(page)).project).toEqual(original);
    expect(errors).toEqual([]);
  } finally { sender.close(); }
});

test('aligning with an extra-only camera opens its editable split pane and realignment reopens a closed split', async ({ page }) => {
  const { sender } = await pairPov(page, true);
  try {
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    const camera = (await scene(page)).project.cameras![0];
    const picker = viewport.getByRole('combobox', { name: 'Desktop camera', exact: true });
    await expect(picker).toHaveValue(camera.id);
    expect((await settledCameraFrame(page)).width).toBeGreaterThan(300);
    await viewport.getByRole('button', { name: 'Shrink camera preview', exact: true }).click();
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toContainText('72%');
    await viewport.getByRole('button', { name: 'Close split view', exact: true }).click();
    await expect(viewport.getByRole('region', { name: 'Camera pane', exact: true })).toBeHidden();
    await sender.control('stop');
    await expect.poll(async () => (await scene(page)).phoneControl).toBe(false);
    await sender.control('align');
    await expect(picker).toHaveValue(camera.id);
    const initial = await cameraPose(page, camera.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toContainText('100%');
    await pilot(page, ['a']);
    await expect.poll(async () => (await cameraPose(page, camera.id)).position).not.toEqual(initial.position);
    expect((await scene(page)).project.camera).toBeUndefined();
    expect((await scene(page)).project.cameras).toHaveLength(1);
    expect((await phones(page))[0].state.targetId).toBe('humanoid');
    expect((await phones(page))[0].state.connected).toBe(true);
    expect((await phones(page))[0].state.aligned).toBe(true);
  } finally { sender.close(); }
});

test('the default camera split resizes while POV input and phone preview remain independent', async ({ page }, testInfo) => {
  const { sender } = await pairPov(page, true);
  try {
    await sender.control('pause');
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    const divider = viewport.getByRole('separator', { name: 'Resize POV and camera views', exact: true });
    const povPane = viewport.getByRole('region', { name: 'Character POV pane', exact: true });
    const cameraPane = viewport.getByRole('region', { name: 'Camera pane', exact: true });
    const phonePanel = page.getByRole('complementary', { name: 'Phone mapping', exact: true });
    const open = viewport.getByRole('button', { name: 'Open split view', exact: true });
    const panelBounds = (await phonePanel.boundingBox())!;
    await expect(open).toBeHidden();
    await expect(divider).toBeVisible();
    await expect(povPane).toBeVisible(); await expect(cameraPane).toBeVisible();
    await expect(viewport.locator('canvas')).toHaveCount(1);
    const camera = (await scene(page)).project.cameras![0], initial = await cameraPose(page, camera.id);
    await expect.poll(async () => {
      const left = (await povPane.boundingBox())!, right = (await cameraPane.boundingBox())!;
      return Math.abs(left.width - right.width);
    }).toBeLessThan(3);
    const initialFrame = await settledCameraFrame(page);
    const closeBounds = (await viewport.getByRole('button', { name: 'Close split view', exact: true }).boundingBox())!;
    expect(initialFrame.x + initialFrame.width).toBeLessThanOrEqual(panelBounds.x + 1);
    expect(closeBounds.x + closeBounds.width).toBeLessThanOrEqual(panelBounds.x + 1);
    await page.screenshot({ path: testInfo.outputPath('split-view-desktop.png') });
    const beforeFrames = sender.frames();
    await expect.poll(sender.frames).toBeGreaterThan(beforeFrames + 2);
    const preview = sender.preview();

    const canvas = viewport.getByLabel('Interactive 3D character viewport', { exact: true });
    const renderedSplit = await canvas.screenshot(), shadingProject = (await scene(page)).project;
    const wireframe = viewport.getByRole('button', { name: 'Wireframe', exact: true });
    await expect(wireframe).toBeEnabled();
    expect(await wireframe.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.closest('button') === element;
    })).toBe(true);
    await wireframe.click();
    await expect(viewport).toHaveAttribute('data-render-mode', 'wireframe');
    const wireframeFrames = sender.frames();
    await expect.poll(sender.frames).toBeGreaterThan(wireframeFrames + 2);
    expect(await pixelDifference(page, `data:image/jpeg;base64,${preview}`, `data:image/jpeg;base64,${sender.preview()}`)).toBeGreaterThan(2);
    const wireframeSplit = await canvas.screenshot();
    expect(await pixelDifference(page, `data:image/png;base64,${renderedSplit.toString('base64')}`,
      `data:image/png;base64,${wireframeSplit.toString('base64')}`)).toBeGreaterThan(2);
    await viewport.getByRole('button', { name: 'Rendered', exact: true }).click();
    await expect(viewport).toHaveAttribute('data-render-mode', 'rendered');
    const restoredFrames = sender.frames();
    await expect.poll(sender.frames).toBeGreaterThan(restoredFrames + 2);
    expect(await pixelDifference(page, `data:image/jpeg;base64,${preview}`, `data:image/jpeg;base64,${sender.preview()}`)).toBeLessThan(.1);
    expect((await scene(page)).project).toEqual(shadingProject);

    const dividerBounds = (await divider.boundingBox())!;
    const leftBeforeDrag = (await povPane.boundingBox())!, rightBeforeDrag = (await cameraPane.boundingBox())!;
    await page.mouse.move(dividerBounds.x + dividerBounds.width / 2, dividerBounds.y + dividerBounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBeforeDrag.x + (leftBeforeDrag.width + rightBeforeDrag.width) * .62,
      dividerBounds.y + dividerBounds.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(58);
    const savedRatio = await divider.getAttribute('aria-valuenow');
    await divider.focus(); await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeLessThan(Number(savedRatio));
    await page.keyboard.press('Enter');
    await expect(divider).toHaveAttribute('aria-valuenow', '50');
    await page.keyboard.press('ArrowRight');
    const reopenedRatio = await divider.getAttribute('aria-valuenow');
    const frame = await settledCameraFrame(page);
    const right = (await cameraPane.boundingBox())!;
    expect(frame.x).toBeGreaterThanOrEqual(right.x - 1);
    expect(frame.x + frame.width).toBeLessThanOrEqual(right.x + right.width + 1);
    expect(frame.width / frame.height).toBeCloseTo(16 / 9, 1);

    const left = (await povPane.boundingBox())!;
    await page.mouse.click(left.x + left.width * .45, left.y + left.height * .5);
    await page.keyboard.down('w'); await page.waitForTimeout(150); await page.keyboard.up('w');
    await page.mouse.move(left.x + left.width * .35, left.y + left.height * .5);
    await page.mouse.down();
    await page.mouse.move(left.x + left.width * .6, left.y + left.height * .65, { steps: 8 });
    await page.mouse.up();
    expect(await cameraPose(page, camera.id)).toEqual(initial);
    const resizedFrames = sender.frames();
    await expect.poll(sender.frames).toBeGreaterThan(resizedFrames + 2);
    expect(await pixelDifference(page, `data:image/jpeg;base64,${preview}`, `data:image/jpeg;base64,${sender.preview()}`)).toBeLessThan(.1);

    await viewport.getByRole('button', { name: 'Close split view', exact: true }).click();
    await expect(divider).toBeHidden(); await expect(cameraPane).toBeHidden();
    await sender.control('resume');
    const closedFrames = sender.frames(), beforeMovingPhone = (await phones(page))[0].pov!.position;
    sender.pose([.1, .5, -.2]);
    await expect.poll(async () => (await phones(page))[0].pov!.position).not.toEqual(beforeMovingPhone);
    await expect.poll(sender.frames).toBeGreaterThan(closedFrames + 2);
    await expect(divider).toBeHidden(); await expect(cameraPane).toBeHidden();
    const openBounds = (await open.boundingBox())!;
    expect(openBounds.x + openBounds.width).toBeLessThanOrEqual(panelBounds.x + 1);
    await viewport.getByRole('button', { name: 'Open split view', exact: true }).click();
    await expect(divider).toHaveAttribute('aria-valuenow', reopenedRatio!);
    await viewport.getByRole('button', { name: 'Phone POV', exact: true }).click();
    await expect(divider).toBeHidden();
    await viewport.getByRole('button', { name: 'Open split view', exact: true }).click();
    await page.setViewportSize({ width: 600, height: 860 });
    await expect.poll(async () => {
      const left = (await povPane.boundingBox())!, right = (await cameraPane.boundingBox())!;
      return left.width > 0 && right.width > 0 && left.x < right.x && Math.abs(left.x + left.width - right.x) < 3
        && right.x + right.width <= 601;
    }).toBe(true);
    await settledCameraFrame(page);
    await page.screenshot({ path: testInfo.outputPath('split-view-mobile.png') });
    expect(await cameraPose(page, camera.id)).toEqual(initial);
  } finally { sender.close(); }
});

test('closing, reopening and switching the phone sidebar keeps POV tracking and JPEG preview live until Disconnect', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { id, sender } = await pairPov(page, true);
  try {
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    const panel = page.getByRole('complementary', { name: 'Phone mapping', exact: true });
    const output = page.getByRole('complementary', { name: 'Output workflow', exact: true });
    const camera = (await scene(page)).project.cameras![0], initial = (await phones(page))[0];
    let movement = 0;
    async function expectLiveSession() {
      const before = (await phones(page))[0].pov!.position, frames = sender.frames();
      sender.pose([++movement * .1, .6, -.2]);
      await expect.poll(async () => (await phones(page))[0].pov?.position).not.toEqual(before);
      await expect.poll(sender.frames).toBeGreaterThan(frames + 2);
      const live = (await phones(page))[0];
      expect(live.id).toBe(id);
      expect(live.state).toMatchObject({ connected: true, aligned: true, tracking: 'normal', mode: 'pov',
        targetId: initial.state.targetId, pairing: initial.state.pairing });
      expect((await scene(page)).phoneControl).toBe(true);
      await expect(viewport.getByRole('region', { name: 'Camera pane', exact: true })).toBeVisible();
      await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(camera.id);
    }

    await panel.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await expect(panel).toBeHidden();
    await expectLiveSession();
    const beforePilot = await cameraPose(page, camera.id);
    await pilot(page, ['d']);
    await expect.poll(async () => (await cameraPose(page, camera.id)).position).not.toEqual(beforePilot.position);
    await expectLiveSession();
    const saved = (await scene(page)).project;

    await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
    await expect(panel).toBeVisible();
    expect((await phones(page))[0].state).toMatchObject({ aligned: true, recording: false, tracking: 'normal' });
    await expectLiveSession();
    await page.getByRole('button', { name: 'Output', exact: true }).click();
    await expect(panel).toBeHidden(); await expect(output).toBeVisible();
    await expectLiveSession();
    await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
    await expect(output).toBeHidden(); await expect(panel).toBeVisible();
    await expectLiveSession();
    expect((await scene(page)).project).toEqual(saved);

    await panel.getByRole('button', { name: 'Disconnect phone', exact: true }).click();
    await expect.poll(async () => (await phones(page))[0].state).toMatchObject({ connected: false, aligned: false,
      recording: false, tracking: 'waiting', pairing: null });
    expect((await phones(page))[0].pov).toBeUndefined();
    expect((await scene(page)).phoneControl).toBe(false);
    expect((await scene(page)).project).toEqual(saved);
    await expect(panel.getByRole('button', { name: 'Retry pairing', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { sender.close(); }
});

test('Output locks saved generation metadata during POV recording and its Stop control saves the take', async ({ page }) => {
  const { sender } = await pairPov(page, true);
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
    await page.route('**/api/assets/pov-output-*/file', route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.route('**/api/assets/pov-output-guide/*-frame', route => route.fulfill({ json: {
      id: 'pov-output-reference', mimeType: 'image/png', size: png.length, role: 'reference', createdAt: new Date().toISOString(),
    } }));
    await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', proposalsPath = '/src/core/proposals.ts';
      const { studio } = await import(storePath), { sceneSignature } = await import(proposalsPath);
      studio.generation({ guideAssetId: 'pov-output-guide', sourceSignature: sceneSignature(studio.get().project),
        instructions: 'Preserve the recorded character performance', videoModel: 'seedance-mini', videoResolution: '480p',
        imageAssetIds: ['pov-output-reference', 'pov-output-baseline'], uploadedImageAssetIds: ['pov-output-reference'],
        referenceAssetIds: ['pov-output-reference'], imageSources: { 'pov-output-baseline': 'pov-output-guide' } });
    });
    const original = (await scene(page)).project, initialPhone = (await phones(page))[0];
    await sender.control('record');
    await page.evaluate(async () => {
      const path = '/src/core/store.ts'; window.desktopRecordingProject = (await import(path)).studio.get().project;
    });
    await page.getByRole('button', { name: 'Output', exact: true }).click();
    const output = page.getByRole('complementary', { name: 'Output workflow', exact: true });
    await expect(output).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Phone mapping', exact: true })).toBeHidden();
    await expect(output.getByRole('textbox', { name: 'Video instructions', exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Optimize video direction prompt', exact: true })).toBeDisabled();
    await expect(output.getByRole('combobox', { name: 'Video model', exact: true })).toBeDisabled();
    await expect(output.getByRole('combobox', { name: 'Video resolution', exact: true })).toBeDisabled();
    await expect(output.getByRole('checkbox', { name: 'Use for video', exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Upload images', exact: true })).toBeDisabled();
    await expect(output.getByLabel('Upload reference images', { exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Remove image 1', exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Remove video reference 1', exact: true })).toBeDisabled();
    await output.locator('.output-baseline-disclosure > summary').click();
    await expect(output.getByRole('button', { name: 'Use image 2 as baseline', exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Remove image 2', exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Generate images', exact: true })).toBeDisabled();
    await expect(output.getByRole('button', { name: 'Generate video', exact: true })).toBeDisabled();

    const before = (await phones(page))[0].pov!.position, frames = sender.frames();
    sender.pose([.3, .8, -.2], [0, Math.sin(.15), 0, Math.cos(.15)]);
    await expect.poll(async () => (await phones(page))[0].pov!.position).not.toEqual(before);
    await expect.poll(sender.frames).toBeGreaterThan(frames + 2);
    await expect.poll(async () => (await phones(page))[0].state.elapsed).toBeGreaterThan(.4);
    expect((await phones(page))[0].state).toMatchObject({ connected: true, aligned: true, recording: true,
      pairing: initialPhone.state.pairing });
    expect((await scene(page)).project).toEqual(original);
    expect(await page.evaluate(async () => {
      const path = '/src/core/store.ts'; return (await import(path)).studio.get().project === window.desktopRecordingProject;
    })).toBe(true);
    await output.getByRole('button', { name: 'Stop phone control', exact: true }).click();
    await expect.poll(async () => (await phones(page))[0].state.recording).toBe(false);
    const saved = (await scene(page)).project, take = saved.clips![0];
    expect(saved.clips).toHaveLength(1);
    expect(take.name).toBe('Phone POV take'); expect(take.objectId).toBe('humanoid');
    const positions = take.tracks.find(track => track.target === 'model' && track.channel === 'position')!.keys;
    expect(positions.length).toBeGreaterThan(3);
    expect(positions.at(-1)!.value).not.toEqual(positions[0].value);
    expect(saved.generation).toEqual(original.generation);
    expect(saved.objects).toEqual(original.objects); expect(saved.cameras).toEqual(original.cameras);
    expect((await scene(page)).phoneControl).toBe(false);
    expect((await phones(page))[0].state).toMatchObject({ connected: true, aligned: false, pairing: initialPhone.state.pairing });
    await expect(output.getByRole('textbox', { name: 'Video instructions', exact: true })).toBeEnabled();
    await expect(output.getByRole('combobox', { name: 'Video model', exact: true })).toBeEnabled();
    await expect(output.getByRole('combobox', { name: 'Video resolution', exact: true })).toBeEnabled();
  } finally { sender.close(); }
});

test('opening another project disconnects a live POV session even when its sidebar is closed', async ({ page }) => {
  const { sender } = await pairPov(page, true);
  try {
    const originalId = (await scene(page)).project.id;
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await expect.poll(async () => (await phones(page))[0].state.connected).toBe(true);
    await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath), { makeProject } = await import(projectPath);
      studio.openProject(makeProject());
    });
    expect((await scene(page)).project.id).not.toBe(originalId);
    await expect.poll(async () => (await phones(page))[0].state).toMatchObject({ connected: false, aligned: false,
      recording: false, tracking: 'waiting', pairing: null });
    expect((await phones(page))[0].pov).toBeUndefined();
    expect((await scene(page)).phoneControl).toBe(false);
  } finally { sender.close(); }
});

test('leaving the editor during a POV recording disconnects the phone and saves the partial take', async ({ page }) => {
  const { sender } = await pairPov(page, true);
  try {
    const original = (await scene(page)).project, start = (await phones(page))[0].pov!.position;
    const camera = original.cameras![0], initialCamera = await cameraPose(page, camera.id);
    await sender.control('record');
    await expect.poll(async () => (await phones(page))[0].state.elapsed).toBeGreaterThan(.15);
    sender.pose([.4, .7, -.2], [0, Math.sin(.2), 0, Math.cos(.2)]);
    await expect.poll(async () => (await phones(page))[0].pov!.position).not.toEqual(start);
    await pilot(page, ['d']);
    expect((await scene(page)).project).toEqual(original);
    expect(await cameraPose(page, camera.id)).toEqual(initialCamera);
    await expect.poll(async () => (await phones(page))[0].state.elapsed).toBeGreaterThan(.4);
    await page.evaluate(() => { location.hash = ''; });
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toBeHidden();
    await expect.poll(async () => (await phones(page))[0].state).toMatchObject({ connected: false, aligned: false,
      recording: false, tracking: 'waiting', pairing: null });
    const saved = (await scene(page)).project;
    expect((await scene(page)).phoneControl).toBe(false);
    expect(saved.clips).toHaveLength(1);
    const take = saved.clips![0], positionKeys = take.tracks.find(track => track.target === 'model' && track.channel === 'position')!.keys;
    expect(take.name).toBe('Phone POV take'); expect(take.objectId).toBe('humanoid');
    expect(positionKeys.length).toBeGreaterThan(3);
    expect(positionKeys.at(-1)!.value).not.toEqual(positionKeys[0].value);
    expect(saved.objects).toEqual(original.objects); expect(saved.cameras).toEqual(original.cameras);
    expect(saved.tracks.length).toBeGreaterThan(0);
    expect(saved.tracks.every(track => track.objectId === camera.id)).toBe(true);
    expect(await cameraPose(page, camera.id)).not.toEqual(initialCamera);
    await page.evaluate(() => { location.hash = 'editor'; });
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toBeVisible();
    expect((await scene(page)).project).toEqual(saved);
    await expect(page.getByRole('button', { name: 'Retry pairing', exact: true })).toBeVisible();
  } finally { sender.close(); }
});

test('a phone-controlled camera is viewable in the split pane but only independent cameras can be piloted', async ({ page }) => {
  const { id: firstId, sender: firstSender } = await pairPov(page);
  let secondSender: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    await page.getByRole('button', { name: 'Add scene camera', exact: true }).click();
    const owned = (await scene(page)).project.cameras![0];
    await page.getByRole('button', { name: 'Add phone', exact: true }).click();
    await expect.poll(async () => (await phones(page)).length).toBe(2);
    const secondId = (await phones(page))[1].id;
    await expect.poll(async () => !!(await phones(page))[1].state.pairing).toBe(true);
    await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('secondary');
    await page.getByRole('combobox', { name: 'Mapped scene camera', exact: true }).selectOption(owned.id);
    secondSender = await connectPhone(page, secondId);
    await secondSender.control('align');
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    const picker = viewport.getByRole('combobox', { name: 'Desktop camera', exact: true });
    await expect(picker.locator(`option[value="${owned.id}"]`)).toHaveCount(1);
    await viewport.getByRole('button', { name: 'Camera view', exact: true }).click();
    await picker.selectOption(owned.id);
    await expect(viewport.getByRole('separator', { name: 'Resize POV and camera views', exact: true })).toBeVisible();
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    const originalPhonePose = (await phones(page))[1].pose!;
    await pilot(page, ['d']);
    await page.mouse.wheel(0, 150);
    expect((await scene(page)).project.tracks).toHaveLength(0);
    const currentOwnedPose = (await phones(page))[1].pose!;
    expect(currentOwnedPose).toEqual({ ...originalPhonePose, time: currentOwnedPose.time });
    // Scene creation goes through the ordinary studio API because the current live mapping is locked.
    await page.evaluate(async () => {
      const path = '/src/core/store.ts'; (await import(path)).studio.addSceneCamera();
    });
    const independent = (await scene(page)).project.cameras!.find(camera => camera.id !== owned.id)!;
    expect(independent).toBeDefined(); await picker.selectOption(independent.id);
    await expect(picker).toHaveValue(independent.id);
    await pilot(page, ['d']);
    expect((await scene(page)).project.tracks.every(track => track.objectId === independent.id)).toBe(true);
    const currentPhonePose = (await phones(page))[1].pose!;
    expect(currentPhonePose).toEqual({ ...originalPhonePose, time: currentPhonePose.time });
    secondSender.pose([.2, .1, -.3]);
    await expect.poll(async () => (await phones(page))[1].pose!.position).not.toEqual(originalPhonePose.position);
    expect((await phones(page))[1].state.targetId).toBe(owned.id);
    expect((await phones(page))[0].id).toBe(firstId); expect((await phones(page))[0].state.aligned).toBe(true);
  } finally { firstSender.close(); secondSender?.close(); }
});
