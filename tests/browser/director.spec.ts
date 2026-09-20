import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { Project } from '../../src/core/project';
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
  await page.getByRole('button', { name: 'Pick placement point', exact: true }).click();
  const canvas = page.getByLabel('Interactive 3D character viewport'); const bounds = (await canvas.boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width * .3, bounds.y + bounds.height * .7);
  await expect(page.getByRole('button', { name: 'Placement point set' })).toBeVisible();
}
async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message director' }).fill(text);
  await page.getByRole('button', { name: 'Send to director' }).click();
}

test('director clarifies, previews, applies and saves a desk with undo/redo', async ({ page }) => {
  await openDirector(page);
  await ask(page, 'Add a desk here');
  await expect(page.getByRole('log')).toContainText('Click Pick placement point');
  expect((await scene(page)).objects).toHaveLength(1);
  await markFloor(page); await ask(page, 'Add a desk here');
  const proposal = page.getByRole('region', { name: 'Director proposal' });
  await expect(proposal).toBeVisible(); expect((await scene(page)).objects).toHaveLength(1);
  await proposal.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText('Suggestion preview · not applied')).toBeVisible(); expect((await scene(page)).objects).toHaveLength(1);
  await proposal.getByRole('button', { name: 'End preview' }).click();
  await ask(page, 'Yes please');
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  const applied = await scene(page); expect(applied.objects).toHaveLength(2); expect(applied.objects[1]!.geometry!.parts).toHaveLength(5);
  await page.screenshot({ path: 'test-results-director/director-desktop.png' });
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); expect((await scene(page)).objects).toHaveLength(1);
  await page.getByRole('button', { name: 'Director', exact: true }).focus(); await page.keyboard.press('Control+Shift+Z'); expect((await scene(page)).objects).toHaveLength(2);
  await page.getByRole('button', { name: 'Save current project' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saving project' })).toHaveCount(0);
  await page.reload(); await expect.poll(async () => (await scene(page)).objects.length).toBe(2);
  expect((await scene(page)).objects[1]!.geometry!.parts).toHaveLength(5);
  const guide = await page.evaluate(async () => { const path = '/src/scene/guideExport.ts'; const { blob } = await (await import(path)).exportGuide(); return { size: blob.size, type: blob.type }; });
  expect(guide.size).toBeGreaterThan(1000); expect(guide.type).toContain('video/');
});

test('demo Director deterministically builds, moves and clears a classroom audience', async ({ page }) => {
  await openDirector(page);
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const studio = (await import(storePath)).studio; studio.openProject((await import(projectPath)).makeProject()); studio.demo();
  });
  await expect(page.getByText('Demo cache', { exact: true })).toBeVisible();
  await ask(page, 'Create a classroom with a long desk, projector screen, four chairs and humanoids');
  const proposal = page.getByRole('region', { name: 'Director proposal' });
  await expect(proposal).toContainText('four evenly spaced chairs');
  await proposal.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText('Suggestion preview · not applied')).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results-director/demo-classroom-preview.png' });
  await proposal.getByRole('button', { name: 'End preview' }).click();
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).objects.length).toBe(11);
  expect((await scene(page)).camera).toBeUndefined();

  await ask(page, 'Move the desk 2m farther from the chairs');
  await page.getByRole('region', { name: 'Director proposal' }).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).objects.find(object => object.id === 'demo-classroom-table')?.position).toEqual([0, 0, -2]);

  await ask(page, 'Remove the humanoids');
  await page.getByRole('region', { name: 'Director proposal' }).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).objects.filter(object => object.kind === 'humanoid').map(object => object.id)).toEqual(['humanoid']);
  expect((await scene(page)).objects).toHaveLength(7);
});

