import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { Project } from '../../src/core/project';
import type { PhoneCameraState } from '../../src/scene/phoneCamera';
import { bodyPoseFixture } from '../fixtures/bodyPose';
import { enableObjectInteractions } from './helpers/experimental-interactions';

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));
const targetId = 'supporting-character';

async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const phonePath = '/src/scene/phoneCamera.ts', capturePath = '/src/scene/bodyCapture.ts', storePath = '/src/core/store.ts';
    const { phoneCamera } = await import(phonePath), { bodyCapture } = await import(capturePath), { studio } = await import(storePath);
    const editor = studio.get();
    return { phone: phoneCamera.get() as PhoneCameraState, capture: bodyCapture.get(), project: editor.project as Project,
      preview: editor.preview as Project | null, time: editor.time, undoCount: editor.undoCount, phoneControl: editor.phoneControl };
  });
}

async function openBodyCapture(page: Page, playhead = 1) {
  const raised = bodyPoseFixture(), lowered = bodyPoseFixture();
  // Use an actual anatomical fixture while lowering only the left arm in a later capture.
  for (const [index, y] of [[13, -.23], [15, .07], [17, .13], [19, .15], [21, .10]]) {
    lowered.worldLandmarks[index] = { x: .24, y, z: 0, visibility: .95 };
    lowered.landmarks[index] = { x: .572, y: .4 + y * .3, z: 0, visibility: .95 };
  }
  let workerLoads = 0;
  await page.route('**/forearmTracking.worker.ts*', route => {
    workerLoads++;
    return route.fulfill({ contentType: 'application/javascript', body: `
    const raised = ${JSON.stringify(raised)}, lowered = ${JSON.stringify(lowered)};
    self.postMessage({type:'ready',delegate:'GPU'});
    self.onmessage = ({data}) => {
      data.image.close();
      const body = {...(data.time < 100 ? raised : lowered), key:data.key, time:data.time};
      self.postMessage({type:'result',id:data.id,observation:{key:data.key,time:data.time,arms:[],inferenceMs:4,body}});
    };
  ` });
  });
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await page.evaluate(async ({ playhead, targetId }) => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeObject, makeProject } = await import(projectPath);
    const project = makeProject();
    studio.openProject({ ...project, duration: 10, objects: [...project.objects,
      { ...makeObject('humanoid'), id: targetId, name: 'Supporting character', position: [2, 0, 0],
        pose: { 'finger.thumb.1.L': [14, 0, 0], 'finger.index.1.R': [22, 0, 0] } }] });
    studio.patch({ time: playhead });
  }, { playhead, targetId });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('button', { name: 'Motion capture', exact: true }).click();
  const controls = page.getByRole('region', { name: 'Full-body posing', exact: true });
  await controls.getByRole('combobox', { name: 'Body capture character', exact: true }).selectOption(targetId);
  await expect.poll(async () => !!(await snapshot(page)).phone.pairing).toBe(true);
  const code = (await snapshot(page)).phone.pairing!.code;
  const address = `ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}`;
  const phone = new WebSocket(`${address}/phone?code=${code}`); await once(phone, 'open');
  let remoteState: Record<string, unknown> = {};
  phone.on('message', data => { const message = JSON.parse(data.toString()); if (message.type === 'state') remoteState = message; });
  await expect.poll(async () => (await snapshot(page)).phone.connected).toBe(true);
  const sensors = new WebSocket(`${address}/sensors?code=${code}`); await once(sensors, 'open');
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 160, 90);
    return canvas.toDataURL('image/jpeg', .85).split(',')[1];
  });
  let seq = 0, video = true, offset = 0;
  const timer = setInterval(() => {
    const time = offset + ++seq / 20;
    if (phone.readyState !== WebSocket.OPEN) return;
    phone.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    if (video && sensors.readyState === WebSocket.OPEN) sensors.send(JSON.stringify({ type: 'sensor-video', version: 1, seq, time,
      rgb: { width: 160, height: 90, jpeg } }));
  }, 50);
  return { controls, remoteState: () => remoteState, workerLoads: () => workerLoads, setVideo: (enabled: boolean) => { video = enabled; },
    lowerArm: () => { offset = 100; }, close: () => { clearInterval(timer); sensors.close(); phone.close(); } };
}

