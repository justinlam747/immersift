import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { makeCamera, makeObject, makeProject, putKey, type Vec3 } from '../../src/core/project';
import type { PhoneSensorSnapshot } from '../../src/core/phoneSensors';

const viewport = (page: Page) => page.getByRole('region', { name: 'Scene editor', exact: true });
const canvas = (page: Page) => page.getByLabel('Interactive 3D character viewport', { exact: true });
const feedControl = (page: Page, name: string) => viewport(page).locator('.composition-view-header select[aria-label$=" type"]').filter({ has: page.locator('option:checked').filter({ hasText: new RegExp('^' + name + '$') }) });
const toggle = (page: Page, name: string) => ({ click: async () => {
  const control = feedControl(page, name);
  if (await control.count()) {
    const header = control.first().locator('..');
    const close = header.getByRole('button', { name: /^Close view / });
    if (await close.count()) await close.click(); else await control.selectOption('editor');
  } else {
    const count = await page.locator('.composition-pane').count();
    const corner = page.getByRole('button', { name: 'Split view ' + count, exact: true });
    await corner.focus(); await corner.press('Enter');
    await page.getByRole('combobox', { name: 'View ' + (count + 1) + ' type', exact: true }).selectOption({ label: name });
  }
} });
const mappingToggle = (page: Page) => viewport(page).getByRole('button', { name: 'Toggle Mapping feed', exact: true });
async function state(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}
async function openProject(page: Page, project = makeProject()) {
  await page.goto('/#editor');
  await expect(viewport(page)).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await page.evaluate(async project => { const path = '/src/core/store.ts'; (await import(path)).studio.openProject(project); }, project);
  await expect.poll(async () => (await state(page)).project.id).toBe(project.id);
  await expect(page.getByRole('combobox', { name: 'View 1 type', exact: true })).toBeEnabled();
  return (await state(page)).project;
}
async function position(page: Page): Promise<Vec3 | undefined> {
  const value = await viewport(page).getAttribute('data-pov-position'); return value ? JSON.parse(value) : undefined;
}
const distance = (a: Vec3, b: Vec3) => Math.hypot(...a.map((value, axis) => value - b[axis]));
async function robotOnly(page: Page) {
  await toggle(page, 'POV').click(); await toggle(page, 'Editor').click();
  await expect(viewport(page)).toHaveAttribute('data-pov-source', 'keyboard');
  await canvas(page).click({ position: { x: 180, y: 190 } });
  await expect(canvas(page)).toBeFocused();
  await expect.poll(async () => !!await position(page)).toBe(true);
}
async function walk(page: Page, keys = ['w'], milliseconds = 260) {
  const before = (await position(page))!;
  for (const key of keys) await page.keyboard.down(key);
  try { await page.waitForTimeout(milliseconds); }
  finally { for (const key of keys) await page.keyboard.up(key); }
  await expect.poll(async () => distance((await position(page))!, before)).toBeGreaterThan(.07);
  return { before, after: (await position(page))! };
}

test('robot POV walks without a phone, steers from its eyes and keeps authored animation and hand poses intact', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  let project = makeProject(); project.name = 'Keyboard robot study';
  project = putKey(project, 'hand.L', 'rotation', 0, [25, -20, 8]);
  project = putKey(project, 'finger.index.1.L', 'rotation', 0, [40, 6, 9]);
  project = putKey(project, 'thigh.L', 'rotation', 2, [15, 0, 0]);
  const original = await openProject(page, project), initialMode = (await state(page)).mode;
  await robotOnly(page); const origin = (await position(page))!;
  const slow = await walk(page, ['w'], 300);
  expect(slow.after[2]).toBeGreaterThan(slow.before[2]); expect(slow.after[1]).toBe(origin[1]);
  const fast = await walk(page, ['Shift', 'w'], 300);
  expect(distance(fast.before, fast.after)).toBeGreaterThan(distance(slow.before, slow.after) * 1.6);
  await page.keyboard.down('ArrowLeft'); await page.keyboard.down('ArrowUp');
  try { await page.waitForTimeout(350); }
  finally { await page.keyboard.up('ArrowLeft'); await page.keyboard.up('ArrowUp'); }
  const steered = await walk(page, ['w']);
  expect(steered.after[0]).toBeGreaterThan(steered.before[0]); expect(steered.after[1]).toBe(origin[1]);
  const bounds = (await canvas(page).boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .55, bounds.y + bounds.height * .45); await page.mouse.down();
  try { await page.mouse.move(bounds.x + bounds.width * .47, bounds.y + bounds.height * .39, { steps: 8 }); }
  finally { await page.mouse.up(); }
  const mouseSteered = await walk(page, ['w']); expect(mouseSteered.after[0]).toBeGreaterThan(mouseSteered.before[0]);
  const backward = await walk(page, ['s']); expect(backward.after[0]).toBeLessThan(backward.before[0]);
  const sideways = await walk(page, ['d']); expect(sideways.after[1]).toBe(origin[1]);
  expect((await state(page)).project).toEqual(original); expect((await state(page)).mode).toBe(initialMode);
  expect((await state(page)).undoCount).toBe(0); expect(errors).toEqual([]);
});

