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
    close() { clearInterval(timer); socket.close(); },
  };
  try {
    await expect.poll(async () => (await phones(page)).find(phone => phone.id === id)!.state.tracking).toBe('normal');
    socket.send(JSON.stringify({ type: 'settings', translationScale: 1 }));
    await expect.poll(async () => (await phones(page)).find(phone => phone.id === id)!.state.translationScale).toBe(1);
    return sender;
  } catch (error) { sender.close(); throw error; }
}

async function pairPov(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await page.getByRole('button', { name: 'Pair iPhone', exact: true }).click();
  await expect.poll(async () => !!(await phones(page))[0].state.pairing).toBe(true);
  const id = (await phones(page))[0].id, sender = await connectPhone(page, id);
  await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
  await expect.poll(async () => (await phones(page))[0].state.aligned).toBe(true);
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

async function pilot(page: Page, keys: string[] = ['w', 'e']) {
  const canvas = page.getByLabel('Interactive 3D character viewport', { exact: true });
  await canvas.focus();
  for (const key of keys) await page.keyboard.down(key);
  try { await page.waitForTimeout(250); }
  finally { for (const key of keys) await page.keyboard.up(key); }
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .55);
  await page.mouse.down();
  try { await page.mouse.move(bounds.x + bounds.width * .5, bounds.y + bounds.height * .67, { steps: 8 }); }
  finally { await page.mouse.up(); }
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
    // Compare the left part so the desktop's small phone monitor cannot mask a wrong main view.
    for (let y = 0; y < 36; y++) for (let x = 0; x < 40; x++) for (let channel = 0; channel < 3; channel++) {
      const index = (y * 64 + x) * 4 + channel; total += Math.abs(a[index] - b[index]); count++;
    }
    return total / count;
  }, { first, second, crop });
}

test('one live POV phone can add and pilot a stationary desktop camera while its JPEG feed retains the character view', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { id: phoneId, sender } = await pairPov(page);
  try {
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
    await viewport.getByRole('button', { name: 'Camera view', exact: true }).click();
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(camera.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    await expect(viewport.getByText('Character POV · Phone', { exact: true })).toBeVisible();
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
    const crop = await canvas.evaluate(async element => {
      const path = '/src/scene/shotCamera.ts', bounds = element.getBoundingClientRect();
      return (await import(path)).cameraFrame(bounds.width, bounds.height);
    });
    expect(await pixelDifference(page, `data:image/jpeg;base64,${sender.preview()}`, `data:image/png;base64,${screenshot.toString('base64')}`, crop)).toBeGreaterThan(2);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
    expect((await scene(page)).project).toEqual(savedProject);

    sender.pose([.2, .7, -.1], [0, Math.sin(.2), 0, Math.cos(.2)]);
    await expect.poll(async () => (await phones(page))[0].pov!.position).not.toEqual(initialPhone.pov!.position);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
    await viewport.getByRole('combobox', { name: 'Desktop camera', exact: true }).selectOption('');
    await expect(viewport.locator('.pov-view-label')).toHaveText('Character POV');
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeHidden();
    await viewport.getByRole('combobox', { name: 'Desktop camera', exact: true }).selectOption(camera.id);
    expect(await cameraPose(page, camera.id)).toEqual(saved);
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
    await page.getByRole('button', { name: 'Record POV performance', exact: true }).click();
    await expect.poll(async () => (await phones(page))[0].state.recording).toBe(true);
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

    await page.getByRole('button', { name: /Stop & save/ }).click();
    await expect.poll(async () => (await scene(page)).project.tracks.some(track => track.objectId === camera.id)).toBe(true);
    const saved = (await scene(page)).project, take = saved.clips![0];
    expect(take.name).toBe('Phone POV take'); expect(take.objectId).toBe('humanoid');
    expect(take.tracks.find(track => track.channel === 'position')!.keys.at(-1)!.value)
      .not.toEqual(take.tracks.find(track => track.channel === 'position')!.keys[0].value);
    expect((await scene(page)).undoCount).toBe(undoCount + 2);
    expect(await cameraPose(page, camera.id)).not.toEqual(initial);
    expect(saved.objects).toEqual(original.objects); expect(saved.cameras).toEqual(original.cameras);
    // Re-aligning an extra-only scene still allows its saved camera without creating a main camera.
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phones(page))[0].state.aligned).toBe(true);
    await viewport.getByRole('combobox', { name: 'Desktop camera', exact: true }).selectOption(camera.id);
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(camera.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    expect((await scene(page)).project.camera).toBeUndefined();
    await page.getByRole('button', { name: 'Return to editing', exact: true }).click();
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

test('an extra-only camera remains editable after returning to POV and aligning again', async ({ page }) => {
  const { sender } = await pairPov(page);
  try {
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    await viewport.getByRole('button', { name: 'Camera view', exact: true }).click();
    const camera = (await scene(page)).project.cameras![0];
    await page.getByRole('button', { name: 'Return to editing', exact: true }).click();
    await expect.poll(async () => (await scene(page)).phoneControl).toBe(false);
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phones(page))[0].state.aligned).toBe(true);
    await viewport.getByRole('combobox', { name: 'Desktop camera', exact: true }).selectOption(camera.id);
    const initial = await cameraPose(page, camera.id);
    await expect(viewport.getByLabel('Camera frame', { exact: true })).toBeVisible();
    await pilot(page, ['a']);
    await expect.poll(async () => (await cameraPose(page, camera.id)).position).not.toEqual(initial.position);
    expect((await scene(page)).project.camera).toBeUndefined();
    expect((await scene(page)).project.cameras).toHaveLength(1);
    expect((await phones(page))[0].state.targetId).toBe('humanoid');
    expect((await phones(page))[0].state.connected).toBe(true);
    expect((await phones(page))[0].state.aligned).toBe(true);
  } finally { sender.close(); }
});

test('desktop camera choices exclude a camera controlled by another aligned phone', async ({ page }) => {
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
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phones(page))[1].state.aligned).toBe(true);
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    const picker = viewport.getByRole('combobox', { name: 'Desktop camera', exact: true });
    await expect(picker.locator(`option[value="${owned.id}"]`)).toHaveCount(0);
    await viewport.getByRole('button', { name: 'Camera view', exact: true }).click();
    const independent = (await scene(page)).project.cameras!.find(camera => camera.id !== owned.id)!;
    expect(independent).toBeDefined(); await expect(picker).toHaveValue(independent.id);
    const originalPhonePose = (await phones(page))[1].pose!;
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