test('motion capture dents a squishy ball and saves its recovery for replay', async ({ page }, info) => {
  await enableObjectInteractions(page);
  const sender = await openBodyCapture(page, 0);
  try {
    await sender.controls.getByRole('button', { name: 'Add squishy ball', exact: true }).click();
    const ballId = await page.evaluate(async ({ targetId, observation }) => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', mannequinPath = '/src/scene/mannequin.ts';
      const { studio } = await import(storePath), { sample, sampleHumanoidPose, toQuaternion, HUMANOID_DIMENSIONS } = await import(projectPath);
      const model = await (await import(mannequinPath)).createMannequin();
      const project = studio.get().project, character = project.objects.find((object: { id: string }) => object.id === targetId)!;
      model.root.position.fromArray(sample(project, 'model', 'position', 0, targetId));
      model.root.quaternion.copy(toQuaternion(sample(project, 'model', 'rotation', 0, targetId)));
      model.root.scale.fromArray(character.dimensions.map((value: number, index: number) => value / HUMANOID_DIMENSIONS[index]));
      for (const [id, value] of Object.entries(sampleHumanoidPose(project, 0, targetId))) model.setJointPose(id, value);
      model.root.updateMatrixWorld(true);
      for (const [id, value] of Object.entries(model.retargetBody(observation))) model.setJointPose(id, value);
      model.root.updateMatrixWorld(true);
      const hand = model.getPartBounds('hand.L').getCenter(model.root.position.clone());
      const ball = project.objects.find((object: { squishy?: unknown }) => object.squishy)!;
      studio.patch({ frameRequest: studio.get().frameRequest + 1, project: { ...project, objects: project.objects.map((object: { id: string }) => object.id === ball.id
        ? { ...object, position: [hand.x, hand.y - ball.dimensions[1] / 2, hand.z + .2] } : object) } });
      model.dispose(); return ball.id;
    }, { targetId, observation: bodyPoseFixture() });
    const amount = () => page.evaluate(async ballId => {
      const path = '/src/scene/bodyCapture.ts';
      return (await import(path)).bodyCapture.deformations().find((value: { objectId: string }) => value.objectId === ballId)?.pose.amount ?? 0;
    }, ballId);
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(amount).toBeGreaterThan(.15);
    await sender.controls.getByRole('button', { name: 'Record body take', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.elapsed).toBeGreaterThan(.3);
    await page.screenshot({ path: info.outputPath('squishy-ball-contact.png') });
    sender.lowerArm();
    await expect.poll(amount).toBeLessThan(.02);
    await sender.controls.getByRole('button', { name: 'Save body take', exact: true }).click();
    const saved = await snapshot(page), clip = saved.project.clips!.find(clip => clip.objectId === ballId)!;
    expect(clip.deformation).toBeDefined();
    expect(Math.max(...clip.deformation!.samples.map(frame => frame.amount))).toBeGreaterThan(.15);
    expect(clip.deformation!.samples.at(-1)!.amount).toBeLessThan(.03);
    expect(saved.project.clips!.some(clip => clip.objectId === targetId)).toBe(true);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('take-one-scene-v1'))).toContain('deformation');
    await page.reload();
    await expect.poll(async () => (await snapshot(page)).project.clips?.some(clip => clip.objectId === ballId)).toBe(true);
    const replay = await page.evaluate(async ({ ballId, time }) => {
      const storePath = '/src/core/store.ts', squishPath = '/src/core/squishyBall.ts';
      const { studio } = await import(storePath); studio.seek(time);
      return (await import(squishPath)).sampleSquish(studio.get().project, time, ballId)?.amount;
    }, { ballId, time: clip.start });
    expect(replay).toBeGreaterThan(.15);
  } finally { sender.close(); }
});

test('the main scene phone feed stays visible while full-body movement updates its preview', async ({ page }) => {
  const sender = await openBodyCapture(page);
  const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
  const feed = viewport.getByRole('region', { name: 'Phone feed', exact: true });
  try {
    await page.getByRole('combobox', { name: 'View 1 type', exact: true }).selectOption('phone');
    await expect(feed).toBeVisible();
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    await expect(feed).toBeVisible();
    const raised = (await snapshot(page)).preview!.objects.find(object => object.id === targetId)!.pose!['arm.L'];
    sender.lowerArm();
    await expect.poll(async () => distance((await snapshot(page)).preview!.objects.find(object => object.id === targetId)!.pose!['arm.L'], raised)).toBeGreaterThan(40);
    await expect(feed).toBeVisible();
    await expect(feed.locator('canvas')).toHaveAttribute('width', '160');
    await expect(page.locator('.preview-banner')).toHaveCount(0);
  } finally { sender.close(); }
});

