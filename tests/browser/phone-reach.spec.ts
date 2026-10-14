import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { Project, Track, Vec3 } from '../../src/core/project';
import type { HandSnapshot } from '../../src/core/phoneHands';
import { gripAmount, type HandObjectPose } from '../../src/core/handGrab';
import type { PhoneCameraController, PhoneCameraState } from '../../src/scene/phoneCamera';
import type { MotionSample } from '../../src/core/phoneMotion';
import { reachHandPacket } from '../fixtures/reachHands';

interface ReachCapture {
  phone: PhoneCameraState; hands: HandSnapshot[]; pov: ReturnType<PhoneCameraController['pov']>;
  objects: HandObjectPose[]; project: Project; palm?: MotionSample;
}
async function capture(page: Page): Promise<ReachCapture> {
  return page.evaluate(async () => {
    const phonePath = '/src/scene/phoneCamera.ts', storePath = '/src/core/store.ts';
    const { phoneCamera, readPhoneHandFrame } = await import(phonePath), { studio } = await import(storePath);
    const pov = phoneCamera.pov();
    return { phone: phoneCamera.get(), hands: phoneCamera.handDebug().hands, pov, objects: phoneCamera.objectPoses(), project: studio.get().project,
      palm: pov && readPhoneHandFrame(pov.objectId, 'Left', pov.time) };
  });
}
const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));

async function openReach(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath), { makeProject } = await import(projectPath);
    studio.openProject({ ...makeProject(), duration: 10 });
  });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  const controls = page.getByRole('region', { name: 'Reach and grab', exact: true });
  await controls.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
  await expect(controls.getByRole('combobox', { name: 'Tracked arm', exact: true })).toHaveValue('Left');
  return controls;
}

