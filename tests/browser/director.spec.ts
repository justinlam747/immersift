import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { Project } from '../../src/core/project';
import type { DirectorSession } from '../../src/core/directorSession';
test.use({ permissions: ['microphone'], launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

async function scene(page: Page) {
  return page.evaluate<Project>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}
async function openDirector(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
}
async function markFloor(page: Page) {
  await page.getByText('Options', { exact: true }).click();
  await page.getByRole('button', { name: 'Pick placement point', exact: true }).click();
  const canvas = page.getByLabel('Interactive 3D character viewport'); const bounds = (await canvas.boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width * .3, bounds.y + bounds.height * .7);
  await expect(page.getByRole('button', { name: 'Placement point set' })).toBeVisible();
}
async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message director' }).fill(text);
  await page.getByRole('button', { name: 'Send to director' }).click();
}

test('Director clarifies and applies a desk through chat with undo and saved persistence', async ({ page }) => {
  await openDirector(page); await ask(page, 'Add a desk here');
  await expect(page.getByRole('log')).toContainText('Click Pick placement point');
  expect((await scene(page)).objects).toHaveLength(1);
  await markFloor(page); await ask(page, 'Add a desk here');
  await expect.poll(async () => (await scene(page)).objects.length).toBe(2);
  await expect(page.getByRole('log')).toContainText('Changes applied');
  await expect(page.getByRole('region', { name: 'Director proposal' })).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'YOLO mode' })).toHaveCount(0);
  expect((await scene(page)).objects[1].geometry!.parts).toHaveLength(5);
  await page.getByRole('button', { name: 'Director', exact: true }).focus(); await page.keyboard.press('Control+Z'); expect((await scene(page)).objects).toHaveLength(1);
  await page.getByRole('button', { name: 'Director', exact: true }).focus(); await page.keyboard.press('Control+Shift+Z'); expect((await scene(page)).objects).toHaveLength(2);
  await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saving project' })).toHaveCount(0);
  await page.reload(); await expect.poll(async () => (await scene(page)).objects.length).toBe(2);
});

test('editing during planning does not require refreshing or approving the request', async ({ page }) => {
  let release!: () => void, started = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => { const response = await route.fetch(); started = true; await gate; await route.fulfill({ response }); });
  await openDirector(page); await ask(page, 'Frame the character with the camera');
  await expect.poll(() => started).toBe(true);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addBox(); });
  release();
  await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
  expect((await scene(page)).objects).toHaveLength(2);
  await expect(page.getByRole('log')).toContainText('Changes applied');
  await expect(page.getByRole('button', { name: 'Refresh & review' })).toHaveCount(0);
});

test('keeps a typed request alive while hidden and applies its result when the editor is visible again', async ({ page }) => {
  let release!: () => void, started = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => {
    const response = await route.fetch(); started = true; await gate; await route.fulfill({ response });
  });
  const director = () => page.evaluate<ReturnType<DirectorSession['get']>>(async () => {
    const storePath = '/src/core/store.ts', sessionPath = '/src/core/directorSession.ts';
    const { studio } = await import(storePath), { directorSession } = await import(sessionPath);
    return directorSession(studio.get().project.id).get();
  });
  await openDirector(page);
  const before = await scene(page);
  try {
    await ask(page, 'Frame the character with the camera');
    await expect.poll(() => started).toBe(true);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect((await director()).busy).toBe(true);
    release();
    await expect.poll(async () => (await director()).execution?.status).toBe('ready');
    expect((await scene(page)).camera).toEqual(before.camera);
    expect((await director()).messages.some(message => message.stage === 'Stopped')).toBe(false);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
    await expect(page.getByRole('log')).toContainText('Changes applied');
  } finally {
    release();
    await page.evaluate(() => { Reflect.deleteProperty(document, 'hidden'); document.dispatchEvent(new Event('visibilitychange')); });
  }
});

test('editing during preparation preserves the request and unrelated edits', async ({ page }) => {
  let execution: any;
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch();
    if (route.request().postDataJSON().decision === 'approve') { execution = { ...await response.json(), status: 'running' }; await route.fulfill({ json: execution }); }
    else await route.fulfill({ response });
  });
  await page.route('**/api/director/executions/*', async route => route.fulfill({ json: execution }));
  await openDirector(page); await ask(page, 'Frame the character with the camera');
  await expect(page.getByRole('log')).toContainText('Preparing your changes');
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addBox(); });
  execution.status = 'ready';
  await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
  expect((await scene(page)).objects).toHaveLength(2);
});