test('full-body phone preview isolates the selected character, expires stale RGB and saves an undoable pose', async ({ page }) => {
  const sender = await openBodyCapture(page);
  try {
    const original = await snapshot(page);
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    await expect.poll(() => sender.remoteState().bodyTracking).toBe(true);
    const live = await snapshot(page), target = live.preview!.objects.find(object => object.id === targetId)!;
    expect(live.phone).toMatchObject({ bodyTracking: true, aligned: false, mode: 'camera', handTracking: false });
    expect(live.phoneControl).toBe(false); expect(live.project).toEqual(original.project);
    expect(live.preview!.objects.find(object => object.id === 'humanoid')).toEqual(original.project.objects[0]);
    expect(target.position).toEqual([2, 0, 0]); expect(target.rotation).toEqual([0, 0, 0]);
    expect(distance(target.pose!['arm.L'], [0, 0, 12])).toBeGreaterThan(40);
    expect(distance(target.pose!['shin.L'], [0, 0, 0])).toBeGreaterThan(20);
    await expect(page.getByRole('button', { name: 'Phone movement', exact: true })).toBeDisabled();
    await expect(sender.controls.getByRole('combobox', { name: 'Body capture character', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Live phone camera feed', { exact: true })).toBeVisible();

    sender.setVideo(false);
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(false);
    expect((await snapshot(page)).preview).toBeNull();
    expect((await snapshot(page)).capture.active).toBe(true);
    await expect(sender.controls.getByRole('button', { name: 'Save body pose', exact: true })).toBeDisabled();
    sender.setVideo(true);
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    await sender.controls.getByRole('button', { name: 'Stop body capture', exact: true }).click();
    await expect.poll(() => sender.remoteState().bodyTracking).toBe(false);
    const stopped = await snapshot(page);
    expect(stopped.capture.active).toBe(false); expect(stopped.preview).toBeNull();
    expect(stopped.project).toEqual(original.project); expect(stopped.undoCount).toBe(original.undoCount);
    await expect(page.getByLabel('Live phone camera feed', { exact: true })).toBeVisible();
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    await sender.controls.getByRole('button', { name: 'Save body pose', exact: true }).click();
    await expect.poll(() => sender.remoteState().bodyTracking).toBe(false);
    const saved = await snapshot(page);
    expect(saved.capture.active).toBe(false); expect(saved.preview).toBeNull();
    expect(saved.undoCount).toBe(original.undoCount + 1);
    expect(saved.project.tracks.map(track => track.target)).toEqual(expect.arrayContaining([
      'hips', 'chest', 'head', 'arm.L', 'forearm.L', 'hand.L', 'arm.R', 'forearm.R', 'hand.R',
      'thigh.L', 'shin.L', 'foot.L', 'thigh.R', 'shin.R', 'foot.R',
    ]));
    expect(saved.project.tracks.every(track => track.objectId === targetId && track.channel === 'rotation' && track.target !== 'model')).toBe(true);
    expect(saved.project.tracks.every(track => track.keys.some(key => key.time === 1))).toBe(true);
    expect(saved.project.objects).toEqual(original.project.objects);
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await snapshot(page)).project).toEqual(original.project);
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    expect((await snapshot(page)).project).toEqual(saved.project);
  } finally { sender.close(); }
});

test('full-body tracking keeps solving and reacquiring in the editor while Phone mapping is closed', async ({ page }) => {
  const sender = await openBodyCapture(page);
  try {
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    const raised = (await snapshot(page)).preview!.objects.find(object => object.id === targetId)!.pose!['arm.L'];
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true }).getByRole('region', { name: 'Phone feed', exact: true })).toHaveCount(0);
    expect(sender.workerLoads()).toBe(1);
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await expect(sender.controls).toHaveCount(0);
    expect((await snapshot(page)).capture).toMatchObject({ active: true, tracking: true, objectId: targetId });
    expect((await snapshot(page)).phone.bodyTracking).toBe(true);

    sender.lowerArm();
    await expect.poll(async () => {
      const arm = (await snapshot(page)).preview?.objects.find(object => object.id === targetId)?.pose?.['arm.L'];
      return arm ? distance(arm, raised) : 0;
    }).toBeGreaterThan(40);
    sender.setVideo(false);
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(false);
    const paused = await snapshot(page);
    expect(paused.capture.active).toBe(true); expect(paused.phone.bodyTracking).toBe(true); expect(paused.preview).toBeNull();
    sender.setVideo(true);
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);

    await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
    await expect(sender.controls.getByRole('combobox', { name: 'Body capture character', exact: true })).toHaveValue(targetId);
    await expect(sender.controls.getByRole('combobox', { name: 'Body capture character', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Live phone camera feed', { exact: true })).toBeVisible();
    expect(sender.workerLoads()).toBe(1);
    await sender.controls.getByRole('button', { name: 'Stop body capture', exact: true }).click();
    await expect.poll(() => sender.remoteState().bodyTracking).toBe(false);
    const stopped = await snapshot(page);
    expect(stopped.capture.active).toBe(false); expect(stopped.preview).toBeNull();
  } finally { sender.close(); }
});

