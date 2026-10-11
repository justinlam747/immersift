import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import jsQR from 'jsqr';
import { phonePairingCodeSchema } from '../../src/core/phonePairing';
import { defaultCameraLens } from '../../src/core/cameraOptics';
import type { PhoneEvent } from '../../src/core/phoneProtocol';
import type { AnimationClip, SceneCamera } from '../../src/core/project';
import type { EditorState } from '../../src/core/store';
import type { PhoneMapping } from '../../src/scene/phoneCamera';

async function scene(page: Page): Promise<EditorState> {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}

async function mappings(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneMappings } = await import(path);
    return phoneMappings.get().map((mapping: PhoneMapping) => ({ id: mapping.id, name: mapping.name,
      state: mapping.controller.get(), pose: mapping.controller.pose(), pov: mapping.controller.pov() }));
  });
}

async function mappedPhone(page: Page, id: string) {
  return (await mappings(page)).find((mapping: { id: string }) => mapping.id === id)!;
}

async function expectPhonePickerFits(panel: ReturnType<Page['getByRole']>) {
  const picker = panel.getByRole('combobox', { name: 'Mapped phone', exact: true });
  const pickerBounds = await picker.boundingBox(), addBounds = await panel.getByRole('button', { name: 'Add phone', exact: true }).boundingBox();
  expect(pickerBounds!.x + pickerBounds!.width).toBeLessThanOrEqual(addBounds!.x);
  const selection = await picker.evaluate(select => {
    const style = getComputedStyle(select), icon = getComputedStyle(select, '::picker-icon');
    const text = select.querySelector('selectedcontent')?.getBoundingClientRect();
    return { customizable: style.appearance === 'base-select', textRight: text?.right ?? 0, textWidth: text?.width ?? 0,
      reservedRight: select.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(icon.width) - parseFloat(icon.marginRight) };
  });
  if (selection.customizable) {
    expect(selection.textWidth).toBeGreaterThan(0);
    expect(selection.textRight, 'long phone names must leave room for the dropdown chevron').toBeLessThanOrEqual(selection.reservedRight + 1);
  }
}

async function openMapping(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts'; (await import(path)).studio.addCamera({ position: [4, 2, 6], rotation: [-10, 25, 0] });
  });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Phone mapping', exact: true });
  await expect(panel.getByRole('heading', { name: 'Phone mapping', exact: true })).toBeVisible();
  await expect(panel.getByRole('img', { name: 'iPhone pairing QR code', exact: true })).toBeVisible();
  return panel;
}

async function readQR(page: Page) {
  const pixels = await page.getByRole('img', { name: 'iPhone pairing QR code', exact: true }).evaluate(async svg => {
    const image = new Image(); image.src = `data:image/svg+xml;base64,${btoa(new XMLSerializer().serializeToString(svg))}`;
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = 432; canvas.height = 432;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0, 432, 432);
    return Array.from(context.getImageData(0, 0, 432, 432).data);
  });
  const decoded = jsQR(new Uint8ClampedArray(pixels), 432, 432);
  expect(decoded, 'the rendered pairing QR must decode').not.toBeNull();
  return phonePairingCodeSchema.parse(JSON.parse(decoded!.data));
}