test('one MediaPipe arm amplifies short reach, wraps a nearby cup and saves matching arm and cup motion', async ({ page }) => {
  const controls = await openReach(page);
  await controls.getByRole('button', { name: 'Add test cup', exact: true }).click();
  const cupId = (await capture(page)).phone.grabTargetId!;
  expect(cupId).toBeTruthy();
  await expect.poll(async () => !!(await capture(page)).phone.pairing).toBe(true);
  const code = (await capture(page)).phone.pairing!.code;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(socket, 'open');
  // This physical wrist is short of the cup. Amplification brings the solved palm
  // into contact; simply closing the fingers at 1x must not grab it remotely.
  let seq = 0, curl: number | Vec3 = 0, wrist: Vec3 = [-.075, -.155, -.32];
  const timer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const time = ++seq / 15;
    socket.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    socket.send(JSON.stringify(reachHandPacket(seq, time, curl, 'Left', wrist)));
  }, 67);
  try {
    await expect.poll(async () => (await capture(page)).phone.tracking).toBe('normal');
    await controls.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await capture(page)).phone.aligned).toBe(true);
    await expect.poll(async () => (await capture(page)).hands[0]?.weight).toBeGreaterThan(.95);
    const smoothing = controls.getByRole('combobox', { name: 'Hand smoothing', exact: true });
    await expect(smoothing).toHaveValue('kalman');
    for (const filter of ['one-euro', 'kalman', 'one-euro'] as const) {
      await smoothing.selectOption(filter);
      await expect.poll(async () => (await capture(page)).phone.handFilter).toBe(filter);
      expect((await capture(page)).phone).toMatchObject({ aligned: true, handTracking: true, trackedHand: 'Left' });
    }
    await expect(controls.getByText('MediaPipe + One Euro', { exact: false })).toBeVisible();
    const open = await capture(page);
    expect(open.phone.handInput).toBe('mediapipe');
    expect(open.hands[1]).toMatchObject({ side: 'Right', weight: 0 });
    expect(open.hands[0].landmarks.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)).toBe(true);
    const contactDistance = async () => {
      const view = await capture(page), cup = view.project.objects.find(object => object.id === cupId)!;
      if (!view.palm) return Infinity;
      const closest = view.palm.position.map((value, axis) => Math.max(cup.position[axis] - (axis === 1 ? 0 : cup.dimensions[axis] / 2),
        Math.min(cup.position[axis] + cup.dimensions[axis] / (axis === 1 ? 1 : 2), value)));
      return distance(view.palm.position, closest);
    };
    const amplification = controls.getByRole('slider', { name: 'Reach amplification', exact: true });
    await expect(amplification).toHaveValue('1');
    await expect.poll(contactDistance).toBeGreaterThan(.12);
    curl = 1.4;
    await expect.poll(async () => gripAmount((await capture(page)).hands[0]) ?? 0).toBeGreaterThan(.65);
    const closedAt = seq;
    await expect.poll(() => seq - closedAt).toBeGreaterThan(5);
    expect((await capture(page)).phone.heldObjectId).toBeNull();
    await expect(controls.getByRole('status')).toHaveText('Open your hand before grabbing.');
    curl = 0;
    await expect.poll(async () => gripAmount((await capture(page)).hands[0]) ?? 1).toBeLessThan(.2);
    await amplification.press('Home');
    for (let step = 0; step < 13; step++) await amplification.press('ArrowRight');
    await expect.poll(async () => (await capture(page)).phone.handReachScale).toBe(1.65);
    await expect.poll(contactDistance).toBeLessThan(.09);
    await expect(controls.getByRole('status')).toHaveText('Close your grip to grab.');
    await expect(controls.getByLabel('Grab measurements', { exact: true })).toContainText('Palm distance');
    const right = Object.fromEntries(Object.entries(open.pov!.joints!).filter(([target]) =>
      target.endsWith('.R') && (/^(arm|forearm|hand)\./.test(target) || target.startsWith('finger.'))));
    await controls.getByRole('button', { name: 'Record reach', exact: true }).click();
    await expect.poll(async () => (await capture(page)).phone.recording).toBe(true);
    await expect(smoothing).toBeDisabled();
    await expect(amplification).toBeDisabled();
    // A wrapped hand, rather than the near-full fist used by the remote-grab check.
    curl = [.8, 1.25, .6];
    await expect.poll(async () => (await capture(page)).phone.heldObjectId, { timeout: 8000 }).toBe(cupId);
    const wrappedGrip = gripAmount((await capture(page)).hands[0])!;
    expect(wrappedGrip).toBeGreaterThan(.4); expect(wrappedGrip).toBeLessThan(.6);
    await expect(controls.getByRole('status')).toHaveText('Holding Reach test cup');
    await expect(controls.getByLabel('Grab measurements', { exact: true })).toContainText('closes at 40%');
    const grabbed = (await capture(page)).objects.find(pose => pose.objectId === cupId)!;
    expect(grabbed).toBeDefined();
    wrist = [-.075, -.045, -.32];
    const interpolatedFrames = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts';
      const { phoneCamera, readPhoneHandFrame } = await import(path);
      let previous: { time: number; position: number[] } | undefined, advances = 0;
      for (let frame = 0; frame < 36; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const pose = phoneCamera.pov();
        const palm = pose && readPhoneHandFrame(pose.objectId, 'Left', pose.time);
        if (palm) {
          if (previous && palm.time === previous.time && Math.hypot(...palm.position.map((value: number, axis: number) => value - previous!.position[axis])) > .00001) advances++;
          previous = { time: palm.time, position: palm.position };
        }
      }
      return advances;
    });
    expect(interpolatedFrames).toBeGreaterThan(2);
    await expect.poll(async () => {
      const object = (await capture(page)).objects.find(pose => pose.objectId === cupId);
      return object ? distance(object.position, grabbed.position) : 0;
    }).toBeGreaterThan(.06);
    const raised = await capture(page);
    expect(raised.phone.heldObjectId).toBe(cupId);
    for (const [target, value] of Object.entries(right)) expect(raised.pov!.joints![target]).toEqual(value);
    curl = 0;
    await expect.poll(async () => (await capture(page)).phone.heldObjectId).toBeNull();
    await controls.getByRole('button', { name: 'Stop & save reach', exact: true }).click();
    await expect.poll(async () => (await capture(page)).phone.recording).toBe(false);
    await expect(smoothing).toBeEnabled();
    await expect(amplification).toBeEnabled();
    await expect(amplification).toHaveValue('1.65');
    await expect(smoothing).toHaveValue('one-euro');
    expect((await capture(page)).phone.handFilter).toBe('one-euro');
    const project = (await capture(page)).project;
    const arm = project.clips!.find(clip => clip.objectId === 'humanoid')!;
    const cup = project.clips!.find(clip => clip.objectId === cupId)!;
    expect(arm).toBeDefined(); expect(cup).toBeDefined();
    expect(cup.start).toBe(arm.start); expect(cup.duration).toBe(arm.duration);
    const armTrack = arm.tracks.find((track: Track) => track.target === 'arm.L')!;
    expect(armTrack.keys.some(key => distance(key.value, armTrack.keys[0].value) > 3)).toBe(true);
    const cupTrack = cup.tracks.find((track: Track) => track.target === 'model' && track.channel === 'position')!;
    expect(cupTrack.keys.some(key => distance(key.value, cupTrack.keys[0].value) > .06)).toBe(true);
    const replay = await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath), { parseProject, sample } = await import(projectPath);
      const project: Project = studio.get().project, restored: Project = parseProject(JSON.stringify(project));
      return project.clips!.flatMap(clip => clip.tracks.flatMap((track: Track) => track.keys.map(key => ({ value: key.value,
        live: sample(project, track.target, track.channel, clip.start + key.time, clip.objectId),
        restored: sample(restored, track.target, track.channel, clip.start + key.time, clip.objectId) }))));
    });
    for (const key of replay) for (let axis = 0; axis < 3; axis++) {
      expect(key.live[axis]).toBeCloseTo(key.value[axis], 5); expect(key.restored[axis]).toBeCloseTo(key.value[axis], 5);
    }
  } finally {
    clearInterval(timer); socket.close();
    if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});