test('cancel leaves the scene unchanged and a scene edit requires renewed approval', async ({ page }) => {
  await openDirector(page); await markFloor(page); await ask(page, 'Add a desk here');
  const proposal = page.getByRole('region', { name: 'Director proposal' });
  await proposal.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(proposal).toHaveCount(0); expect((await scene(page)).objects).toHaveLength(1);
  await ask(page, 'Add a desk here'); await expect(proposal).toBeVisible();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.addBox(); });
  await proposal.getByRole('button', { name: 'Refresh & review' }).click();
  await expect(page.getByRole('log')).toContainText('refreshed the proposal'); expect((await scene(page)).objects).toHaveLength(2);
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).objects.length).toBe(3);
});

test('YOLO applies requested changes directly and turning it off restores approval', async ({ page }) => {
  await openDirector(page);
  await page.getByRole('checkbox', { name: 'YOLO mode' }).check();
  await ask(page, 'Frame the character with the camera');
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  expect((await scene(page)).camera).toBeDefined();
  await expect(page.locator('.director-message.assistant')).toHaveCount(1);
  await expect(page.getByRole('log')).not.toContainText('approve');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await scene(page)).camera).toBeUndefined();
  await page.getByRole('checkbox', { name: 'YOLO mode' }).uncheck();
  await ask(page, 'Frame the character with the camera');
  await expect(page.getByRole('region', { name: 'Director proposal' })).toBeVisible();
  expect((await scene(page)).camera).toBeUndefined();
});

test('turning YOLO off while planning prevents automatic approval', async ({ page }) => {
  let release!: () => void, started = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/turns', async route => { const response = await route.fetch(); started = true; await gate; await route.fulfill({ response }); });
  await openDirector(page);
  await page.getByRole('checkbox', { name: 'YOLO mode' }).check();
  await ask(page, 'Frame the character with the camera');
  await expect.poll(() => started).toBe(true);
  await page.getByRole('checkbox', { name: 'YOLO mode' }).uncheck();
  release();
  await expect(page.getByRole('region', { name: 'Director proposal' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
  expect((await scene(page)).camera).toBeUndefined();
});

test('YOLO waits for an editor operation without asking to repeat its approved request', async ({ page }) => {
  await openDirector(page);
  await page.getByRole('checkbox', { name: 'YOLO mode' }).check();
  await page.route('**/api/director/proposals/*/decision', async route => {
    const response = await route.fetch();
    if (route.request().postDataJSON().decision === 'approve') await route.fulfill({ json: { ...await response.json(), status: 'ready' } });
    else await route.fulfill({ response });
  });
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.begin(); });
  await ask(page, 'Frame the character with the camera');
  await expect(page.getByRole('log')).toContainText('On it.');
  expect((await scene(page)).camera).toBeUndefined();
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.end(); });
  await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
  await expect(page.locator('.director-message.assistant')).toHaveCount(1);
});

test('clear chat removes the conversation and pending proposal without changing the scene', async ({ page }) => {
  await openDirector(page); const before = await scene(page);
  await ask(page, 'Frame the character with the camera');
  await expect(page.getByRole('region', { name: 'Director proposal' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear director chat', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Director proposal' })).toHaveCount(0);
  await expect(page.locator('.director-message')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What are we making?', exact: true })).toBeVisible();
  expect(await scene(page)).toEqual(before);
  const sessionState = await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', sessionPath = '/src/core/directorSession.ts';
    const studio = (await import(storePath)).studio;
    return (await import(sessionPath)).directorSession(studio.get().project.id).get();
  });
  expect(sessionState).toMatchObject({ messages: [], proposal: null, execution: null, busy: false, error: '' });
});