async function sender(page: Page, id: string) {
  const mapping = await mappedPhone(page, id);
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${mapping.state.pairing!.code}`);
  await once(socket, 'open');
  let sequence = 0, position = [0, 0, 0], quaternion = [0, 0, 0, 1];
  const timer = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence,
      time: sequence / 30, tracking: 'normal', position, quaternion }));
  }, 34);
  const result = {
    pose(next: number[], rotation = [0, 0, 0, 1]) { position = next; quaternion = rotation; },
    control(message: Extract<PhoneEvent, { type: 'control' }>) { socket.send(JSON.stringify(message)); },
    close() { clearInterval(timer); socket.close(); },
  };
  try {
    await expect.poll(async () => (await mappedPhone(page, id)).state.tracking).toBe('normal');
    socket.send(JSON.stringify({ type: 'settings', translationScale: 1 }));
    await expect.poll(async () => (await mappedPhone(page, id)).state.translationScale).toBe(1);
    return result;
  } catch (error) { result.close(); throw error; }
}

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));

for (const mobile of [false, true]) test(`phone mapping pairs independent QR sessions with a compact ${mobile ? 'mobile' : 'desktop'} panel`, async ({ page }) => {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const panel = await openMapping(page), initial = (await scene(page)).project;
  const role = panel.getByRole('combobox', { name: 'Phone role', exact: true });
  await expect(role).toHaveValue('camera');
  expect(await role.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
    .toEqual(['pov', 'camera', 'secondary']);
  await role.selectOption('pov');
  await expect(panel.getByRole('combobox', { name: 'POV character', exact: true })).toHaveValue('humanoid');
  await role.selectOption('camera');
  await panel.getByRole('button', { name: 'Add scene camera', exact: true }).click();
  const added = (await scene(page)).project.cameras![0];
  await expect(role).toHaveValue('secondary');
  await expect(panel.getByRole('combobox', { name: 'Mapped scene camera', exact: true })).toHaveValue(added.id);
  expect((await scene(page)).project.camera).toEqual(initial.camera);
  await expect(panel.getByRole('img', { name: 'iPhone pairing QR code', exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'iPhone pairing QR code', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Pair iPhone', exact: true })).toHaveCount(0);
  await expect(panel.getByLabel('Pairing connection address')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Manual connection', exact: true }).click();
  await expect(panel.getByLabel('Pairing connection address')).toBeVisible();
  const firstQR = await readQR(page), first = (await mappings(page))[0];
  await panel.getByRole('button', { name: 'Add phone', exact: true }).click();
  await expect.poll(async () => (await mappings(page)).length).toBe(2);
  const second = (await mappings(page))[1];
  await expect(panel.getByRole('combobox', { name: 'Mapped phone', exact: true })).toHaveValue(second.id);
  const longName = "Justin's iPhone with a very long camera name ".repeat(3).slice(0, 120);
  await page.evaluate(async ({ firstId, secondId, name }) => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneMappings } = await import(path);
    phoneMappings.rename(firstId, name); phoneMappings.rename(secondId, name);
  }, { firstId: first.id, secondId: second.id, name: longName });
  await expect(panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).locator('option:checked')).toHaveText(longName);
  await expectPhonePickerFits(panel);
  await expect(page.getByRole('img', { name: 'iPhone pairing QR code', exact: true })).toBeVisible();
  const secondQR = await readQR(page);
  expect(secondQR.code).not.toBe(firstQR.code);
  await page.screenshot({ path: `test-results/phone-mapping-${mobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
  const bounds = await panel.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(mobile ? 391 : 1441);
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await panel.getByRole('button', { name: 'New pairing code', exact: true }).click();
  await expect.poll(async () => (await mappings(page))[1].state.pairing?.code).not.toBe(secondQR.code);
  const renewed = await readQR(page);
  expect(renewed.code).not.toBe(secondQR.code);
  expect((await mappedPhone(page, first.id)).state.pairing!.code).toBe(firstQR.code);
  const rejected = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${secondQR.code}`);
  expect((await new Promise<Error>(resolve => rejected.once('error', resolve))).message).toContain('403');
  const firstSender = await sender(page, first.id);
  let secondSender: Awaited<ReturnType<typeof sender>> | undefined;
  try {
    secondSender = await sender(page, second.id);
    await expect.poll(async () => (await mappings(page)).filter((mapping: { state: { connected: boolean } }) => mapping.state.connected).length).toBe(2);
    await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).selectOption(first.id);
    await expect(panel.getByText('Tracking ready', { exact: true })).toBeVisible();
    await expect(panel.getByRole('img', { name: 'iPhone pairing QR code', exact: true })).toBeHidden();
    await expect(panel.getByRole('combobox', { name: 'Phone role', exact: true })).toHaveValue('secondary');
    await panel.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await mappedPhone(page, first.id)).state.aligned).toBe(true);
    await expect(panel.getByRole('button', { name: 'Record camera move', exact: true })).toBeEnabled();
    await expect(panel.getByRole('button', { name: 'Pause camera', exact: true })).toBeEnabled();
    await expectPhonePickerFits(panel);
    expect(await panel.locator('details').evaluateAll(details => details.every(detail => !(detail as HTMLDetailsElement).open))).toBe(true);
    await panel.evaluate(element => { element.scrollTop = 0; });
    const liveBounds = await panel.boundingBox(), recordBounds = await panel.getByRole('button', { name: 'Record camera move', exact: true }).boundingBox();
    expect(recordBounds!.y + recordBounds!.height, 'the primary recording action stays in the compact default panel').toBeLessThanOrEqual(liveBounds!.y + liveBounds!.height);
    if (!mobile) expect(await panel.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: `test-results/phone-mapping-live-${mobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
    expect(errors).toEqual([]);
  } finally { firstSender.close(); secondSender?.close(); }
});