test('cancelling in chat prevents scene application', async ({ page }) => {
  let execution: any;
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch(); const result = await response.json();
    if (route.request().postDataJSON().decision === 'approve') { execution = { ...result, status: 'running' }; await route.fulfill({ json: execution }); }
    else await route.fulfill({ response });
  });
  await page.route('**/api/director/executions/*', async route => route.fulfill({ json: execution }));
  await openDirector(page); await ask(page, 'Frame the character with the camera');
  await expect(page.getByRole('log')).toContainText('Preparing your changes');
  await ask(page, 'cancel'); await expect(page.getByRole('log')).toContainText('Cancelled');
  expect((await scene(page)).camera).toBeUndefined();
});

test('Director reports provider failures in chat and clear chat resets the conversation', async ({ page }) => {
  await openDirector(page); await ask(page, 'FAIL_DIRECTOR_TEST');
  await expect(page.getByRole('log')).toContainText('Test director failed');
  expect((await scene(page)).objects).toHaveLength(1);
  await page.getByRole('button', { name: 'Clear director chat' }).click();
  await expect(page.locator('.director-message')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What are we making?' })).toBeVisible();
});

test('Director places a marker and creates a desk there without approval', async ({ page }) => {
  await openDirector(page);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.setValue([2, 0, -1]); });
  await ask(page, 'Place the marker 5 units to the right of the humanoid');
  await expect(page.getByRole('log')).toContainText('Marker placed');
  await ask(page, 'Add a desk here');
  await expect.poll(async () => (await scene(page)).objects.length).toBe(2);
  expect((await scene(page)).objects[1].position).toEqual([7, 0, -1]);
});

test('voice requests execute directly and stopping releases the microphone', async ({ page }) => {
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    (window as any).directorTracks = [];
    navigator.mediaDevices.getUserMedia = async constraints => { const stream = await original(constraints); (window as any).directorTracks.push(...stream.getTracks()); return stream; };
  });
  await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true } }); });
  let socket!: WebSocketRoute; const replies: any[] = [];
  await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => {
    if (typeof raw !== 'string') return; const data = JSON.parse(raw); replies.push(data);
    if (data.type === 'start') ws.send(JSON.stringify({ type: 'ready' }));
  }); });
  await openDirector(page); await page.getByRole('button', { name: 'Start director voice' }).click();
  await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
  socket.send(JSON.stringify({ type: 'input-start', turn: 1 }));
  socket.send(JSON.stringify({ type: 'tool', id: 'plan', name: 'director_request', args: { request: 'Frame the character with the camera' }, turn: 1 }));
  await expect.poll(() => replies.find(reply => reply.id === 'plan')).toBeTruthy();
  await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
  expect(JSON.parse(replies.find(reply => reply.id === 'plan').result).proposal.status).not.toBe('pending');
  await page.getByRole('button', { name: 'Minimize director' }).click();
  await page.getByRole('button', { name: 'Stop director voice' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).directorTracks.every((track: MediaStreamTrack) => track.readyState === 'ended'))).toBe(true);
});

test('a cancelled voice request cannot apply after a delayed start response', async ({ page }) => {
  await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true } }); });
  let socket!: WebSocketRoute;
  await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => { if (typeof raw === 'string' && JSON.parse(raw).type === 'start') ws.send(JSON.stringify({ type: 'ready' })); }); });
  let release!: () => void, started = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch();
    if (route.request().postDataJSON().decision === 'approve') { started = true; await gate; }
    await route.fulfill({ response });
  });
  await openDirector(page); await page.getByRole('button', { name: 'Start director voice' }).click();
  await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
  socket.send(JSON.stringify({ type: 'tool', id: 'interrupted', name: 'director_request', args: { request: 'Frame the character with the camera' }, turn: 1 }));
  await expect.poll(() => started).toBe(true);
  socket.send(JSON.stringify({ type: 'tool-cancelled', id: 'interrupted' })); await page.waitForTimeout(80); release();
  await expect(page.getByRole('textbox', { name: 'Message director' })).toBeEnabled();
  expect((await scene(page)).camera).toBeUndefined();
  await page.getByRole('button', { name: 'Close director', exact: true }).click();
});