test('director places a relative marker through preview and approval then builds a desk there', async ({ page }) => {
  await openDirector(page);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const studio = (await import(path)).studio; studio.setValue([2, 0, -1]); });
  const before = await scene(page);
  const placement = () => page.evaluate(async () => { const path = '/src/core/store.ts'; const state = (await import(path)).studio.get(); return { marker: state.directorPlacement, preview: state.directorPreviewPlacement, undo: state.undoCount }; });
  const undo = (await placement()).undo;
  await ask(page, 'Place the marker 5 units to the right of the humanoid');
  const proposal = page.getByRole('region', { name: 'Director proposal' }); await expect(proposal).toContainText('world +X');
  expect((await placement()).marker).toBeNull();
  await proposal.getByRole('button', { name: 'Preview', exact: true }).click();
  expect(await placement()).toEqual({ marker: null, preview: [7, 0, -1], undo });
  await proposal.getByRole('button', { name: 'End preview' }).click(); expect((await placement()).preview).toBeNull();
  await proposal.getByRole('button', { name: 'Cancel', exact: true }).click(); expect((await placement()).marker).toBeNull();
  await ask(page, 'Place the marker 5 units to the right of the humanoid'); await expect(proposal).toBeVisible(); await ask(page, 'Yes please');
  await expect(page.getByText('Marker placed', { exact: true })).toBeVisible();
  expect(await placement()).toEqual({ marker: [7, 0, -1], preview: null, undo }); expect(await scene(page)).toEqual(before);
  await ask(page, 'Add a desk here'); await expect(proposal).toBeVisible(); await ask(page, 'Yes please');
  await expect.poll(async () => (await scene(page)).objects.length).toBe(2);
  expect((await scene(page)).objects[1].position).toEqual([7, 0, -1]);
});

test('director creates a camera and handles provider errors without a scene edit', async ({ page }) => {
  await openDirector(page); await ask(page, 'Frame the character with the camera');
  await page.getByRole('region', { name: 'Director proposal' }).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(async () => (await scene(page)).camera?.position).toEqual([0, 2, 5]);
  await ask(page, 'FAIL_DIRECTOR_TEST'); await expect(page.getByRole('alert')).toContainText('Test director failed');
  expect((await scene(page)).objects).toHaveLength(1);
});

test('director fits a mobile viewport with reachable input and approval controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await openDirector(page);
  await expect(page.getByRole('textbox', { name: 'Message director' })).toBeInViewport();
  await ask(page, 'Frame the character with the camera');
  await expect(page.getByRole('region', { name: 'Director proposal' }).getByRole('button', { name: 'Apply', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'test-results-director/director-mobile.png' });
});