test('an extra-only scene can preview, pilot, edit and animate its own camera', async ({ page }) => {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const id: string = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeProject } = await import(projectPath);
    studio.openProject({ ...makeProject(), objects: [] });
    return studio.addSceneCamera('Handheld B');
  });
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Animate', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Pose controls', exact: true });
  await expect(inspector.getByRole('heading', { name: 'Handheld B', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Scale model', exact: true })).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect.poll(async () => (await scene(page)).camera).toBe('shot');
  expect((await scene(page)).objectId).toBe(id); expect((await scene(page)).project.camera).toBeUndefined();
  await page.keyboard.down('w');
  try {
    await expect.poll(async () => {
      const project = (await scene(page)).project;
      return project.tracks.find(track => track.objectId === id && track.channel === 'position')?.keys[0]?.value
        .some((value, axis) => value !== project.cameras![0].position[axis]) ?? false;
    }).toBe(true);
  } finally { await page.keyboard.up('w'); }
  const piloted = (await scene(page)).project;
  expect(piloted.tracks.every(track => track.objectId === id)).toBe(true);
  expect(piloted.tracks.find(track => track.channel === 'position')!.keys[0].value).not.toEqual(piloted.cameras![0].position);
  expect(piloted.camera).toBeUndefined();
  await page.getByRole('button', { name: 'Orbit', exact: true }).click();
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Objects', exact: true }).click();
  const objects = page.getByRole('complementary', { name: 'Scene objects', exact: true });
  await expect(objects.getByRole('combobox', { name: 'Selected object', exact: true })).toHaveValue(id);
  await expect(objects.getByRole('region', { name: 'Object preview', exact: true })).toContainText('Handheld B');
  await objects.getByRole('button', { name: 'Edit transforms', exact: true }).click();
  await inspector.getByRole('spinbutton', { name: 'position X', exact: true }).fill('2.5');
  await inspector.getByRole('spinbutton', { name: 'position X', exact: true }).press('Enter');
  await expect.poll(async () => (await scene(page)).project.tracks.find(track => track.objectId === id && track.channel === 'position')!.keys[0].value[0]).toBe(2.5);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  const timeline = page.getByRole('region', { name: 'Handheld B animation timeline', exact: true });
  await expect(timeline.getByRole('combobox', { name: 'Animated object', exact: true })).toHaveValue(id);
  await expect(timeline.getByRole('button', { name: /^Scale/ })).toHaveCount(0);
  await timeline.getByRole('combobox', { name: 'Timeline mode', exact: true }).selectOption('value');
  expect(await timeline.getByRole('combobox', { name: 'Graph property', exact: true }).locator('option').allTextContents()).toEqual(['Position', 'Rotation']);
  expect((await scene(page)).project.camera).toBeUndefined();
});

test('Camera view uses an existing camera when all scene-camera slots are occupied', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeProject, MAX_SCENE_CAMERAS } = await import(projectPath);
    studio.openProject({ ...makeProject(), cameras: Array.from({ length: MAX_SCENE_CAMERAS }, (_, index) => ({
      id: `camera-${index}`, name: `Camera ${index + 1}`, position: [4, 2, 6], rotation: [-10, 25, 0],
    })) });
    studio.selectObject('humanoid');
  });
  await page.getByRole('button', { name: 'Camera view', exact: true }).click();
  await expect.poll(async () => (await scene(page)).camera).toBe('shot');
  expect((await scene(page)).objectId).toBe('camera-0');
  expect((await scene(page)).project.camera).toBeUndefined();
  const explicitMainError = await page.evaluate(async () => {
    const path = '/src/scene/cameraNavigation.ts', projectPath = '/src/core/project.ts';
    const { CAMERA_ID } = await import(projectPath);
    try { await (await import(path)).changeCameraView('shot', CAMERA_ID); }
    catch (error) { return (error as Error).message; }
  });
  expect(explicitMainError).toContain('16 cameras');
  expect((await scene(page)).project.cameras).toHaveLength(16);
  expect(errors).toEqual([]);
});