test('focus loss, text input, hidden POV and project changes release held movement', async ({ page }) => {
  await openProject(page); await robotOnly(page);
  await page.keyboard.down('w'); await page.waitForTimeout(180);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const blurred = (await position(page))!; await page.waitForTimeout(180);
  expect(await position(page)).toEqual(blurred); await page.keyboard.up('w');
  await canvas(page).click({ position: { x: 180, y: 190 } }); await page.keyboard.down('w'); await page.waitForTimeout(150);
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Message director', exact: true }); await input.focus();
  const focused = (await position(page))!; await page.waitForTimeout(180);
  expect(await position(page)).toEqual(focused); await page.keyboard.up('w');
  const mode = (await state(page)).mode; await input.pressSequentially('wads'); await page.waitForTimeout(100);
  expect(await position(page)).toEqual(focused); expect((await state(page)).mode).toBe(mode);
  await toggle(page, 'POV').click(); await expect(feedControl(page, 'POV')).toHaveCount(0);
  await expect.poll(async () => await position(page)).toBeUndefined();
  await toggle(page, 'POV').click(); await expect(viewport(page)).toHaveAttribute('data-pov-source', 'keyboard');
  const restored = (await position(page))!; await page.waitForTimeout(180); expect(await position(page)).toEqual(restored);
  await canvas(page).click({ position: { x: 180, y: 190 } }); await page.keyboard.down('w'); await page.waitForTimeout(100);
  const replacement = makeProject(); replacement.name = 'Replacement robot'; replacement.objects[0].position = [4, 0, 2];
  try {
    await page.evaluate(async project => { const path = '/src/core/store.ts'; (await import(path)).studio.openProject(project); }, replacement);
    await expect(feedControl(page, 'POV')).toHaveCount(0);
    await toggle(page, 'POV').click(); await expect.poll(async () => await position(page)).toEqual([4, 0, 2]);
    await page.waitForTimeout(180); expect(await position(page)).toEqual([4, 0, 2]);
  } finally { await page.keyboard.up('w'); }
});