test('full-body recording saves changing canonical joints and replays them after reload', async ({ page }) => {
  const sender = await openBodyCapture(page, 0);
  try {
    const original = (await snapshot(page)).project;
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    const raised = (await snapshot(page)).preview!.objects.find(object => object.id === targetId)!.pose!['arm.L'];
    await sender.controls.getByRole('button', { name: 'Record body take', exact: true }).click();
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await expect(sender.controls).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page)).capture.elapsed).toBeGreaterThan(.25);
    sender.lowerArm();
    await expect.poll(async () => distance((await snapshot(page)).preview!.objects.find(object => object.id === targetId)!.pose!['arm.L'], raised)).toBeGreaterThan(40);
    await expect.poll(async () => (await snapshot(page)).capture.elapsed).toBeGreaterThan(.8);
    expect((await snapshot(page)).capture).toMatchObject({ active: true, recording: true, objectId: targetId });
    await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
    await expect(sender.controls.getByRole('combobox', { name: 'Body capture character', exact: true })).toHaveValue(targetId);
    expect(sender.workerLoads()).toBe(1);
    await sender.controls.getByRole('button', { name: 'Save body take', exact: true }).click();
    await expect(sender.controls.getByLabel('Body capture status', { exact: true })).toHaveText('Full-body take saved to the timeline.');
    const recorded = await snapshot(page), clip = recorded.project.clips!.find(value => value.objectId === targetId)!;
    expect(recorded.capture.active).toBe(false); expect(recorded.preview).toBeNull(); expect(recorded.phone.bodyTracking).toBe(false);
    expect(clip.name).toBe('Phone full-body take');
    expect(clip.tracks.every(track => track.objectId === targetId)).toBe(true);
    expect(clip.tracks.filter(track => track.target !== 'model' && !track.target.startsWith('finger.') && track.channel === 'rotation')).toHaveLength(17);
    for (const [finger, value] of [['finger.thumb.1.L', 14], ['finger.index.1.R', 22]] as const) {
      expect(clip.tracks.find(track => track.target === finger)!.keys.every(key => distance(key.value, [value, 0, 0]) < .000001)).toBe(true);
    }
    const rootPosition = clip.tracks.find(track => track.target === 'model' && track.channel === 'position')!;
    expect(rootPosition.keys.every(key => distance(key.value, [2, 0, 0]) < .000001)).toBe(true);
    const arm = clip.tracks.find(track => track.target === 'arm.L')!;
    expect(arm.keys.length).toBeGreaterThan(3);
    const animated = arm.keys.find(key => distance(key.value, arm.keys[0].value) > 40)!;
    expect(animated).toBeDefined();
    expect(recorded.project.objects).toEqual(original.objects);
    const replay = () => page.evaluate(async ({ time, targetId }) => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath), { sample } = await import(projectPath);
      return sample(studio.get().project, 'arm.L', 'rotation', time, targetId);
    }, { time: clip.start + animated.time, targetId });
    expect(distance(await replay(), animated.value)).toBeLessThan(.000001);
    sender.close();
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Animate', exact: true }).click();
    await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).time).toBeGreaterThan(.3);
    await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
    await page.evaluate(async () => { const path = '/src/core/store.ts'; await (await import(path)).studio.persistNow(); });
    await page.reload();
    expect((await snapshot(page)).project.clips!.find(value => value.id === clip.id)).toEqual(JSON.parse(JSON.stringify(clip)));
    expect(distance(await replay(), animated.value)).toBeLessThan(.000001);
  } finally { sender.close(); }
});