test('POV and a secondary camera stay independent, reject a shared target, and save on the camera lane', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const panel = await openMapping(page);
  await panel.getByRole('button', { name: 'Add scene camera', exact: true }).click();
  const original = (await scene(page)).project, extra = original.cameras![0];
  const alignedProject = { ...original, cameras: original.cameras!.map(camera =>
    camera.id === extra.id ? { ...camera, lens: { ...defaultCameraLens } } : camera) };
  const first = (await mappings(page))[0];
  await panel.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await expect(panel.getByRole('img', { name: 'iPhone pairing QR code', exact: true })).toBeVisible();
  await expect.poll(async () => !!(await mappedPhone(page, first.id)).state.pairing).toBe(true);
  const firstSender = await sender(page, first.id);
  let secondSender: Awaited<ReturnType<typeof sender>> | undefined, thirdSender: Awaited<ReturnType<typeof sender>> | undefined;
  try {
    await panel.getByRole('button', { name: 'Add phone', exact: true }).click();
    await expect.poll(async () => (await mappings(page)).length).toBe(2);
    const second = (await mappings(page))[1];
    await expect.poll(async () => !!(await mappedPhone(page, second.id)).state.pairing).toBe(true);
    await panel.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('secondary');
    await expect(panel.getByRole('combobox', { name: 'Mapped scene camera', exact: true })).toHaveValue(extra.id);
    secondSender = await sender(page, second.id);
    await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).selectOption(first.id);
    await panel.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await mappedPhone(page, first.id)).state.aligned).toBe(true);
    await expect(panel.getByRole('combobox', { name: 'Phone role', exact: true })).toBeDisabled();
    await expect(panel.getByRole('combobox', { name: 'POV character', exact: true })).toBeDisabled();
    const firstStart = (await mappedPhone(page, first.id)).pov!;
    await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).selectOption(second.id);
    await panel.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await mappedPhone(page, second.id)).state.aligned).toBe(true);
    await expect(panel.getByRole('combobox', { name: 'Phone role', exact: true })).toBeDisabled();
    await expect(panel.getByRole('combobox', { name: 'Mapped scene camera', exact: true })).toBeDisabled();
    const secondStart = (await mappedPhone(page, second.id)).pose!;
    firstSender.pose([.4, .8, -.2], [0, Math.sin(.2), 0, Math.cos(.2)]);
    secondSender.pose([-.2, .3, .5], [0, Math.sin(-.1), 0, Math.cos(-.1)]);
    await expect.poll(async () => distance((await mappedPhone(page, first.id)).pov!.position, firstStart.position)).toBeGreaterThan(.4);
    await expect.poll(async () => distance((await mappedPhone(page, second.id)).pose!.position, secondStart.position)).toBeGreaterThan(.5);
    firstSender.control({ type: 'control', action: 'pause' });
    await expect.poll(async () => (await mappedPhone(page, first.id)).state.paused).toBe(true);
    const firstLive = await mappedPhone(page, first.id), secondLive = await mappedPhone(page, second.id);
    expect(firstLive.pov!.objectId).toBe('humanoid');
    expect(firstLive.pov!.position[1]).toBeLessThanOrEqual(firstStart.position[1]);
    expect(firstLive.pov!.position[1]).toBeGreaterThanOrEqual(firstStart.position[1] - .075);
    expect(secondLive.state.targetId).toBe(extra.id); expect(secondLive.pov).toBeUndefined();
    await expect.poll(async () => (await mappedPhone(page, first.id)).state.preview.captureFps).toBeGreaterThan(0);
    await expect.poll(async () => (await mappedPhone(page, second.id)).state.preview.captureFps).toBeGreaterThan(0);
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    await expect(viewport.getByRole('region', { name: 'Character POV pane', exact: true })).toBeVisible();
    await expect(viewport.getByRole('region', { name: 'Camera pane', exact: true })).toBeVisible();
    const desktopCamera = viewport.getByRole('combobox', { name: 'Desktop camera', exact: true });
    await desktopCamera.selectOption(extra.id);
    await expect(desktopCamera).toHaveValue(extra.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toContainText(extra.name);
    await expect(viewport.getByText('Phone controlled', { exact: true })).toBeVisible();
    expect((await scene(page)).project).toEqual(alignedProject);
    secondSender.pose([-.4, .6, .8]);
    await expect.poll(async () => distance((await mappedPhone(page, second.id)).pose!.position, secondLive.pose!.position)).toBeGreaterThan(.4);
    expect((await mappedPhone(page, first.id)).pov!.position).toEqual(firstLive.pov!.position);
    expect((await mappedPhone(page, first.id)).pov!.headRotation).toEqual(firstLive.pov!.headRotation);
    await panel.getByRole('button', { name: 'Add phone', exact: true }).click();
    await expect.poll(async () => (await mappings(page)).length).toBe(3);
    const third = (await mappings(page))[2];
    await expect.poll(async () => !!(await mappedPhone(page, third.id)).state.pairing).toBe(true);
    await panel.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('secondary');
    thirdSender = await sender(page, third.id);
    await panel.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect(panel.getByText(/Another phone already controls this target/)).toBeVisible();
    expect((await mappedPhone(page, third.id)).state.aligned).toBe(false);
    expect((await mappedPhone(page, second.id)).state.aligned).toBe(true);
    await panel.getByRole('button', { name: 'Disconnect phone', exact: true }).click();
    expect((await scene(page)).phoneControl).toBe(true);
    await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).selectOption(first.id);
    await panel.getByRole('button', { name: 'Disconnect phone', exact: true }).click();
    expect((await mappedPhone(page, second.id)).state.aligned).toBe(true);
    expect((await scene(page)).phoneControl).toBe(true);
    const held = (await mappedPhone(page, second.id)).pose!;
    secondSender.pose([-.6, .7, 1]);
    await expect.poll(async () => distance((await mappedPhone(page, second.id)).pose!.position, held.position)).toBeGreaterThan(.2);
    await panel.getByRole('combobox', { name: 'Mapped phone', exact: true }).selectOption(second.id);
    await panel.getByRole('button', { name: 'Record camera move', exact: true }).click();
    await expect.poll(async () => (await mappedPhone(page, second.id)).state.recording).toBe(true);
    secondSender.pose([-.8, .8, 1.2]);
    await expect.poll(async () => (await mappedPhone(page, second.id)).state.elapsed).toBeGreaterThan(.3);
    await panel.getByRole('button', { name: /Stop & save/ }).click();
    const saved = await scene(page), clip: AnimationClip = saved.project.clips![0];
    expect(clip.objectId).toBe(extra.id); expect(clip.name).toBe('Phone camera take');
    expect(clip.tracks.map(track => [track.objectId, track.target, track.channel])).toEqual([
      [extra.id, 'model', 'position'], [extra.id, 'model', 'rotation'],
    ]);
    expect(clip.tracks[0].keys.length).toBeGreaterThan(3);
    expect(saved.selectedClip).toBe(clip.id); expect(saved.objectId).toBe(extra.id); expect(saved.phoneControl).toBe(false);
    expect(saved.project.camera).toEqual(original.camera); expect(saved.project.cameras).toEqual(alignedProject.cameras);
    expect(saved.project.objects).toEqual(original.objects);
    secondSender.control({ type: 'control', action: 'review-keep', takeId: clip.id });
    await expect.poll(async () => (await mappedPhone(page, second.id)).state.lastTake).toBeNull();
    await panel.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
    const lane = page.locator('.clip-lane').filter({ has: page.getByRole('button', { name: extra.name, exact: true }) });
    await expect(lane.getByRole('button', { name: 'Phone camera take animation block', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
    const restored = (await scene(page)).project;
    expect(restored.clips![0]).toEqual(JSON.parse(JSON.stringify(clip)));
    expect(restored.cameras!.find((camera: SceneCamera) => camera.id === extra.id)).toEqual({ ...extra, lens: defaultCameraLens });
    expect(restored.camera).toEqual(original.camera);
    expect(errors).toEqual([]);
  } finally { firstSender.close(); secondSender?.close(); thirdSender?.close(); }
});