test('scene cameras and the third mapping screen hide and return independently without a bridge', async ({ page }) => {
  const project = makeProject(); project.cameras = [{ ...makeCamera(), id: 'camera-one', name: 'Camera1' },
    { ...makeCamera(), id: 'camera-two', name: 'Camera2', position: [-3, 2, 4] }];
  const original = await openProject(page, project); await robotOnly(page);
  await toggle(page, 'Camera1').click(); await mappingToggle(page).click();
  const pane = viewport(page).getByRole('region', { name: 'Mapping feed pane', exact: true }); await expect(pane).toBeVisible();
  const bounds = (await viewport(page).boundingBox())!, mapping = (await pane.boundingBox())!;
  expect(mapping.x).toBeGreaterThan(bounds.x + bounds.width * .6); expect(mapping.width).toBeGreaterThan(140);
  const overlay = pane.getByRole('region', { name: 'Hand tracking visualization', exact: true });
  for (const view of ['RGB', 'Depth', 'SAM silhouette', 'AR world']) {
    const button = overlay.getByRole('button', { name: view, exact: true }); await button.click(); await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(overlay.getByLabel('Hand sensor status')).toContainText('waiting');
  await toggle(page, 'Camera2').click(); await expect(feedControl(page, 'Camera2')).toHaveCount(1);
  await toggle(page, 'Camera1').click(); await expect(feedControl(page, 'Camera1')).toHaveCount(0);
  await expect(feedControl(page, 'Camera2')).toHaveCount(1); await expect(pane).toBeVisible();
  await toggle(page, 'Camera1').click(); await expect(feedControl(page, 'Camera1')).toHaveCount(1);
  await mappingToggle(page).click(); await expect(pane).toBeHidden();
  await expect(feedControl(page, 'POV')).toHaveCount(1); await expect(feedControl(page, 'Camera1')).toHaveCount(1);
  await mappingToggle(page).click(); await expect(pane).toBeVisible();
  await page.waitForTimeout(400); // Capture the completed slide, rather than its intermediate pane layout.
  await page.screenshot({ path: test.info().outputPath('independent-viewport-feeds.png') });
  expect((await state(page)).project).toEqual(original);
});

test('timeline playback keeps POV visible and ignores walking input while it plays', async ({ page }) => {
  let project = putKey(makeProject(), 'model', 'position', 0, [0, 0, 0], 'linear');
  project = putKey(project, 'model', 'position', 5, [2, 0, 0], 'linear');
  const box = makeObject('box'); box.position = [0, 0, 4]; box.dimensions = [1, 2, 1]; project.objects.push(box);
  const original = await openProject(page, project);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click();
  await robotOnly(page); await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(.2);
  await expect(feedControl(page, 'POV')).toBeVisible();
  await expect(feedControl(page, 'POV')).toHaveCount(1);
  await expect.poll(async () => await position(page)).toBeUndefined();
  await canvas(page).click({ position: { x: 180, y: 190 } });
  await page.keyboard.down('w'); await page.keyboard.down('ArrowLeft');
  try { await page.waitForTimeout(250); }
  finally { await page.keyboard.up('w'); await page.keyboard.up('ArrowLeft'); }
  expect((await state(page)).playing).toBe(true); expect(await position(page)).toBeUndefined(); expect((await state(page)).project).toEqual(original);
  const png = (await canvas(page).screenshot()).toString('base64');
  const variedPixels = await page.evaluate(async encoded => {
    const image = new Image(); image.src = 'data:image/png;base64,' + encoded; await image.decode();
    const copy = document.createElement('canvas'); copy.width = image.width; copy.height = image.height; const ctx = copy.getContext('2d')!; ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data; let minimum = 255, maximum = 0;
    for (let y = Math.floor(copy.height * .2); y < copy.height * .85; y += 10) for (let x = Math.floor(copy.width * .2); x < copy.width * .8; x += 10) {
      const index = (y * copy.width + x) * 4, brightness = (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
      minimum = Math.min(minimum, brightness); maximum = Math.max(maximum, brightness);
    }
    return maximum - minimum;
  }, png);
  expect(variedPixels).toBeGreaterThan(20);
  await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
  await expect(viewport(page)).toHaveAttribute('data-pov-source', 'keyboard');
  const paused = (await position(page))!; await page.waitForTimeout(160); expect(await position(page)).toEqual(paused);
});

test('Editor gizmo hit testing uses a lower pane beside POV', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const original = await openProject(page); await robotOnly(page); await toggle(page, 'Editor').click();
  const rightPane = feedControl(page, 'Editor').locator('..').locator('..');
  const rightBox = (await rightPane.boundingBox())!, grip = (await page.getByRole('button', { name: 'Split view 2', exact: true }).boundingBox())!;
  await page.mouse.move(grip.x + 18, grip.y + 18); await page.mouse.down();
  await page.mouse.move(grip.x + 18, rightBox.y + rightBox.height / 2, { steps: 12 }); await page.mouse.up();
  const lower = (await feedControl(page, 'Editor').last().locator('..').locator('..').boundingBox())!, sceneBounds = (await canvas(page).boundingBox())!;
  await canvas(page).click({ position: { x: lower.x - sceneBounds.x + lower.width * .1, y: lower.y - sceneBounds.y + lower.height * .2 } });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ objectId: 'humanoid', selected: 'model', mode: 'translate', selectionActive: true, showRig: false }); });
  const heading = feedControl(page, 'Editor').last().locator('..').locator('..');
  await expect(heading).toBeVisible();
  const bounds = (await canvas(page).boundingBox())!, editor = (await heading.boundingBox())!;
  expect(editor.x).toBeGreaterThan(bounds.x + bounds.width * .4);
  const png = (await canvas(page).screenshot()).toString('base64');
  const handle = await page.evaluate(async ({ encoded, region }) => {
    const image = new Image(); image.src = 'data:image/png;base64,' + encoded; await image.decode();
    const copy = document.createElement('canvas'); copy.width = image.width; copy.height = image.height; const ctx = copy.getContext('2d')!; ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data, points: { x: number; y: number }[] = [];
    const sx = copy.width / region.canvasWidth, sy = copy.height / region.canvasHeight;
    for (let y = Math.ceil((region.editorY + 40) * sy); y < (region.editorY + region.editorHeight - 20) * sy; y++) for (let x = Math.ceil(region.editorX * sx); x < (region.editorX + region.editorWidth) * sx; x++) {
      const index = (y * copy.width + x) * 4;
      if (pixels[index] > 175 && pixels[index + 1] < 75 && pixels[index + 2] < 75) points.push({ x: x / sx, y: y / sy });
    }
    points.sort((a, b) => b.x - a.x); return points.length ? points[Math.floor(points.length * .25)] : undefined;
  }, { encoded: png, region: { editorX: editor.x - bounds.x, editorY: editor.y - bounds.y, editorHeight: editor.height, editorWidth: editor.width, canvasWidth: bounds.width, canvasHeight: bounds.height } });
  expect(handle, 'The visible red translation handle should appear in the Editor pane').toBeTruthy();
  await page.mouse.move(bounds.x + handle!.x, bounds.y + handle!.y); await page.mouse.down();
  try { await page.mouse.move(bounds.x + handle!.x + 55, bounds.y + handle!.y, { steps: 12 }); }
  finally { await page.mouse.up(); }
  await expect.poll(async () => (await state(page)).project.objects[0].globalPosition?.[0] ?? 0).not.toBe(0);
  const moved = (await state(page)).project; expect(moved.tracks).toEqual(original.tracks); expect((await state(page)).undoCount).toBe(1);
  await expect.poll(async () => (await position(page))?.[0]).toBeCloseTo(moved.objects[0].globalPosition![0], 5);
});

