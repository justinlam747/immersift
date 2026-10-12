import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { PhoneDiagnostics } from '../../src/core/phoneProtocol';

declare global { interface Window {
  receiver: { accept(message: unknown): Promise<void>; close(): void };
  nativeMessage(message: unknown): void;
} }

async function scene(page: Page) { return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); }); }
async function pair(page: Page) {
  await page.goto('/#editor'); await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('button', { name: 'Manual connection', exact: true }).click();
  const code = await page.locator('.phone-pairing strong').innerText();
  const phone = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`); await once(phone, 'open');
  let sequence = 0, tracking = 'normal';
  let position: number[] | undefined, quaternion = [0, 0, 0, 1];
  const timer = setInterval(() => {
    if (phone.readyState === WebSocket.OPEN) phone.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence, time: sequence / 30,
      tracking, position: position ?? [sequence / 300, 0, 0], quaternion }));
  }, 34);
  await expect(page.getByText('Tracking ready', { exact: true })).toBeVisible();
  return { phone, limited: () => { tracking = 'limited'; }, pause: () => clearInterval(timer),
    control: (action: string) => phone.send(JSON.stringify({ type: 'control', action })),
    settings: (translationScale: number) => phone.send(JSON.stringify({ type: 'settings', translationScale })),
    pose: (value: number[], rotation = [0, 0, 0, 1]) => { position = value; quaternion = rotation; },
    close: () => { clearInterval(timer); phone.close(); } };
}

test('shows received and mapped translation live without recording, and clears stale readings', async ({ page }) => {
  const sender = await pair(page);
  await expect(page.getByRole('region', { name: 'Position tracking', exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Phone camera options' }).click();
  await page.getByRole('menuitemradio', { name: 'Debug information' }).click();
  sender.settings(1);
  await expect(page.getByRole('slider', { name: 'Movement sensitivity' })).toHaveValue('1');
  const received = page.getByLabel('Received phone position', { exact: true });
  const mapped = page.getByLabel('Mapped camera position', { exact: true });
  const cameraPose = () => page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.pose();
  });
  try {
    sender.pose([0, 0, 0]);
    await expect(received).toHaveText('0.000, 0.000, 0.000'); await expect(mapped).toHaveText('—');
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect(mapped).not.toHaveText('—');
    const start = await cameraPose();
    sender.pose([0, 0, -0.5]);
    await expect(received).toHaveText('0.000, 0.000, -0.500');
    await expect.poll(async () => {
      const next = await cameraPose(); return Math.hypot(...next.position.map((v: number, i: number) => v - start.position[i]));
    }).toBeCloseTo(.5, 6);
    const moved = await cameraPose();
    await expect(mapped).toHaveText(moved.position.map((v: number) => v.toFixed(3)).join(', '));
    sender.pose([0, 0, -0.5], [0, Math.sin(.3), 0, Math.cos(.3)]);
    await expect.poll(async () => (await cameraPose()).quaternion).not.toEqual(moved.quaternion);
    expect((await cameraPose()).position).toEqual(moved.position);
    expect((await scene(page)).project.clips ?? []).toHaveLength(0);
    sender.pause();
    await expect(received).toHaveText('—'); await expect(mapped).toHaveText('—');
  } finally { sender.close(); }
});

test('amplifies translation and rebases sensitivity and native pause/resume without a jump', async ({ page }) => {
  const sender = await pair(page);
  const info = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path); return { state: phoneCamera.get(), pose: phoneCamera.pose(), positions: phoneCamera.positionDiagnostics() }; });
  const distance = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
  const acknowledgments: { paused: boolean; translationScale: number }[] = [];
  sender.phone.on('message', (data, binary) => { if (!binary) { const value = JSON.parse(data.toString()); if (value.type === 'state') acknowledgments.push(value); } });
  try {
    await expect(page.getByRole('slider', { name: 'Movement sensitivity' })).toHaveValue('5');
    sender.pose([0, 0, 0]); await expect.poll(async () => (await info()).positions.received).toEqual([0, 0, 0]);
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    const start = (await info()).pose;
    sender.pose([0, 0, -.2]);
    await expect.poll(async () => distance((await info()).pose.position, start.position)).toBeCloseTo(1, 6);
    const beforeScale = (await info()).pose;
    sender.settings(10); await expect(page.getByRole('slider', { name: 'Movement sensitivity' })).toHaveValue('10');
    expect(distance((await info()).pose.position, beforeScale.position)).toBeLessThan(1e-8);
    sender.pose([0, 0, -.3]);
    await expect.poll(async () => distance((await info()).pose.position, beforeScale.position)).toBeCloseTo(1, 6);
    sender.control('pause'); await expect(page.getByRole('button', { name: 'Resume camera' })).toBeVisible();
    const held = (await info()).pose;
    const rotation = [0, Math.sin(.3), 0, Math.cos(.3)];
    sender.pose([2, 1, -2], rotation); await expect.poll(async () => (await info()).positions.received).toEqual([2, 1, -2]);
    expect((await info()).pose).toEqual(held);
    await expect.poll(() => acknowledgments.at(-1)?.paused).toBe(true);
    expect(acknowledgments.at(-1)?.translationScale).toBe(10);
    sender.control('resume'); await expect(page.getByRole('button', { name: 'Pause camera' })).toBeVisible();
    const resumed = (await info()).pose;
    expect(distance(resumed.position, held.position)).toBeLessThan(1e-8);
    for (let i = 0; i < 4; i++) expect(resumed.quaternion[i]).toBeCloseTo(held.quaternion[i], 8);
    sender.pose([2, 1, -2.1], rotation);
    await expect.poll(async () => distance((await info()).pose.position, held.position)).toBeCloseTo(1, 6);
    await expect.poll(() => acknowledgments.at(-1)?.paused).toBe(false);
    await page.screenshot({ path: 'test-results/phone-camera-light-controls.png', fullPage: true });
  } finally { sender.close(); }
});

test('pauses recording time, ignores repositioning and rejects sensitivity changes during a take', async ({ page }) => {
  const sender = await pair(page);
  const info = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.get(); });
  try {
    sender.pose([0, 0, 0]);
    await page.waitForTimeout(100);
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    sender.control('record'); await expect.poll(async () => (await info()).recording).toBe(true);
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Pause camera' }).click();
    const paused = await info(), time = (await scene(page)).time;
    sender.pose([4, 0, -4]); sender.settings(9);
    await page.waitForTimeout(1000);
    expect((await info()).elapsed).toBe(paused.elapsed); expect((await scene(page)).time).toBe(time);
    expect((await info()).translationScale).toBe(5);
    await expect(page.getByRole('slider', { name: 'Movement sensitivity' })).toBeDisabled();
    await page.getByRole('button', { name: 'Resume camera' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Stop & save/ }).click();
    const clip = (await scene(page)).project.clips[0];
    expect(clip.duration).toBeGreaterThan(.3); expect(clip.duration).toBeLessThan(1.2);
    const positions = clip.tracks.find((track: { channel: string }) => track.channel === 'position').keys;
    for (const key of positions) for (let i = 0; i < 3; i++) expect(key.value[i]).toBeCloseTo(positions[0].value[i], 6);
    expect((await info()).paused).toBe(false);
  } finally { sender.close(); }
});

test('phone stream drives a transient camera and records an undoable, persistent camera block with a returned preview', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const sender = await pair(page);
  try {
    let previews = 0; sender.phone.on('message', (_data, binary) => { if (binary) previews++; });
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Record camera move', exact: true })).toBeEnabled();
    const original = (await scene(page)).project;
    await page.waitForTimeout(250);
    expect((await scene(page)).project).toEqual(original);
    await page.getByRole('button', { name: 'Record camera move', exact: true }).click();
    await page.waitForTimeout(650);
    await page.getByRole('button', { name: /Stop & save/ }).click();
    const recorded = await scene(page), clip = recorded.project.clips[0];
    expect(recorded.phoneControl).toBe(false);
    expect(clip.name).toBe('Phone camera take'); expect(clip.tracks).toHaveLength(2);
    expect(clip.tracks[0].keys.length).toBeGreaterThan(10);
    expect(clip.tracks[0].keys.at(-1).value).not.toEqual(clip.tracks[0].keys[0].value);
    expect(recorded.project.objects).toEqual(original.objects);
    await expect.poll(() => previews).toBeGreaterThan(0);
    const releasedPreviews = previews;
    await page.waitForTimeout(2000);
    // Releasing control keeps the connected phone's live view running.
    // A dormant viewport otherwise only wakes for one-second statistics.
    expect(previews - releasedPreviews).toBeGreaterThan(3);
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await scene(page)).project).toEqual(original);
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
    await page.screenshot({ path: 'test-results/phone-camera-take.png', fullPage: true });
    await page.reload(); expect((await scene(page)).project.clips[0]).toEqual(clip);
    expect(errors).toEqual([]);
  } finally { sender.close(); }
});

test('sparse camera keys keep live tracking and preview settings independent and remain editable', async ({ page }) => {
  const sender = await pair(page);
  const info = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; const camera = (await import(path)).phoneCamera; return { state: camera.get(), pose: camera.pose() }; });
  try {
    await page.getByText('Recording settings', { exact: true }).click();
    const interval = page.getByRole('combobox', { name: 'Save key every', exact: true });
    const interpolation = page.getByRole('combobox', { name: 'Recording interpolation', exact: true });
    await interval.selectOption('6'); await interpolation.selectOption('smooth');
    const preview = (await info()).state.preview;
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await page.getByRole('button', { name: 'Record camera move', exact: true }).click();
    await expect(interval).toBeDisabled(); await expect(interpolation).toBeDisabled();
    const before = (await info()).pose;
    const rejected = await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.configureRecording({ intervalFrames: 30, ease: 'linear' }); });
    expect(rejected).toBe(false);
    await page.waitForTimeout(750);
    const live = await info();
    expect(live.pose.time - before.time).toBeGreaterThan(.4);
    expect(live.pose.position).not.toEqual(before.position);
    expect(live.state.preview.mode).toBe(preview.mode); expect(live.state.preview.fps).toBe(preview.fps);
    await page.getByRole('button', { name: /Stop & save/ }).click();
    const clip = (await scene(page)).project.clips[0];
    for (const track of clip.tracks) {
      const keys = track.keys;
      expect(keys.length).toBeLessThan(Math.floor(clip.duration * 30));
      expect(keys[0].time).toBe(0); expect(keys.at(-1).time).toBeCloseTo(clip.sourceDuration);
      expect(keys.every((key: { ease: string }) => key.ease === 'smooth')).toBe(true);
      for (let i = 1; i < keys.length - 1; i++) expect(keys[i].time - keys[i - 1].time).toBeCloseTo(.2);
    }
    await expect(interval).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await interval.scrollIntoViewIfNeeded(); await expect(interval).toBeVisible();
    const bounds = (await interval.boundingBox())!; expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: 'test-results/phone-camera-recording-options-mobile.png', fullPage: true });
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.selectClip(studio.get().project.clips[0].id, true); });
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Animate', exact: true }).click(); if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Phone camera take keyframes', exact: true })).toBeVisible();
  } finally { sender.close(); }
});

test('limited tracking stops and saves the captured portion without reconnect jumps', async ({ page }) => {
  const sender = await pair(page);
  try {
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await page.getByRole('button', { name: 'Record camera move', exact: true }).click();
    await page.waitForTimeout(300); sender.limited();
    await expect(page.getByText(/Tracking is limited\. The captured portion/)).toBeVisible();
    expect((await scene(page)).phoneControl).toBe(false);
    expect((await scene(page)).project.clips).toHaveLength(1);
    await expect(page.getByRole('button', { name: 'Record camera move', exact: true })).toBeDisabled();
    await page.screenshot({ path: 'test-results/phone-camera-panel.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    const tools = (await page.locator('.header-transform-tools').boundingBox())!, actions = (await page.locator('.header-actions').boundingBox())!;
    expect(tools.x + tools.width).toBeLessThanOrEqual(actions.x);
    await page.screenshot({ path: 'test-results/phone-camera-mobile.png', fullPage: true });
  } finally { sender.close(); }
});

test('leaving during a take immediately persists the captured motion', async ({ page }) => {
  const sender = await pair(page);
  try {
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await page.getByRole('button', { name: 'Record camera move', exact: true }).click();
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('take-one-scene-v1')!));
    expect(saved.clips).toHaveLength(1);
    await page.reload(); expect((await scene(page)).project.clips).toEqual(saved.clips);
  } finally { sender.close(); }
});

test('fills narrow and expanded phone panes without letterboxing the camera', async ({ page }) => {
  await page.goto('/phone-receiver.html');
  await page.evaluate(async () => {
    await window.receiver.accept({ type: 'preview-config', version: 1, mode: 'jpeg', fps: 30, streamId: crypto.randomUUID() });
    const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 270;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff'; context.fillRect(0, 0, 480, 270);
    context.fillStyle = '#f00'; context.fillRect(0, 0, 40, 270);
    context.fillStyle = '#00f'; context.fillRect(440, 0, 40, 270);
    context.fillStyle = '#0f0'; context.fillRect(0, 0, 480, 16);
    context.fillStyle = '#f0f'; context.fillRect(0, 254, 480, 16);
    await window.receiver.accept({ type: 'jpeg', data: canvas.toDataURL('image/jpeg', 1).split(',')[1] });
  });
  await expect(page.locator('#jpeg')).toBeVisible();
  for (const width of [640, 956]) {
    await page.setViewportSize({ width, height: 440 });
    await expect(page.locator('#jpeg')).toHaveCSS('object-fit', 'cover');
    expect(await page.locator('#jpeg').boundingBox()).toMatchObject({ x: 0, y: 0, width, height: 440 });
    const screenshot = (await page.screenshot()).toString('base64');
    const edges = await page.evaluate(async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return [[6, 220], [image.width - 6, 220], [image.width / 2, 6], [image.width / 2, 434]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3));
    }, screenshot);
    const colors = width === 640
      ? [[255, 255, 255], [255, 255, 255], [0, 255, 0], [255, 0, 255]]
      : [[255, 0, 0], [0, 0, 255], [255, 255, 255], [255, 255, 255]];
    for (const [index, expected] of colors.entries()) {
      for (let channel = 0; channel < 3; channel++) expect(Math.abs(edges[index][channel] - expected[channel])).toBeLessThan(8);
    }
  }
  await expect(page.locator('#video')).toHaveCSS('object-fit', 'cover');
});

test('centers the disconnected placeholder until decoded frames arrive and restores it when the stream stops', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/phone-receiver.html');
  const placeholder = page.locator('#disconnected'), jpeg = page.locator('#jpeg');
  await expect(placeholder).toBeVisible();
  await expect(placeholder).toHaveText('Camera is disconnected');
  await expect(jpeg).toBeHidden();
  await expect(jpeg).toHaveAttribute('alt', '');
  const icon = (await placeholder.locator('svg').boundingBox())!, label = (await placeholder.locator('p').boundingBox())!;
  expect(icon.x + icon.width / 2).toBeCloseTo(422, 0);
  expect(label.x + label.width / 2).toBeCloseTo(422, 0);
  expect((icon.y + label.y + label.height) / 2).toBeCloseTo(195, 0);
  await page.screenshot({ path: 'test-results/phone-camera-disconnected.png' });
  await page.evaluate(() => window.receiver.accept({ type: 'preview-config', version: 1, mode: 'jpeg', fps: 60, streamId: crypto.randomUUID() }));
  await expect(placeholder).toBeVisible(); await expect(jpeg).toBeHidden();
  await page.evaluate(() => window.receiver.accept({ type: 'jpeg', data: 'invalid-image' }));
  await page.waitForTimeout(100);
  await expect(placeholder).toBeVisible(); await expect(jpeg).toBeHidden();
  const frame = () => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 270;
    canvas.getContext('2d')!.fillRect(0, 0, 480, 270);
    return window.receiver.accept({ type: 'jpeg', data: canvas.toDataURL('image/jpeg').split(',')[1] });
  });
  await frame(); await expect(placeholder).toBeHidden(); await expect(jpeg).toBeVisible();
  await expect(placeholder).toBeVisible({ timeout: 4000 });
  await frame(); await expect(placeholder).toBeHidden();
  await page.evaluate(() => window.receiver.close());
  await expect(placeholder).toBeVisible(); await expect(jpeg).toBeHidden();
});

test('compares actual JPEG and WebRTC pixels, measures 20 pulses and cleans up on switching', async ({ page, browser }) => {
  test.setTimeout(90000);
  const sender = await pair(page), receiver = await browser.newPage();
  const errors: string[] = [], diagnostics: PhoneDiagnostics[] = [];
  receiver.on('pageerror', error => errors.push(error.message));
  await receiver.exposeFunction('nativeMessage', (message: { type: string }) => {
    if (message.type === 'receiver-ready') sender.phone.send(JSON.stringify({ type: 'preview-ready', version: 1 }));
    else { if (message.type === 'diagnostics') diagnostics.push(message as PhoneDiagnostics); sender.phone.send(JSON.stringify(message)); }
  });
  await receiver.addInitScript(() => {
    Object.assign(window, { webkit: { messageHandlers: { receiver: { postMessage: (value: unknown) => window.nativeMessage(value) } } } });
  });
  sender.phone.on('message', (data, binary) => {
    const message = binary ? { type: 'jpeg', data: data.toString('base64') } : JSON.parse(data.toString());
    if (['jpeg', 'preview-config', 'signal', 'render-stats'].includes(message.type)) void receiver.evaluate(value => window.receiver.accept(value), message).catch(() => {});
  });
  try {
    await receiver.goto(new URL('/phone-receiver.html', page.url()).href);
    // Exercise legacy transport directly; phone mapping now exposes only WebRTC.
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('jpeg'); });
    await expect(receiver.locator('#hud')).toBeHidden();
    await expect(receiver.getByRole('alert')).toBeHidden();
    await receiver.evaluate(() => window.receiver.accept({ type: 'debug', enabled: true }));
    await expect(receiver.locator('#hud')).toBeVisible();
    await page.getByRole('button', { name: 'Phone camera options' }).click();
    await page.getByRole('menuitemradio', { name: 'Debug information' }).click();
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    const pulse = receiver.getByRole('button', { name: 'Run 20 latency pulses' });
    await expect(pulse).toBeEnabled(); await expect(receiver.locator('#disconnected')).toBeHidden(); await pulse.click();
    await expect.poll(() => diagnostics.at(-1)?.samples.length, { timeout: 20000 }).toBe(20);
    expect(diagnostics.at(-1)?.timedOut).toBe(0);
    await page.getByText('Preview settings', { exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Preview mode', exact: true })).toHaveCount(0);
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('webrtc'); });
    await expect(receiver.locator('#video')).toBeVisible();
    await expect.poll(() => diagnostics.at(-1)?.fps, { timeout: 15000 }).toBeGreaterThan(0);
    await expect(receiver.locator('#disconnected')).toBeHidden();
    expect(await receiver.locator('video').evaluate(el => (el as HTMLVideoElement).srcObject instanceof MediaStream && ((el as HTMLVideoElement).srcObject as MediaStream).getAudioTracks().length)).toBe(0);
    await expect(pulse).toBeEnabled(); await pulse.click();
    await expect.poll(() => diagnostics.at(-1)?.samples.length, { timeout: 20000 }).toBe(20);
    expect(diagnostics.at(-1)?.timedOut).toBe(0);
    await page.getByRole('button', { name: 'Record camera move', exact: true }).click();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: /Stop & save/ }).click();
    expect((await scene(page)).project.clips).toHaveLength(1);
    const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export latency results' }).click();
    expect((await download).suggestedFilename()).toContain('webrtc');
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; await (await import(path)).phoneCamera.configurePreview('jpeg'); });
    await expect(receiver.locator('#video')).toBeHidden();
    expect(await receiver.locator('video').evaluate(el => (el as HTMLVideoElement).srcObject)).toBeNull();
    await expect(receiver.locator('#jpeg')).toBeVisible();
    await expect(pulse).toBeEnabled(); await pulse.click();
    await receiver.evaluate(() => window.receiver.accept({ type: 'debug', enabled: false }));
    await expect(receiver.locator('#hud')).toBeHidden();
    await expect.poll(() => diagnostics.at(-1)?.status).toContain('stopped');
    // Playback problems remain actionable even when the stats are hidden.
    await receiver.evaluate(async () => {
      Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true });
      await window.receiver.accept({ type: 'preview-config', version: 1, mode: 'webrtc', fps: 60, streamId: crypto.randomUUID() });
    });
    await expect(receiver.getByRole('alert')).toHaveText('WebRTC is unavailable in this web view.');
    await expect(receiver.getByRole('alert')).toBeVisible();
    await expect(receiver.locator('#disconnected')).toBeVisible();
    await expect(receiver.locator('#hud')).toBeHidden();
    expect(errors).toEqual([]);
  } finally { sender.close(); await receiver.close(); }
});