test('a body recording stops at its last usable observation when RGB frames disappear', async ({ page }) => {
  const sender = await openBodyCapture(page, 0);
  try {
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    await sender.controls.getByRole('button', { name: 'Record body take', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.elapsed).toBeGreaterThan(.35);
    const last = await snapshot(page); sender.setVideo(false);
    await expect.poll(async () => (await snapshot(page)).capture.active).toBe(false);
    await expect(sender.controls.getByLabel('Body capture status', { exact: true })).toHaveText('Full-body take saved to the timeline.');
    const recorded = await snapshot(page), clip = recorded.project.clips!.find(value => value.objectId === targetId)!;
    expect(recorded.preview).toBeNull(); expect(recorded.phone.bodyTracking).toBe(false);
    expect(clip.sourceDuration).toBeLessThan(last.capture.elapsed + .25);
    expect(clip.tracks.every(track => track.keys.every(key => key.time <= clip.sourceDuration))).toBe(true);
  } finally { sender.close(); }
});

test('disconnecting the paired controller keeps the usable body take and its undo history', async ({ page }) => {
  const sender = await openBodyCapture(page, 0);
  try {
    const original = await snapshot(page);
    await sender.controls.getByRole('button', { name: 'Start body capture', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.tracking).toBe(true);
    await sender.controls.getByRole('button', { name: 'Record body take', exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).capture.elapsed).toBeGreaterThan(.35);
    const last = await page.evaluate(async () => {
      const phonePath = '/src/scene/phoneCamera.ts', capturePath = '/src/scene/bodyCapture.ts';
      const { phoneCamera } = await import(phonePath), { bodyCapture } = await import(capturePath);
      const elapsed = bodyCapture.get().elapsed; phoneCamera.disconnect(); return elapsed;
    });
    await expect.poll(async () => (await snapshot(page)).capture.active).toBe(false);
    await expect(sender.controls.getByLabel('Body capture status', { exact: true })).toHaveText('Full-body take saved to the timeline.');
    const recorded = await snapshot(page), clip = recorded.project.clips!.find(value => value.objectId === targetId)!;
    expect(recorded.phone).toMatchObject({ connected: false, pairing: null, bodyTracking: false });
    expect(recorded.preview).toBeNull(); expect(recorded.undoCount).toBe(original.undoCount + 1);
    expect(clip.sourceDuration).toBeGreaterThan(.3); expect(Math.abs(clip.sourceDuration - last)).toBeLessThan(1 / 30);
    expect(clip.tracks.every(track => track.objectId === targetId && track.keys.every(key => key.time <= clip.sourceDuration))).toBe(true);
    expect(recorded.project.objects).toEqual(original.project.objects);
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await snapshot(page)).project).toEqual(original.project);
  } finally { sender.close(); }
});

test('the real local MediaPipe worker returns no body from a blank RGB frame', async ({ page }) => {
  await page.goto('/#editor');
  const result = await page.evaluate(async () => {
    const path = '/src/scene/forearmTracker.ts';
    const { createForearmTracker } = await import(path), tracker = createForearmTracker();
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 160, 90);
    const image = new Image(); image.src = canvas.toDataURL(); await image.decode();
    try {
      const deadline = performance.now() + 45_000;
      while (!tracker.current() && !tracker.status().includes('unavailable') && performance.now() < deadline) {
        tracker.request(image, { key: 'blank-body-rgb', time: 1 });
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      return { status: tracker.status(), observation: tracker.current() };
    } finally { tracker.dispose(); }
  });
  expect(result.status).toMatch(/^MediaPipe Pose · (GPU|CPU)$/);
  expect(result.observation).toMatchObject({ key: 'blank-body-rgb', time: 1, arms: [] });
  expect(result.observation!.body).toBeUndefined();
});