test('keyboard POV preserves exploration for camera edits and rebases when the character is edited', async ({ page }) => {
  const project = makeProject(); project.camera = makeCamera();
  await openProject(page, project); await robotOnly(page); await walk(page);
  const explored = (await position(page))!;
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.cameraPose({ position: [4, 2, 3], rotation: [0, 20, 0] }); });
  await page.waitForTimeout(180); expect(await position(page)).toEqual(explored);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path);
    studio.patch({ objectId: 'humanoid', selected: 'model', channel: 'position' }); studio.setTransformValue([3, 0, 2]); });
  await expect.poll(async () => await position(page)).toEqual([3, 0, 2]);
  await canvas(page).click({ position: { x: 180, y: 190 } }); await walk(page);
  expect((await state(page)).project.objects[0].globalPosition).toEqual([3, 0, 2]);
});

async function sensorPixel(page: Page, x = .5, y = .5): Promise<number[]> {
  return viewport(page).getByRole('region', { name: 'Mapping feed pane', exact: true }).locator('canvas').evaluate((element, point) => {
    const image = element as HTMLCanvasElement; return [...image.getContext('2d')!.getImageData(Math.floor(image.width * point.x), Math.floor(image.height * point.y), 1, 1).data];
  }, { x, y });
}
test('live RGB continues independently of older SAM captures in Camera mode and never borrows their overlays', async ({ page }) => {
  await openProject(page);
  const jpegs = await page.evaluate(() => {
    const image = document.createElement('canvas'); image.width = 320; image.height = 180; const context = image.getContext('2d')!;
    const jpeg = (color: string) => { context.fillStyle = color; context.fillRect(0, 0, image.width, image.height); return image.toDataURL('image/jpeg').split(',')[1]; };
    return { video: jpeg('#d2140f'), frame: jpeg('#148214'), analysis: jpeg('#141edc') };
  });
  const bytes = Buffer.alloc(16); for (let pixel = 0; pixel < 4; pixel++) bytes.writeFloatLE(.6, pixel * 4);
  const depth = { width: 2, height: 2, metres: bytes.toString('base64'), confidence: Buffer.alloc(4, 2).toString('base64') };
  let capture = 100, cameraOrigin: Vec3 = [0, 0, 0];
  await page.route('**/api/phone/*/sensors', route => {
    const seq = ++capture, time = seq / 30;
    const camera = { intrinsics: [1, 1, .5, .5] as [number, number, number, number], cameraPosition: cameraOrigin, cameraQuaternion: [0, 0, 0, 1] as [number, number, number, number] };
    const frame = (id: number, timestamp: number, jpeg: string): NonNullable<PhoneSensorSnapshot['frame']> => ({ type: 'sensor-frame', version: 1, seq: id, time: timestamp, rgb: { width: 320, height: 180, jpeg }, depth,
      hands: { type: 'hands', version: 1, seq: id, time: timestamp, status: 'tracking', ...camera,
        hands: [{ side: 'Left', confidence: .95, landmarks: Array.from({ length: 21 }, () => [.5, .5, 0] as Vec3) }] } });
    const snapshot: PhoneSensorSnapshot = { video: { type: 'sensor-video', version: 1, seq, time, rgb: { width: 320, height: 180, jpeg: jpegs.video }, depth, camera },
      frame: frame(seq - 1, time - .03, jpegs.frame), analysisFrame: frame(seq - 3, time - .12, jpegs.analysis),
      analysis: { seq: seq - 3, time: time - .12, masks: [{ side: 'Left', width: 2, height: 2, runs: [0, 4], score: .99 }], inferenceMs: 80, model: 'sam2.1-tiny' },
      videoAgeMs: 5, frameAgeMs: 35, analysisFrameAgeMs: 125, segmentation: { state: 'ready', message: 'SAM ready' } };
    void route.fulfill({ json: snapshot });
  });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toHaveValue('camera');
  const pairing = async () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get().pairing; });
  await expect.poll(async () => !!await pairing()).toBe(true);
  const phoneUrl = `ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${(await pairing())!.code}`;
  let socket = new WebSocket(phoneUrl); await once(socket, 'open');
  let sequence = 0;
  const timer = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence,
    time: sequence / 30, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] })); }, 34);
  try {
    await mappingToggle(page).click(); const overlay = viewport(page).getByRole('region', { name: 'Hand tracking visualization', exact: true });
    await expect(overlay.getByLabel('Hand sensor status')).toContainText('RGB + depth map');
    await expect.poll(async () => { const [r, g, b] = await sensorPixel(page); return r > 180 && g < 50 && b < 50; }).toBe(true);
    const firstCapture = capture; await expect.poll(() => capture).toBeGreaterThan(firstCapture + 3);
    const rgb = await sensorPixel(page); expect(rgb[0]).toBeGreaterThan(180); expect(rgb[1]).toBeLessThan(50);
    for (let sample = 0; sample < 8; sample++) { await page.waitForTimeout(20); expect((await sensorPixel(page))[0]).toBeGreaterThan(180); }
    await overlay.getByRole('button', { name: 'SAM silhouette', exact: true }).click();
    await expect.poll(async () => { const [r, , b] = await sensorPixel(page, .25, .25); return b > r + 60; }).toBe(true);
    await overlay.getByRole('button', { name: 'RGB', exact: true }).click();
    await expect.poll(async () => { const [r, g, b] = await sensorPixel(page); return r > 180 && g < 50 && b < 50; }).toBe(true);
    await overlay.getByRole('button', { name: 'AR world', exact: true }).click(); await expect(overlay).toContainText('camera path + observed depth');
    await expect(overlay.getByLabel('Hand fusion stages')).toContainText('Waiting for a hand');
    const phone = await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get(); });
    expect(phone.mode).toBe('camera'); expect(phone.handTracking).toBe(false); expect(phone.aligned).toBe(false);
    const epoch = async () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.handDebug().sensorEpoch; });
    const previousEpoch = await epoch(); socket.close(); await once(socket, 'close');
    await expect.poll(epoch).toBeGreaterThan(previousEpoch);
    cameraOrigin = [20, 0, 0]; capture = 3; sequence = 0;
    socket = new WebSocket(phoneUrl); await once(socket, 'open');
    await expect.poll(() => capture).toBeGreaterThan(6);
    await expect.poll(async () => overlay.locator('canvas').evaluate(element => {
      const image = element as HTMLCanvasElement, pixels = image.getContext('2d')!.getImageData(0, 0, image.width, image.height).data;
      let sum = 0, count = 0;
      for (let pixel = 0; pixel < pixels.length / 4; pixel++) if (pixels[pixel * 4] > 225 && pixels[pixel * 4 + 1] > 155 && pixels[pixel * 4 + 1] < 195 && pixels[pixel * 4 + 2] < 125) {
        sum += pixel % image.width; count++;
      }
      return count > 10 && Math.abs(sum / count - image.width / 2) < 12;
    })).toBe(true);
  } finally {
    clearInterval(timer); socket.close(); await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});