test('live hand camera displays consecutive RGB frames from the sensor socket without segmentation', async ({ page }) => {
  await openReach(page);
  await expect.poll(async () => !!(await capture(page)).phone.pairing).toBe(true);
  const code = (await capture(page)).phone.pairing!.code;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(socket, 'open');
  await expect.poll(async () => (await capture(page)).phone.connected).toBe(true);
  const sensors = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/sensors?code=${code}`);
  await once(sensors, 'open');
  const images = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const context = canvas.getContext('2d')!;
    return ['#ef1919', '#1919ef'].map(color => {
      context.fillStyle = color; context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', .85).split(',')[1];
    });
  });
  let seq = 0, image = 0, accepted = 0;
  sensors.on('message', data => { if (JSON.parse(data.toString()).type === 'video-accepted') accepted++; });
  const timer = setInterval(() => {
    const time = ++seq / 20;
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    if (sensors.readyState === WebSocket.OPEN) sensors.send(JSON.stringify({ type: 'sensor-video', version: 1, seq, time,
      rgb: { width: 160, height: 90, jpeg: images[image] } }));
  }, 50);
  const canvas = page.getByLabel('Live hand camera feed', { exact: true });
  const color = () => canvas.evaluate((element: HTMLCanvasElement) => Array.from(element.getContext('2d')!.getImageData(80, 45, 1, 1).data));
  try {
    await expect(canvas).toBeVisible();
    await expect.poll(async () => { const pixel = await color(); return pixel[0] > 200 && pixel[2] < 40; }).toBe(true);
    await expect(page.getByText('Live phone feed', { exact: true })).toBeVisible();
    image = 1;
    await expect.poll(async () => { const pixel = await color(); return pixel[2] > 200 && pixel[0] < 40; }).toBe(true);
    expect(accepted).toBeGreaterThan(1);
    const sensorStatus = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.handDebug().sensors;
    });
    expect(sensorStatus.segmentation.state).toBe('disabled');
    expect(sensorStatus.analysis).toBeUndefined(); expect(sensorStatus.frame).toBeUndefined();
    expect(sensorStatus.video).toBeDefined();
    expect((await capture(page)).hands.every(hand => hand.weight === 0)).toBe(true);
  } finally {
    clearInterval(timer); sensors.close(); socket.close();
    if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});

test('live phone feed overlays recent MediaPipe landmarks and clears them when disabled or expired', async ({ page }) => {
  const controls = await openReach(page);
  await expect.poll(async () => !!(await capture(page)).phone.pairing).toBe(true);
  const code = (await capture(page)).phone.pairing!.code;
  const phoneUrl = `ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}`;
  const socket = new WebSocket(`${phoneUrl}/phone?code=${code}`); await once(socket, 'open');
  await expect.poll(async () => (await capture(page)).phone.connected).toBe(true);
  const sensors = new WebSocket(`${phoneUrl}/sensors?code=${code}`); await once(sensors, 'open');
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 160, 90);
    return canvas.toDataURL('image/jpeg', .85).split(',')[1];
  });
  let seq = 0, sendImagesAndHands = true;
  const timer = setInterval(() => {
    const time = ++seq / 20;
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] }));
    if (!sendImagesAndHands) return;
    socket.send(JSON.stringify(reachHandPacket(seq, time - .05, 0, 'Left', [0, 0, -.5])));
    if (sensors.readyState === WebSocket.OPEN) sensors.send(JSON.stringify({ type: 'sensor-video', version: 1, seq, time,
      rgb: { width: 160, height: 90, jpeg } }));
  }, 50);
  const canvas = controls.getByLabel('Live hand camera feed', { exact: true });
  const pixel = () => canvas.evaluate((element: HTMLCanvasElement) => Array.from(element.getContext('2d')!.getImageData(80, 45, 1, 1).data));
  const green = async () => { const color = await pixel(); return color[1] > 180 && color[0] < 130 && color[2] < 200; };
  const white = async () => (await pixel()).slice(0, 3).every(value => value > 240);
  try {
    await expect.poll(async () => (await capture(page)).phone.tracking).toBe('normal');
    await controls.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await capture(page)).phone.aligned).toBe(true);
    const toggle = controls.getByRole('button', { name: 'Hand landmarks', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(green).toBe(true);
    await expect(controls.getByText(/MediaPipe landmarks · approximate \d+ ms offset/)).toBeVisible();
    await toggle.click(); await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(white).toBe(true);
    await toggle.click(); await expect.poll(green).toBe(true);
    sendImagesAndHands = false;
    // RGB stays unchanged: observation expiry itself must redraw and remove the skeleton.
    await expect.poll(white).toBe(true);
    await expect(controls.getByText('Waiting for matching hand landmarks', { exact: true })).toBeVisible();
  } finally {
    clearInterval(timer); sensors.close(); socket.close();
    if (!page.isClosed()) await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
  }
});