test('delayed recovery cannot replace or apply over a newer approved request', async ({ page }) => {
  await openDirector(page);
  const recovered = await page.evaluate(async () => {
    const apiPath = '/src/core/api.ts', storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const api = (await import(apiPath)).api, project = (await import(storePath)).studio.get().project;
    const result = await api.directorTurn({ sessionId: (await import(projectPath)).uid(), project, context: { objectId: null, clipId: null, time: 0, placement: null }, messages: [], text: 'Frame the character with the camera' });
    localStorage.setItem('composition-director-execution', JSON.stringify({ projectId: project.id, sessionId: result.proposal.sessionId, executionId: result.proposal.id }));
    return { id: result.proposal.id, proposal: { ...result.proposal, status: 'approved' }, status: 'ready', animations: {} };
  });
  let release!: () => void, started = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/director/executions/${recovered.id}`, async route => { started = true; await gate; await route.fulfill({ json: recovered }); });
  await page.route('**/api/director/proposals/*/decision', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), status: 'running' } }); });
  await page.evaluate(async () => {
    const sessionPath = '/src/core/directorSession.ts', storePath = '/src/core/store.ts';
    const session = new (await import(sessionPath)).DirectorSession((await import(storePath)).studio.get().project.id);
    (window as unknown as { recoverySession: typeof session }).recoverySession = session;
    session.setActive(true);
  });
  await expect.poll(() => started).toBe(true);
  const newerId = await page.evaluate(async () => {
    const session = (window as unknown as { recoverySession: { send(text: string): Promise<void>; decide(decision: string): Promise<void>; get(): { proposal: { id: string } } } }).recoverySession;
    await session.send('Frame the character with the camera'); await session.decide('approve'); return session.get().proposal.id;
  });
  release(); await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as unknown as { recoverySession: { get(): { proposal: { id: string } } } }).recoverySession.get().proposal.id)).toBe(newerId);
  expect((await scene(page)).camera).toBeUndefined();
  await page.evaluate(() => (window as unknown as { recoverySession: { setActive(value: boolean): void } }).recoverySession.setActive(false));
});

test.describe('director voice', () => {
  test('cached demo voice uses ElevenLabs speech and suppresses Gemini paraphrases', async ({ page }) => {
    await page.addInitScript(() => {
      class TestAudio {
        onended: (() => void) | null = null; onerror: (() => void) | null = null;
        constructor(_src: string) {}
        play() { queueMicrotask(() => this.onended?.()); return Promise.resolve(); }
        pause() {}
      }
      Object.defineProperty(window, 'Audio', { configurable: true, value: TestAudio });
    });
    await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true, elevenLabsTts: true } }); });
    const spoken: string[] = [];
    await page.route('**/api/director/speech', async route => { spoken.push(route.request().postDataJSON().text); await route.fulfill({ contentType: 'audio/mpeg', body: 'speech' }); });
    let socket!: WebSocketRoute; const replies: { type: string; id?: string; result?: string }[] = [];
    await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => {
      if (typeof raw !== 'string') return; const data = JSON.parse(raw); replies.push(data);
      if (data.type === 'start') ws.send(JSON.stringify({ type: 'ready' }));
    }); });
    await openDirector(page);
    await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.demo(); });
    await page.getByRole('button', { name: 'Start director voice' }).click();
    await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
    socket.send(JSON.stringify({ type: 'input-start', turn: 1 }));
    socket.send(JSON.stringify({ type: 'transcript', role: 'user', text: 'Create a classroom with a long table, projector screen, four chairs and humanoids', turn: 1 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'demo-plan', name: 'director_request', args: { request: 'Create a classroom with a long table, projector screen, four chairs and humanoids' }, utterance: 'Create a classroom with a long table, projector screen, four chairs and humanoids', turn: 1 }));
    await expect.poll(() => replies.find(reply => reply.id === 'demo-plan')).toBeTruthy();
    const pending = JSON.parse(replies.find(reply => reply.id === 'demo-plan')!.result!).proposal;
    await expect.poll(() => spoken[0]).toBe('I’ll stage a classroom with a long table, a projector screen, four evenly spaced chairs with seated humanoids, and one presenter standing in front. Review the preview, then apply it.');
    socket.send(JSON.stringify({ type: 'input-start', turn: 2 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'demo-approval', name: 'director_decision', args: { decision: 'approve', proposalId: pending.id, revision: pending.revision }, utterance: 'Yes', turn: 2 }));
    await expect.poll(() => replies.find(reply => reply.id === 'demo-approval')).toBeTruthy();
    await expect.poll(async () => (await scene(page)).objects.length).toBe(11);
    expect(spoken).toHaveLength(2);
    socket.send(JSON.stringify({ type: 'transcript', role: 'assistant', text: 'Here is my improvised version.', turn: 1 }));
    await page.waitForTimeout(50);
    await expect(page.getByRole('log')).not.toContainText('improvised version');
    await page.getByRole('button', { name: 'Close director', exact: true }).click();
  });

  test('spoken approval uses the current proposal and stopping releases the microphone', async ({ page }) => {
    await page.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      (window as unknown as { directorTracks: MediaStreamTrack[] }).directorTracks = [];
      navigator.mediaDevices.getUserMedia = async constraints => { const stream = await original(constraints); (window as unknown as { directorTracks: MediaStreamTrack[] }).directorTracks.push(...stream.getTracks()); return stream; };
    });
    await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true } }); });
    let socket!: WebSocketRoute; const replies: { type: string; id?: string; result?: string }[] = [];
    await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => {
      if (typeof raw !== 'string') return; const data = JSON.parse(raw); replies.push(data);
      if (data.type === 'start') ws.send(JSON.stringify({ type: 'ready' }));
    }); });
    await openDirector(page); await markFloor(page);
    await page.getByRole('button', { name: 'Start director voice' }).click();
    await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
    socket.send(JSON.stringify({ type: 'transcript', role: 'user', text: 'Add a desk here', turn: 1 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'plan1', name: 'director_request', args: { request: 'Add a desk here' }, utterance: 'Add a desk here', turn: 1 }));
    await expect.poll(() => replies.find(reply => reply.id === 'plan1')).toBeTruthy();
    const pending = JSON.parse(replies.find(reply => reply.id === 'plan1')!.result!).proposal;
    socket.send(JSON.stringify({ type: 'input-start', turn: 2 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'bad-approval', name: 'director_decision', args: { decision: 'approve', proposalId: pending.id, revision: pending.revision }, utterance: 'Yes but make it larger', turn: 2 }));
    await expect.poll(() => replies.find(reply => reply.id === 'bad-approval')).toBeTruthy();
    expect(JSON.parse(replies.find(reply => reply.id === 'bad-approval')!.result!).error).toContain('clear yes'); expect((await scene(page)).objects).toHaveLength(1);
    socket.send(JSON.stringify({ type: 'input-start', turn: 3 }));
    socket.send(JSON.stringify({ type: 'tool-cancelled', id: 'cancel-before-dispatch' }));
    socket.send(JSON.stringify({ type: 'tool', id: 'cancel-before-dispatch', name: 'director_decision', args: { decision: 'approve', proposalId: pending.id, revision: pending.revision }, utterance: 'Yes please', turn: 3 }));
    await page.waitForTimeout(100); expect((await scene(page)).objects).toHaveLength(1);
    await page.evaluate(async () => { const storePath = '/src/core/store.ts'; const studio = (await import(storePath)).studio; studio.addBox(); });
    socket.send(JSON.stringify({ type: 'tool', id: 'stale-approval', name: 'director_decision', args: { decision: 'approve', proposalId: pending.id, revision: pending.revision }, utterance: 'Yes please', turn: 3 }));
    await expect.poll(() => replies.find(reply => reply.id === 'stale-approval')).toBeTruthy();
    const refreshed = JSON.parse(replies.find(reply => reply.id === 'stale-approval')!.result!).proposal;
    expect(refreshed.revision).toBe(pending.revision + 1);
    socket.send(JSON.stringify({ type: 'tool', id: 'reused-approval', name: 'director_decision', args: { decision: 'approve', proposalId: refreshed.id, revision: refreshed.revision }, utterance: 'Yes please', turn: 3 }));
    await expect.poll(() => replies.find(reply => reply.id === 'reused-approval')).toBeTruthy();
    expect(JSON.parse(replies.find(reply => reply.id === 'reused-approval')!.result!).error).toContain('clear yes');
    await expect.poll(async () => (await scene(page)).objects.length).toBe(2);
    socket.send(JSON.stringify({ type: 'input-start', turn: 4 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'approve1', name: 'director_decision', args: { decision: 'approve', proposalId: refreshed.id, revision: refreshed.revision }, utterance: 'Yes please', turn: 4 }));
    await expect.poll(async () => (await scene(page)).objects.length).toBe(3);
    await page.getByRole('button', { name: 'Minimize director' }).click();
    await expect(page.getByRole('region', { name: 'Director voice controls' })).toBeVisible();
    await page.getByRole('button', { name: 'Stop director voice' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { directorTracks: MediaStreamTrack[] }).directorTracks.every(track => track.readyState === 'ended'))).toBe(true);
  });
  test('muting keeps an in-flight director request and connection alive, including in the dock', async ({ page }) => {
    await page.addInitScript(() => {
      class TestAudio {
        onended: (() => void) | null = null; onerror: (() => void) | null = null;
        constructor(_src: string) { (window as unknown as { directorAudio: TestAudio }).directorAudio = this; }
        play() { return Promise.resolve(); }
        pause() { (window as unknown as { speechPaused: boolean }).speechPaused = true; }
      }
      Object.defineProperty(window, 'Audio', { configurable: true, value: TestAudio });
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await original(constraints);
        (window as unknown as { directorTracks: MediaStreamTrack[] }).directorTracks = stream.getTracks();
        return stream;
      };
    });
    await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true, elevenLabsTts: true } }); });
    await page.route('**/api/director/speech', route => route.fulfill({ contentType: 'audio/mpeg', body: 'speech' }));
    let socket!: WebSocketRoute;
    const replies: { type: string; id?: string }[] = [];
    await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => {
      if (typeof raw !== 'string') return;
      const data = JSON.parse(raw); replies.push(data);
      if (data.type === 'start') ws.send(JSON.stringify({ type: 'ready' }));
    }); });
    let release!: () => void, started = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/director/turns', async route => { const response = await route.fetch(); started = true; await gate; await route.fulfill({ response }); });
    const tracks = () => page.evaluate(() => (window as unknown as { directorTracks: MediaStreamTrack[] }).directorTracks.map(track => ({ enabled: track.enabled, state: track.readyState })));
    await openDirector(page);
    await page.getByRole('button', { name: 'Start director voice' }).click();
    await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
    socket.send(JSON.stringify({ type: 'tool', id: 'muted-plan', name: 'director_request', args: { request: 'Frame the character with the camera' }, turn: 1 }));
    await expect.poll(() => started).toBe(true);
    await expect.poll(tracks).toEqual([{ enabled: false, state: 'live' }]);
    await page.getByRole('button', { name: 'Mute director microphone' }).click();
    release();
    await expect(page.getByRole('region', { name: 'Director proposal' })).toBeVisible();
    await expect.poll(() => replies.some(reply => reply.id === 'muted-plan')).toBe(true);
    await expect(page.getByRole('button', { name: 'Unmute director microphone' })).toContainText('Mic muted');
    expect(await tracks()).toEqual([{ enabled: false, state: 'live' }]);
    socket.send(JSON.stringify({ type: 'transcript', role: 'assistant', text: 'Ready while muted.', turn: 1 }));
    await expect(page.getByRole('log')).toContainText('Ready while muted.');
    socket.send(JSON.stringify({ type: 'turn-complete', text: 'Ready while muted.', turn: 1 }));
    await expect(page.getByText('Director is speaking...')).toBeVisible();
    await page.getByRole('button', { name: 'Unmute director microphone' }).click();
    expect(await tracks()).toEqual([{ enabled: false, state: 'live' }]);
    await page.getByRole('button', { name: 'Mute director microphone' }).click();
    await expect(page.getByText('Director is speaking...')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { speechPaused?: boolean }).speechPaused)).not.toBe(true);
    await page.evaluate(() => (window as unknown as { directorAudio: { onended(): void } }).directorAudio.onended());
    await expect(page.getByText('Director is speaking...')).toHaveCount(0);
    expect(await tracks()).toEqual([{ enabled: false, state: 'live' }]);
    await page.getByRole('button', { name: 'Unmute director microphone' }).click();
    await expect.poll(tracks).toEqual([{ enabled: true, state: 'live' }]);
    await page.getByRole('button', { name: 'Minimize director' }).click();
    await page.getByRole('button', { name: 'Mute director microphone' }).click();
    expect(await tracks()).toEqual([{ enabled: false, state: 'live' }]);
    await page.getByRole('button', { name: 'Unmute director microphone' }).click();
    expect(await tracks()).toEqual([{ enabled: true, state: 'live' }]);
    expect(replies.filter(reply => reply.type === 'start')).toHaveLength(1);
    await page.getByRole('button', { name: 'Stop director voice' }).click();
    await expect.poll(tracks).toEqual([{ enabled: true, state: 'ended' }]);
  });

  test('YOLO voice requests execute without a spoken approval', async ({ page }) => {
    await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true } }); });
    let socket!: WebSocketRoute;
    const replies: { type: string; id?: string; result?: string }[] = [];
    await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => {
      if (typeof raw !== 'string') return;
      const data = JSON.parse(raw); replies.push(data);
      if (data.type === 'start') ws.send(JSON.stringify({ type: 'ready' }));
    }); });
    await openDirector(page);
    await page.getByRole('checkbox', { name: 'YOLO mode' }).check();
    await page.getByRole('button', { name: 'Start director voice' }).click();
    await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
    socket.send(JSON.stringify({ type: 'input-start', turn: 1 }));
    socket.send(JSON.stringify({ type: 'transcript', role: 'user', text: 'Frame the character with the camera', turn: 1 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'yolo-plan', name: 'director_request', args: { request: 'Frame the character with the camera' }, turn: 1 }));
    await expect.poll(() => replies.some(reply => reply.id === 'yolo-plan')).toBe(true);
    await expect(page.getByText('Changes applied', { exact: true })).toBeVisible();
    expect((await scene(page)).camera).toBeDefined();
    expect(JSON.parse(replies.find(reply => reply.id === 'yolo-plan')!.result!).proposal.status).not.toBe('pending');
    await page.getByRole('button', { name: 'Close director', exact: true }).click();
  });

  test('microphone denial leaves typed chat usable', async ({ page }) => {
    await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); }; });
    await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true } }); });
    await openDirector(page); await page.getByRole('button', { name: 'Start director voice' }).click();
    await expect(page.getByRole('alert')).toContainText('Microphone access was denied');
    await ask(page, 'Frame the character with the camera'); await expect(page.getByRole('region', { name: 'Director proposal' })).toBeVisible();
  });
  test('an interrupted approval cannot apply after its delayed HTTP response', async ({ page }) => {
    await page.route('**/api/capabilities', async route => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), directorVoice: true } }); });
    let socket!: WebSocketRoute;
    await page.routeWebSocket('**/api/director/live', ws => { socket = ws; ws.onMessage(raw => { if (typeof raw === 'string' && JSON.parse(raw).type === 'start') ws.send(JSON.stringify({ type: 'ready' })); }); });
    await openDirector(page); await ask(page, 'Frame the character with the camera');
    await expect(page.getByRole('region', { name: 'Director proposal' })).toBeVisible();
    const pending = await page.evaluate(async () => { const storePath = '/src/core/store.ts', sessionPath = '/src/core/directorSession.ts'; const studio = (await import(storePath)).studio; return (await import(sessionPath)).directorSession(studio.get().project.id).get().proposal; });
    let release!: () => void, started = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/director/proposals/*/decision', async route => {
      if (route.request().postDataJSON().decision !== 'approve') { await route.continue(); return; }
      const response = await route.fetch(); started = true; await gate; await route.fulfill({ response });
    });
    await page.getByRole('button', { name: 'Start director voice' }).click(); await expect(page.getByRole('button', { name: 'Mute director microphone' })).toContainText('listening');
    socket.send(JSON.stringify({ type: 'input-start', turn: 1 }));
    socket.send(JSON.stringify({ type: 'tool', id: 'interrupt-approval', name: 'director_decision', args: { decision: 'approve', proposalId: pending.id, revision: pending.revision }, utterance: 'Yes please', turn: 1 }));
    await expect.poll(() => started).toBe(true);
    socket.send(JSON.stringify({ type: 'tool-cancelled', id: 'interrupt-approval' })); await page.waitForTimeout(80); release();
    await expect.poll(() => page.evaluate(async () => { const storePath = '/src/core/store.ts', sessionPath = '/src/core/directorSession.ts'; const studio = (await import(storePath)).studio; return (await import(sessionPath)).directorSession(studio.get().project.id).get().execution?.status; })).toBe('cancelled');
    expect((await scene(page)).camera).toBeUndefined();
    await page.getByRole('button', { name: 'Close director', exact: true }).click();
  });
});
