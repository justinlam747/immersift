import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { CAMERA_ID, type Track, type Vec3 } from '../../src/core/project';
import { Euler, Quaternion, Vector3 } from 'three';
import { gazeAngles } from '../../src/core/phoneLook';
import { FINGERS, type FingerName } from '../../src/core/fingerRig';
import type { HandSnapshot, PhoneHands } from '../../src/core/phoneHands';

function fingerLandmarks(curls: Partial<Record<FingerName, Vec3>> = {}, rotation = new Quaternion()): Vec3[] {
  const roots: Record<FingerName, Vec3> = { thumb: [.04, .025, 0], index: [.035, .08, 0], middle: [0, .085, 0], ring: [-.025, .075, 0], pinky: [-.045, .065, 0] };
  const points = Array.from({ length: 21 }, () => new Vector3());
  FINGERS.forEach((finger, order) => {
    const root = 1 + order * 4, direction = new Vector3(...roots[finger]).normalize();
    const axis = new Vector3(-direction.y, direction.x, 0).normalize();
    points[root].set(...roots[finger]);
    for (let joint = 0; joint < 3; joint++) {
      direction.applyAxisAngle(axis, curls[finger]?.[joint] ?? 0);
      points[root + joint + 1].copy(points[root + joint]).addScaledVector(direction, .025 - joint * .004);
    }
  });
  return points.map(point => { point.applyQuaternion(rotation); return [.5 + point.x, .7 - point.y, -point.z]; });
}

async function scene(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}

async function phoneInfo(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
    return { state: phoneCamera.get(), pov: phoneCamera.pov(), view: phoneCamera.pose(), positions: phoneCamera.positionDiagnostics() };
  });
}
async function phoneHands(page: Page): Promise<HandSnapshot[]> {
  return page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.handDebug().hands; });
}
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.disconnect(); });
});

async function pairPov(page: Page, prepare?: () => Promise<void>, targetId = 'humanoid', handInput: 'mediapipe' | 'fused' = 'fused') {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  if (prepare) await prepare();
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  const mode = page.getByRole('combobox', { name: 'Phone role', exact: true });
  await expect(mode).toHaveValue('camera');
  await mode.selectOption('pov');
  await page.evaluate(async input => { const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
    phoneCamera.setHandInput(input); if (input === 'fused') phoneCamera.setTrackedHand('Both'); }, handInput);
  await expect(page.getByRole('combobox', { name: 'POV character', exact: true })).toHaveValue(targetId);
  await expect.poll(async () => !!(await phoneInfo(page)).state.pairing).toBe(true);
  const code = (await phoneInfo(page)).state.pairing!.code;
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(socket, 'open');
  let sequence = 0, tracking = 'normal', position = [0, 0, 0], quaternion = [0, 0, 0, 1], rawQuaternion: number[] | undefined, velocity = [0, 0, 0];
  let handData: PhoneHands['hands'] | null = null, handCaptureLag = 0;
  let lastHandPacket: PhoneHands | undefined;
  const timer = setInterval(() => {
    position = position.map((value, axis) => value + velocity[axis] / 30);
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence, time: sequence / 30,
      tracking, position, quaternion, rawQuaternion: rawQuaternion ?? quaternion }));
    if (socket.readyState === WebSocket.OPEN && handData && sequence % 2 === 0) {
      lastHandPacket = { type: 'hands', version: 1, seq: sequence, time: Math.max(0, sequence / 30 - handCaptureLag), status: 'tracking',
        cameraPosition: position as Vec3, cameraQuaternion: (rawQuaternion ?? quaternion) as [number, number, number, number], intrinsics: [1, 1, .5, .5], hands: handData };
      socket.send(JSON.stringify(lastHandPacket));
    }
  }, 34);
  await expect.poll(async () => (await phoneInfo(page)).state.tracking).toBe('normal');
  const sendControl = (action: 'align' | 'record' | 'stop' | 'pause' | 'resume') => socket.send(JSON.stringify({ type: 'control', action }));
  const hand = (y: number, side: 'Left' | 'Right', span?: number): PhoneHands['hands'][number] => {
    const landmarks: Vec3[] = Array.from({ length: 21 }, (_, index) => [.4 + (index % 4) * .012, y + Math.floor(index / 4) * .008, 0]);
    if (span !== undefined) {
      landmarks[5] = [.4 + span / 2, y, 0]; landmarks[17] = [.4 - span / 2, y, 0];
      for (const tip of [8, 12, 16, 20]) { landmarks[tip - 2] = [.4, y - .05, 0]; landmarks[tip] = [.4, y - .2, 0]; }
    }
    return { side, confidence: .95, landmarks };
  };
  const sender = {
    sensorPacket: () => lastHandPacket,
    hands: (y: number | null, side: 'Left' | 'Right' = 'Left', span?: number, depth?: number) => {
      handData = y === null ? [] : [{ ...hand(y, side, span), ...(depth !== undefined ? { depth, depthQuality: { support: 20, spread: .008 } } : {}) }];
    },
    bothHands: (leftY: number, rightY: number, span?: number, depths?: [number, number]) => {
      handData = [{ ...hand(leftY, 'Left', span), ...(depths ? { depth: depths[0] } : {}) },
        { ...hand(rightY, 'Right', span), ...(depths ? { depth: depths[1] } : {}) }];
    },
    swapHandLabels: () => {
      handData = handData?.map(hand => {
        const side = hand.side === 'Left' ? 'Right' : 'Left';
        return { ...hand, side, handedness: { side, confidence: .99 } };
      }) ?? null;
    },
    handLag: (seconds: number) => { handCaptureLag = seconds; },
    fingerPose: (curls: Partial<Record<FingerName, Vec3>> = {}, rotation = new Quaternion()) => {
      handData = [
        { side: 'Left', confidence: .95, landmarks: fingerLandmarks(curls, rotation) },
        { side: 'Right', confidence: .95, landmarks: fingerLandmarks(curls, rotation) },
      ];
    },
    pose: (next: number[], rotation = [0, 0, 0, 1], raw?: number[]) => { position = next; quaternion = rotation; rawQuaternion = raw; },
    move: (next: number[]) => { velocity = next; },
    tracking: (value: string) => { tracking = value; },
    sendControl,
    control: async (action: 'align' | 'record' | 'stop' | 'pause' | 'resume') => {
      sendControl(action);
      const expected = action === 'align' ? { aligned: true } : action === 'record' ? { recording: true }
        : action === 'pause' ? { paused: true } : action === 'resume' ? { aligned: true, paused: false }
        : { aligned: false, recording: false };
      await expect.poll(async () => (await phoneInfo(page)).state).toMatchObject(expected);
    },
    close: () => { clearInterval(timer); socket.close(); },
  };
  socket.send(JSON.stringify({ type: 'settings', translationScale: 1 }));
  await expect.poll(async () => (await phoneInfo(page)).state.translationScale).toBe(1);
  return sender;
}

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));
const horizontalDistance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const quaternionDistance = (a: number[], b: number[]) => 2 * Math.acos(Math.min(1, Math.abs(a.reduce((dot, value, axis) => dot + value * b[axis], 0))));
const jointDistance = (a: Record<string, number[]>, b: Record<string, number[]>) =>
  Math.max(...Object.keys(a).filter(target => target !== 'head').map(target => distance(a[target], b[target])));

test('MediaPipe-only defaults to the left hand, bypasses extra signals, and can restore Fusion', async ({ page }) => {
  const sender = await pairPov(page, undefined, 'humanoid', 'mediapipe');
  try {
    expect((await phoneInfo(page)).state.handInput).toBe('mediapipe'); expect((await phoneInfo(page)).state.trackedHand).toBe('Left');
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check(); await sender.control('align');
    const pipeline = page.getByRole('combobox', { name: 'Hand tracking pipeline', exact: true });
    await expect(pipeline).toHaveValue('mediapipe'); await expect(page.getByRole('combobox', { name: 'Tracked hands', exact: true }).locator('option[value="Both"]')).toHaveAttribute('disabled', '');
    await expect(page.getByRole('combobox', { name: 'Hand camera placement', exact: true })).toHaveCount(0);
    sender.bothHands(.5, .8, undefined, [.3, 1.2]);
    await expect.poll(async () => (await phoneHands(page))[0].weight).toBe(1);
    const [left, right] = await phoneHands(page), eye = (await phoneInfo(page)).pov!.view.position;
    expect(left.fusion).toBeUndefined(); expect(left.depthSource).toBe('assumed'); expect(right.weight).toBe(0);
    expect(distance(left.target, eye)).toBeCloseTo(.45, 5);
    sender.bothHands(.5, .8, undefined, [1.8, .2]); await page.waitForTimeout(180);
    expect(distance((await phoneHands(page))[0].target, (await phoneInfo(page)).pov!.view.position)).toBeCloseTo(.45, 5);
    await sender.control('record'); await expect(pipeline).toBeDisabled(); await sender.control('stop');
    await pipeline.selectOption('fused'); await expect(pipeline).toHaveValue('fused');
    await page.getByRole('combobox', { name: 'Tracked hands', exact: true }).selectOption('Both');
    expect((await phoneInfo(page)).state.trackedHand).toBe('Both');
  } finally { sender.close(); }
});

test('POV shows synchronized RGB, mapped depth, SAM silhouettes and the four fusion stages', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    const jpeg = await page.evaluate(() => {
      const image = document.createElement('canvas'); image.width = 320; image.height = 180;
      const context = image.getContext('2d')!; context.fillStyle = '#665c50'; context.fillRect(0, 0, 320, 180);
      context.fillStyle = '#c8a387'; context.fillRect(115, 60, 55, 105);
      return image.toDataURL('image/jpeg').split(',')[1];
    });
    const width = 32, height = 18, bytes = Buffer.alloc(width * height * 4);
    for (let index = 0; index < width * height; index++) bytes.writeFloatLE(.6, index * 4);
    const runs = [0]; let foreground = false;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const inside = x >= 11 && x <= 14 && y >= 5 && y <= 11;
      if (inside === foreground) runs[runs.length - 1]++; else { runs.push(1); foreground = inside; }
    }
    let segmentation = true;
    await page.route('**/api/phone/*/sensors', route => {
      const hands = sender.sensorPacket();
      void route.fulfill({ json: !hands ? { segmentation: { state: 'starting', message: 'Waiting for sensor frame' } } : {
        frame: { type: 'sensor-frame', version: 1, seq: hands.seq, time: hands.time, hands,
          rgb: { width: 320, height: 180, jpeg }, depth: { width, height, metres: bytes.toString('base64'), confidence: Buffer.alloc(width * height, 2).toString('base64') } },
        ...(segmentation ? { analysis: { seq: hands.seq, time: hands.time, masks: [{ side: 'Left', width, height, runs, score: .99 }], model: 'sam2.1-tiny', inferenceMs: 14 } } : {}),
        frameAgeMs: 10, segmentation: { state: segmentation ? 'ready' : 'unavailable', message: segmentation ? 'SAM ready' : 'Worker disconnected; no silhouettes' },
      } });
    });
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await sender.control('align'); sender.hands(.55, 'Left', .08, .6);
    await page.getByRole('button', { name: 'Open split view', exact: true }).click();
    const overlay = page.getByRole('region', { name: 'Hand tracking visualization' });
    await expect(overlay.getByLabel('Hand sensor status')).toContainText('RGB + depth map');
    await expect(overlay.getByLabel('Hand fusion stages')).toContainText('map samples');
    await expect(overlay.getByLabel('Hand fusion stages')).toContainText('SAM gates');
    for (const view of ['Depth', 'SAM silhouette', 'RGB']) {
      const button = overlay.getByRole('button', { name: view, exact: true }); await button.click(); await expect(button).toHaveAttribute('aria-pressed', 'true');
    }
    await overlay.getByRole('button', { name: 'SAM silhouette', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('pov-four-stage-signals.png') });
    segmentation = false;
    await expect(overlay.getByLabel('Hand sensor status')).toContainText('SAM unavailable');
    await expect(overlay.getByLabel('Hand fusion stages')).toContainText('Awaiting exact-capture SAM mask');
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Left: visible');
  } finally { sender.close(); }
});

test('POV raises and lowers the tracked arm with phone height while the hand stays at the same image position', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await sender.control('align'); sender.hands(.5);
    await expect.poll(async () => {
      const path = '/src/scene/phoneCamera.ts';
      return page.evaluate(async path => (await import(path)).phoneCamera.handDebug().hands[0].weight, path);
    }).toBeGreaterThan(.99);
    const start = (await phoneInfo(page)).pov!;
    sender.pose([0, .2, 0]);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['arm.L'], start.joints['arm.L'])).toBeGreaterThan(10);
    const raised = (await phoneInfo(page)).pov!;
    expect(raised.position).toEqual(start.position);
    expect((await phoneInfo(page)).state.aligned).toBe(true);
    sender.pose([0, -.1, 0]);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['arm.L'], raised.joints['arm.L'])).toBeGreaterThan(15);
    expect((await phoneInfo(page)).pov!.position).toEqual(start.position);
    await sender.control('pause'); sender.pose([0, .5, 0]);
    await sender.control('resume'); sender.hands(.5);
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
  } finally { sender.close(); }
});
const gazeForward = ([x, y, z, w]: number[]) => {
  const forward = [-2 * (x * z + w * y), 0, -(1 - 2 * (x * x + y * y))];
  const length = Math.hypot(forward[0], forward[2]);
  return forward.map(value => value / length);
};
test('POV tracks and records both hands when camera and virtual eyes tilt together, with independent depth', async ({ page }) => {
  const sender = await pairPov(page);
  const hands = () => phoneHands(page);
  const tilt = (angle: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), angle).toArray();
  try {
    const selection = page.getByRole('combobox', { name: 'Tracked hands', exact: true });
    expect((await phoneInfo(page)).state.trackedHand).toBe('Both');
    await sender.control('align');
    const start = (await phoneInfo(page)).pov!;
    sender.pose([0, 0, 0], tilt(-.8), tilt(-.8));
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).view!.quaternion, start.view.quaternion)).toBeGreaterThan(.1);
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await expect(selection).toHaveValue('Both');
    sender.bothHands(.5, .5, undefined, [.65, .45]);
    await expect.poll(async () => (await hands()).every(hand => hand.weight > .99)).toBe(true);
    await expect.poll(async () => (await hands())[0].target[1]).toBeLessThan(-.4);
    expect((await hands())[1].target[1]).toBeLessThan(-.3);
    const down = (await phoneInfo(page)).pov!;
    for (const side of ['L', 'R']) expect(distance(down.joints[`arm.${side}`], start.joints[`arm.${side}`])).toBeGreaterThan(10);
    expect(down.position).toEqual(start.position);
    await sender.control('record');
    await expect(selection).toBeDisabled();
    sender.pose([0, 0, 0], tilt(.8), tilt(.8));
    await expect.poll(async () => (await hands())[0].target[1]).toBeGreaterThan(.4);
    await expect.poll(async () => (await hands())[1].target[1]).toBeGreaterThan(.3);
    const up = (await phoneInfo(page)).pov!;
    for (const side of ['L', 'R']) expect(distance(up.joints[`arm.${side}`], down.joints[`arm.${side}`])).toBeGreaterThan(15);
    expect(up.position).toEqual(start.position);
    sender.hands(.8, 'Right');
    await expect.poll(async () => (await hands())[0].phase).toBe('resting');
    expect((await hands())[1].phase).toBe('visible');
    await sender.control('stop');
    const clip = (await scene(page)).project.clips!.at(-1)!;
    for (const side of ['L', 'R']) {
      const track: Track = clip.tracks.find((track: Track) => track.target === `arm.${side}`)!;
      expect(track.keys.some(key => distance(key.value, track.keys[0].value) > 15)).toBe(true);
    }
  } finally { sender.close(); }
});
test('tripod observes both hands independently of body motion and preserves identity through delayed classifier swaps', async ({ page }) => {
  const sender = await pairPov(page);
  const placement = page.getByRole('combobox', { name: 'Hand camera placement', exact: true });
  const forwardOffset = page.getByRole('spinbutton', { name: 'Camera forward offset', exact: true });
  const heading = page.getByRole('spinbutton', { name: 'Hand camera heading', exact: true });
  const tilt = (angle: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), angle).toArray();
  try {
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await placement.selectOption('tripod');
    await forwardOffset.fill('90');
    await page.getByRole('button', { name: 'Camera faces me (180°)', exact: true }).click();
    await expect(heading).toHaveValue('180');
    expect((await phoneInfo(page)).state.handCameraOffset).toEqual([0, 0, .9]);
    await sender.control('align');
    const start = (await phoneInfo(page)).pov!;
    sender.bothHands(.6, .4, undefined, [.55, .55]);
    await expect.poll(async () => (await phoneHands(page)).every(hand => hand.phase === 'visible' && hand.weight > .99)).toBe(true);
    const originalHands = await phoneHands(page);
    originalHands.forEach(hand => {
      expect(hand.depthSource).toBe('sensor');
      expect(hand.uncertainty).toBeGreaterThan(0);
    });
    sender.swapHandLabels();
    await expect.poll(async () => (await phoneHands(page)).every((hand, index) => distance(hand.target, originalHands[index].target) < .03)).toBe(true);
    // Give the real relay several classifier-swapped frames; identities must stay attached to the same wrists.
    await page.waitForTimeout(250);
    const swapped = await phoneHands(page);
    swapped.forEach((hand, index) => {
      expect(hand.phase).toBe('visible');
      expect(hand.captureAge).toBeLessThan(.18);
      expect(distance(hand.target, originalHands[index].target)).toBeLessThan(.03);
    });
    const beforeMove = (await phoneInfo(page)).pov!;
    sender.pose([.1, -.15, 0], tilt(-.55));
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([.1, -.15, 0]);
    await expect.poll(async () => (await phoneHands(page)).every((hand, index) => distance(hand.target, swapped[index].target) > .15)).toBe(true);
    await expect.poll(async () => {
      const pose = (await phoneInfo(page)).pov!;
      return ['L', 'R'].every(side => distance(pose.joints[`arm.${side}`], beforeMove.joints[`arm.${side}`]) > 5);
    }).toBe(true);
    const moved = (await phoneInfo(page)).pov!;
    expect(moved.position).toEqual(start.position);
    expect(quaternionDistance(moved.quaternion, start.quaternion)).toBeLessThan(1e-7);
    expect(quaternionDistance(moved.view.quaternion, start.view.quaternion)).toBeLessThan(1e-7);
    sender.handLag(.22);
    await expect.poll(async () => (await phoneHands(page)).every(hand => hand.phase === 'holding' && hand.captureAge! >= .2)).toBe(true);
    sender.handLag(0);
    await expect.poll(async () => (await phoneHands(page)).every(hand => hand.phase === 'visible' && hand.captureAge! < .18)).toBe(true);
    await sender.control('record');
    await expect(placement).toBeDisabled();
    await expect(forwardOffset).toBeDisabled();
    await expect(heading).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Camera faces me (180°)', exact: true })).toBeDisabled();
    sender.handLag(.4);
    await expect.poll(async () => (await phoneHands(page)).every(hand => hand.phase === 'resting' && hand.weight === 0)).toBe(true);
    await sender.control('stop');
    await expect(placement).toBeEnabled();
  } finally { sender.close(); }
});
const headingTravel = (from: number[], to: number[], forward: number[]) =>
  ((to[0] - from[0]) * forward[0] + (to[2] - from[2]) * forward[2]) / horizontalDistance(from, to);

test('horizontal assist holds level pans and can be switched off without a jump', async ({ page }) => {
  const sender = await pairPov(page);
  const assist = page.getByRole('combobox', { name: 'Horizontal assist', exact: true });
  const orientation = async () => gazeAngles(new Quaternion(...(await phoneInfo(page)).view!.quaternion));
  const turn = (yaw: number, pitch: number) => new Quaternion().setFromEuler(new Euler(pitch * Math.PI / 180, yaw * Math.PI / 180, 0, 'YXZ')).toArray();
  try {
    await expect(assist).toHaveValue('on');
    await sender.control('align');
    const initial = await orientation();
    sender.pose([0, 0, 0], turn(20, 4));
    await expect.poll(async () => Math.abs((await orientation()).heading - initial.heading)).toBeGreaterThan(.2);
    await expect.poll(async () => (await orientation()).pitch).toBeCloseTo(initial.pitch, 5);
    const held = await orientation();
    await assist.selectOption('off');
    await expect.poll(async () => (await orientation()).pitch).toBeCloseTo(held.pitch, 5);
    sender.pose([0, 0, 0], turn(25, 8));
    await expect.poll(async () => Math.abs((await orientation()).pitch - held.pitch)).toBeGreaterThan(.02);
    await sender.control('record');
    await expect(assist).toBeDisabled();
    await sender.control('stop');
    await expect(assist).toBeEnabled();
  } finally { sender.close(); }
});

test('horizontal POV travel plays a regular walk at the calibrated floor height and settles when movement stops', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await sender.control('align');
    const start = (await phoneInfo(page)).pov!;
    sender.pose([0, .8, 0]);
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([0, .8, 0]);
    const looking = (await phoneInfo(page)).pov!;
    expect(looking.position).toEqual(start.position);
    expect(quaternionDistance(looking.view.quaternion, start.view.quaternion)).toBeLessThan(1e-7);
    expect((await phoneInfo(page)).state.aligned).toBe(true);
    sender.pose([0, .8, 0], [0, Math.sin(.2), 0, Math.cos(.2)]);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, start.view.quaternion)).toBeGreaterThan(.3);
    expect((await phoneInfo(page)).pov!.position).toEqual(start.position);
    sender.pose([.0001, .8, 0]);
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([.0001, .8, 0]);
    expect((await phoneInfo(page)).pov!.position).toEqual(start.position);

    sender.move([0, 0, -.9]);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['thigh.L'], start.joints['thigh.L'])).toBeGreaterThan(4);
    const walking = (await phoneInfo(page)).pov!;
    expect(walking.position[1]).toBe(start.position[1]);
    expect(distance(walking.joints.hips, start.joints.hips)).toBeGreaterThan(.1);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['thigh.L'], walking.joints['thigh.L'])).toBeGreaterThan(2);
    const walkFrames = await page.evaluate(async () => {
      const phonePath = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(phonePath);
      const frames: { position: number[]; joints: Record<string, number[]> }[] = [];
      const deadline = performance.now() + 5000;
      let previousTime = -Infinity;
      while (frames.length < 20 && performance.now() < deadline) {
        const pose = phoneCamera.pov()!;
        if (pose.time > previousTime) {
          previousTime = pose.time;
          frames.push({ position: pose.position, joints: pose.joints });
        }
        await new Promise(resolve => setTimeout(resolve, 16));
      }
      return frames;
    });
    expect(walkFrames).toHaveLength(20);
    expect(horizontalDistance(walkFrames[0].position, walkFrames.at(-1)!.position)).toBeGreaterThan(.45);
    expect(walkFrames.every(frame => frame.position[1] === start.position[1])).toBe(true);
    const asymmetry = walkFrames.map(frame => frame.joints['thigh.L'][0] - frame.joints['thigh.R'][0]);
    expect(Math.max(...asymmetry) - Math.min(...asymmetry)).toBeGreaterThan(15);
    for (const side of ['L', 'R'] as const) {
      const angles = walkFrames.map(frame => frame.joints[`thigh.${side}`][0]);
      expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThan(15);
    }
    const beforeSensitivity = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
      const before = phoneCamera.pov()!; phoneCamera.setTranslationScale(2);
      return { before, after: phoneCamera.pov()! };
    });
    expect(beforeSensitivity.after.position).toEqual(beforeSensitivity.before.position);
    expect(beforeSensitivity.after.quaternion).toEqual(beforeSensitivity.before.quaternion);
    expect(beforeSensitivity.after.headRotation).toEqual(beforeSensitivity.before.headRotation);
    expect(beforeSensitivity.after.joints).toEqual(beforeSensitivity.before.joints);

    sender.move([0, 0, 0]);
    await expect.poll(() => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.locomotionStatus()?.mode; })).toBe('idle');
    expect((await phoneInfo(page)).pov!.position[1]).toBe(start.position[1]);
  } finally { sender.close(); }
});

test('POV steers horizontal travel from gaze without creating a camera or persisting live poses', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const sender = await pairPov(page);
  try {
    const original = (await scene(page)).project;
    expect(original.camera).toBeUndefined();
    await sender.control('align');
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    await expect(viewport.getByText('Character POV', { exact: true })).toBeVisible();
    await expect(viewport.getByText('Film camera · 16:9', { exact: true })).toHaveCount(0);
    const starting = await phoneInfo(page);
    const start = starting.pov!;
    expect(start.objectId).toBe('humanoid');
    expect(starting.view).toEqual(start.view);
    sender.pose([.4, .8, 0]);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, start.position)).toBeCloseTo(.4, 6);
    const sideways = (await phoneInfo(page)).pov!;
    expect(sideways.position[1]).toBe(start.position[1]);
    expect(quaternionDistance(sideways.view.quaternion, start.view.quaternion)).toBeLessThan(1e-7);
    sender.pose([.4, .8, 0], [0, Math.sin(.3), 0, Math.cos(.3)]);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, start.view.quaternion)).toBeGreaterThan(.3);
    const looking = (await phoneInfo(page)).pov!;
    expect(horizontalDistance(looking.position, sideways.position)).toBeLessThan(1e-8);
    expect(quaternionDistance(looking.quaternion, start.quaternion)).toBeGreaterThan(0);
    sender.pose([.4, .8, .3], [0, Math.sin(.3), 0, Math.cos(.3)]);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, looking.position)).toBeCloseTo(.3, 6);
    expect(quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, looking.view.quaternion)).toBeLessThan(1e-7);
    expect((await scene(page)).project).toEqual(original);
    await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: 'POV character', exact: true })).toBeDisabled();
    await sender.control('stop');
    expect((await phoneInfo(page)).pov).toBeUndefined();
    expect((await scene(page)).phoneControl).toBe(false);
    expect((await scene(page)).project).toEqual(original);
    await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { sender.close(); }
});

test('gaze steers continued physical travel and a backward step reverses the character', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await sender.control('align');
    const start = (await phoneInfo(page)).pov!;
    const phoneTurn = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    sender.pose([0, 0, 0], phoneTurn);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, start.view.quaternion)).toBeGreaterThan(1.5);
    const looking = (await phoneInfo(page)).pov!, forward = gazeForward(looking.view.quaternion);
    expect(looking.position).toEqual(start.position);

    // Physical -Z stays unchanged after looking left; gaze steers it toward the new scene heading.
    sender.pose([0, 0, -.5], phoneTurn);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, start.position)).toBeCloseTo(.5, 6);
    const steered = (await phoneInfo(page)).pov!;
    expect(headingTravel(start.position, steered.position, forward)).toBeGreaterThan(.999);
    expect(steered.position[1]).toBe(start.position[1]);

    // With this phone yaw, physical +X is a backward step relative to the phone.
    sender.pose([.25, 0, -.5], phoneTurn);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, steered.position)).toBeCloseTo(.25, 6);
    const reversed = (await phoneInfo(page)).pov!;
    expect(headingTravel(steered.position, reversed.position, forward)).toBeLessThan(-.999);
    expect(horizontalDistance(reversed.position, start.position)).toBeCloseTo(.25, 6);
    expect(quaternionDistance(reversed.view.quaternion, looking.view.quaternion)).toBeLessThan(1e-7);
    expect(reversed.position[1]).toBe(start.position[1]);
  } finally { sender.close(); }
});

test('a new gaze direction smoothly turns the torso, steers walking, and replays the recorded body turn', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await sender.control('align');
    const start = (await phoneInfo(page)).pov!;
    const targets = await page.evaluate(async ({ body, gaze }) => {
      const path = '/src/core/project.ts'; const { toQuaternion } = await import(path);
      const yaw = toQuaternion([0, 90, 0]);
      return { body: yaw.clone().multiply(yaw.clone().fromArray(body)).toArray(),
        gaze: yaw.clone().fromArray(gaze).multiply(yaw).toArray() };
    }, { body: start.quaternion, gaze: start.view.quaternion });
    await sender.control('record');
    await page.waitForTimeout(100);
    const phoneTurn = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    sender.pose([0, 0, 0], phoneTurn);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, targets.gaze)).toBeLessThan(1e-7);
    const beginningTurn = (await phoneInfo(page)).pov!;
    expect(quaternionDistance(beginningTurn.quaternion, start.quaternion)).toBeGreaterThan(.01);
    expect(quaternionDistance(beginningTurn.quaternion, targets.body)).toBeGreaterThan(.01);
    expect(horizontalDistance(beginningTurn.position, start.position)).toBeLessThan(1e-8);

    // After a 90-degree phone yaw, its forward direction is physical -X.
    // The character advances along its new gaze heading.
    sender.move([-.6, 0, 0]);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, start.position)).toBeGreaterThan(.4);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.quaternion, targets.body)).toBeLessThan(.04);
    const walking = (await phoneInfo(page)).pov!;
    expect(quaternionDistance(walking.view.quaternion, targets.gaze)).toBeLessThan(1e-7);
    expect(headingTravel(start.position, walking.position, gazeForward(targets.gaze))).toBeGreaterThan(.999);
    sender.move([0, 0, 0]);
    await sender.control('stop');
    const clip = (await scene(page)).project.clips![0];
    const body = clip.tracks.find((track: Track) => track.target === 'model' && track.channel === 'rotation')!;
    const turned = body.keys.find((key: { value: number[] }) => Math.abs(key.value[1] - body.keys[0].value[1]) > 75)!;
    expect(turned).toBeDefined();
    const played = await page.evaluate(async ({ time, objectId }) => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath), { sample } = await import(projectPath);
      return sample(studio.get().project, 'model', 'rotation', time, objectId);
    }, { time: clip.start + turned.time, objectId: clip.objectId });
    for (let axis = 0; axis < 3; axis++) expect(played[axis]).toBeCloseTo(turned.value[axis], 6);
  } finally { sender.close(); }
});

test('records an undoable persistent character take while preserving the film camera and locking its binding', async ({ page }) => {
  const sender = await pairPov(page, async () => {
    await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath); const { makeObject } = await import(projectPath);
      studio.spawn({ ...makeObject('humanoid'), id: 'supporting-character', name: 'Supporting character', position: [2, 0, 0] });
      studio.addCamera(); studio.selectObject('humanoid');
    });
  });
  try {
    const original = (await scene(page)).project;
    await sender.control('align');
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    await expect(viewport.getByRole('region', { name: 'Character POV pane', exact: true })).toBeVisible();
    await expect(viewport.getByRole('region', { name: 'Camera pane', exact: true })).toBeVisible();
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(CAMERA_ID);
    await sender.control('record');
    const rejected = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
      return [phoneCamera.setMode('camera'), phoneCamera.setMode('pov', 'supporting-character')];
    });
    expect(rejected).toEqual([false, false]);
    await page.waitForTimeout(150);
    sender.pose([0, .6, 0], [0, Math.sin(.2), 0, Math.cos(.2)]); sender.move([.5, 0, -.8]);
    await expect.poll(async () => (await phoneInfo(page)).pov!.position).not.toEqual(original.objects[0].position);
    await page.waitForTimeout(600); sender.move([0, 0, 0]);
    expect((await scene(page)).project).toEqual(original);
    await page.screenshot({ path: 'test-results/phone-pov-live.png', fullPage: true });
    await sender.control('stop');
    const recorded = await scene(page), clip = recorded.project.clips![0];
    expect(clip.name).toBe('Phone POV take'); expect(clip.objectId).toBe('humanoid');
    expect(clip.tracks.map((track: Track) => [track.objectId, track.target, track.channel])).toEqual(expect.arrayContaining([
      ['humanoid', 'model', 'position'], ['humanoid', 'model', 'rotation'], ['humanoid', 'head', 'rotation'],
      ['humanoid', 'thigh.L', 'rotation'], ['humanoid', 'thigh.R', 'rotation'],
    ]));
    const trackTargets = clip.tracks.map((track: Track) => `${track.target}:${track.channel}`);
    expect(new Set(trackTargets).size).toBe(trackTargets.length);
    const positionKeys = clip.tracks[0].keys, bodyKeys = clip.tracks[1].keys, headKeys = clip.tracks[2].keys;
    expect(positionKeys.length).toBeGreaterThan(3);
    expect(positionKeys.at(-1)!.value).not.toEqual(positionKeys[0].value);
    expect(bodyKeys.at(-1)!.value).not.toEqual(bodyKeys[0].value);
    expect(headKeys.at(-1)!.value).not.toEqual(headKeys[0].value);
    const thigh = clip.tracks.find((track: Track) => track.target === 'thigh.L')!;
    const animatedKey = thigh.keys.find((key: { value: number[] }) => distance(key.value, thigh.keys[0].value) > 2)!;
    expect(animatedKey).toBeDefined();
    const replayThigh = () => page.evaluate(async ({ time, objectId }) => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath), { sample } = await import(projectPath);
      return sample(studio.get().project, 'thigh.L', 'rotation', time, objectId);
    }, { time: clip.start + animatedKey.time, objectId: clip.objectId });
    const playedThigh = await replayThigh();
    for (let axis = 0; axis < 3; axis++) expect(playedThigh[axis]).toBeCloseTo(animatedKey.value[axis], 6);
    expect(recorded.project.objects).toEqual(original.objects);
    expect(recorded.project.camera).toEqual(original.camera);
    expect(recorded.phoneControl).toBe(false);
    await page.screenshot({ path: 'test-results/phone-pov-take.png', fullPage: true });
    await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect((await scene(page)).project).toEqual(original);
    await page.getByRole('button', { name: 'Scene menu', exact: true }).click();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await page.reload();
    // JSON persistence normalizes signed zero in quaternion-derived rotations.
    expect((await scene(page)).project.clips![0]).toEqual(JSON.parse(JSON.stringify(clip)));
    const restoredThigh = await replayThigh();
    for (let axis = 0; axis < 3; axis++) expect(restoredThigh[axis]).toBeCloseTo(animatedKey.value[axis], 6);
    expect((await scene(page)).project.camera).toEqual(original.camera);
  } finally { sender.close(); }
});

test('POV pause recenters without jumps and tracking loss saves the partial take before requiring alignment', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await sender.control('align');
    sender.pose([.2, .5, -.3], [0, Math.sin(.6), 0, Math.cos(.6)]);
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([.2, .5, -.3]);
    sender.move([0, 0, -.8]);
    await expect.poll(async () => Math.abs((await phoneInfo(page)).pov!.joints['thigh.L'][0])).toBeGreaterThan(4);
    await sender.control('pause');
    const held = (await phoneInfo(page)).pov!;
    sender.move([0, 0, 0]);
    const repositionRotation = [0, Math.sin(.5), 0, Math.cos(.5)];
    sender.pose([2, 1, -2], repositionRotation);
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([2, 1, -2]);
    expect((await phoneInfo(page)).pov).toEqual(held);
    const resumed = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
      phoneCamera.resume(); return phoneCamera.pov()!;
    });
    expect(resumed.position).toEqual(held.position);
    expect(resumed.quaternion).toEqual(held.quaternion);
    expect(resumed.headRotation).toEqual(held.headRotation);
    expect(resumed.joints).toEqual(held.joints);
    sender.pose([2.1, 1, -2], repositionRotation);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, held.position)).toBeCloseTo(.1, 6);
    await sender.control('record');
    await page.waitForTimeout(300); sender.tracking('limited');
    await expect(page.getByText(/Tracking is limited\. The captured portion/)).toBeVisible();
    const stopped = await phoneInfo(page), saved = await scene(page);
    expect(stopped.state.recording).toBe(false); expect(stopped.state.aligned).toBe(false);
    expect(stopped.pov).toBeUndefined(); expect(saved.phoneControl).toBe(false);
    expect(saved.project.clips).toHaveLength(1);
    expect(saved.project.clips![0].objectId).toBe('humanoid');
    sender.pose([8, 3, 5]); sender.tracking('normal');
    await expect.poll(async () => (await phoneInfo(page)).state.tracking).toBe('normal');
    sender.sendControl('record');
    await page.waitForTimeout(100);
    expect((await phoneInfo(page)).state.recording).toBe(false);
    expect((await phoneInfo(page)).pov).toBeUndefined();
    expect((await scene(page)).project).toEqual(saved.project);
    await sender.control('align');
    const realigned = (await phoneInfo(page)).pov!;
    expect(distance(realigned.position, held.position)).toBeLessThan(.2);
    expect(realigned.position[1]).toBeCloseTo(held.position[1], 6);
  } finally { sender.close(); }
});

test('POV preserves calibrated pose and scale on another humanoid without losing raw animation outside the take', async ({ page }) => {
  const sender = await pairPov(page, async () => {
    await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath); const { makeProject, makeObject, uid } = await import(projectPath);
      const objectId = 'performer';
      const actor = { ...makeObject('humanoid'), id: objectId, name: 'Performer', position: [1, 0, 2], rotation: [0, 20, 0],
        scale: [1.1, 1.1, 1.1], globalPosition: [2, 0, -1], pose: { chest: [3, 0, 0], head: [2, -5, 0] } };
      const tracks = [
        { target: 'model', channel: 'position', values: [[1, 0, 2], [1.2, 0, 2.3], [1.8, 0, 2.6]] },
        { target: 'model', channel: 'rotation', values: [[0, 20, 0], [0, 25, 0], [0, 35, 0]] },
        { target: 'model', channel: 'scale', values: [[1.1, 1.1, 1.1], [1.25, 1.4, .9], [1.3, 1.3, 1.3]] },
        { target: 'hips', channel: 'rotation', values: [[0, 0, 0], [0, 5, 0], [0, 8, 0]] },
        { target: 'chest', channel: 'rotation', values: [[3, 0, 0], [10, 8, 0], [5, -4, 0]] },
        { target: 'neck', channel: 'rotation', values: [[0, 0, 0], [5, 1, 0], [3, -3, 0]] },
        { target: 'head', channel: 'rotation', values: [[2, -5, 0], [5, 14, 0], [8, -10, 0]] },
      ].map(track => ({ objectId, target: track.target, channel: track.channel,
        keys: track.values.map((value, index) => ({ id: uid(), time: [0, 1, 4][index], value, ease: 'linear' })) }));
      studio.openProject({ ...makeProject(), duration: 6, objects: [actor], tracks }); studio.seek(1);
    });
  }, 'performer');
  const samples = (time: number) => page.evaluate(async time => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
    const { studio } = await import(storePath); const { sample } = await import(projectPath); const project = studio.get().project;
    return { position: sample(project, 'model', 'position', time, 'performer'), rotation: sample(project, 'model', 'rotation', time, 'performer'),
      scale: sample(project, 'model', 'scale', time, 'performer'),
      joints: Object.fromEntries(['hips', 'spine', 'chest', 'neck', 'head'].map(target => [target, sample(project, target, 'rotation', time, 'performer')])) };
  }, time);
  try {
    const original = (await scene(page)).project, before = await samples(1);
    const earlier = await samples(.5), later = await samples(4.5);
    await sender.control('align');
    const start = (await phoneInfo(page)).pov!;
    expect(start.objectId).toBe('performer');
    expect(start.position).toEqual(before.position);
    // The head compensates animated ancestors; compare the composed gaze instead.
    const expectedView = await page.evaluate(async before => {
      const path = '/src/core/project.ts'; const { toQuaternion } = await import(path);
      let orientation = toQuaternion(before.rotation);
      for (const id of ['hips', 'spine', 'chest', 'neck', 'head']) orientation.multiply(toQuaternion(before.joints[id]));
      return orientation.multiply(toQuaternion([0, 180, 0])).toArray();
    }, before);
    expect(quaternionDistance(start.view.quaternion, expectedView)).toBeLessThan(1e-7);
    await sender.control('record');
    await page.waitForTimeout(150); sender.pose([.15, .5, -.1], [0, Math.sin(.15), 0, Math.cos(.15)]);
    await page.waitForTimeout(250);
    await sender.control('stop');
    const saved = (await scene(page)).project;
    const take = saved.clips!.find((clip: { name: string }) => clip.name === 'Phone POV take')!;
    expect(take.objectId).toBe('performer'); expect(take.start).toBe(1);
    expect((await scene(page)).selectedClip).toBe(take.id);
    expect(saved.objects).toEqual(original.objects);
    expect(await samples(.5)).toEqual(earlier); expect(await samples(4.5)).toEqual(later);
    const replay = await samples(take.start);
    for (let axis = 0; axis < 3; axis++) {
      expect(replay.position[axis]).toBeCloseTo(start.position[axis], 6);
      expect(replay.rotation[axis]).toBeCloseTo(before.rotation[axis], 6);
      expect(replay.scale[axis]).toBeCloseTo(before.scale[axis], 6);
    }
    const firstTake = take.tracks.filter((track: Track) => track.channel === 'rotation' && track.target !== 'model');
    for (const track of firstTake) {
      const target = track.target, rotation = track.keys[0].value;
      const played = replay.joints[target];
      if (!played) continue;
      for (let axis = 0; axis < 3; axis++) expect(played[axis]).toBeCloseTo(rotation[axis], 6);
    }
    await page.reload(); expect(await samples(take.start)).toEqual(JSON.parse(JSON.stringify(replay)));
  } finally { sender.close(); }
});


test('POV calibrates a relaxed hand and full reach, previews the estimate and saves it for the session', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await expect(page.getByRole('button', { name: 'Calibrate left hand', exact: true })).toBeDisabled();
    await sender.control('align');
    sender.hands(.5, 'Left', .16);
    await page.getByRole('button', { name: 'Calibrate left hand', exact: true }).click();
    await page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; (await import(path)).phoneCamera.record(); });
    expect((await phoneInfo(page)).state.recording).toBe(false);
    await expect(page.getByText('2 of 2: full reach', { exact: false })).toBeVisible();
    sender.hands(.5, 'Left', .08);
    await expect(page.getByRole('button', { name: 'Save hand calibration', exact: true })).toBeVisible();
    const reach = () => page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; const target = (await import(path)).phoneCamera.handDebug().hands[0].target;
      return Math.hypot(...target);
    });
    await expect.poll(reach).toBeCloseTo(.65, 1);
    sender.hands(.5, 'Left', .16); await expect.poll(reach).toBeCloseTo(.3, 1);
    await page.getByRole('button', { name: 'Save hand calibration', exact: true }).click();
    expect((await phoneInfo(page)).state.handCalibration.profiles.Left?.restDistance).toBe(.3);
    await page.getByRole('button', { name: 'Calibrate left hand', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel calibration', exact: true }).click();
    expect((await phoneInfo(page)).state.handCalibration.profiles.Left?.reachDistance).toBe(.65);
    sender.close();
    await expect.poll(async () => (await phoneInfo(page)).state.connected).toBe(false);
    expect((await phoneInfo(page)).state.handCalibration.profiles).toEqual({});
  } finally { sender.close(); }
});

test('POV follows only the selected free hand, clears the previous side, and locks selection during recording', async ({ page }) => {
  const sender = await pairPov(page);
  const selection = page.getByRole('combobox', { name: 'Tracked hands', exact: true });
  const hands = () => phoneHands(page);
  try {
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await selection.selectOption('Left');
    await expect(selection).toHaveValue('Left');
    expect((await phoneInfo(page)).state.trackedHand).toBe('Left');
    await sender.control('align');
    sender.bothHands(.7, .25);
    await expect.poll(async () => (await hands())[0].weight).toBeGreaterThan(.9);
    expect((await hands())[1]).toMatchObject({ side: 'Right', phase: 'resting', weight: 0, landmarks: [] });

    await selection.selectOption('Right');
    expect((await phoneInfo(page)).state.trackedHand).toBe('Right');
    expect((await hands())[0]).toMatchObject({ side: 'Left', phase: 'resting', weight: 0, landmarks: [] });
    await expect.poll(async () => (await hands())[1].weight).toBeGreaterThan(.9);
    sender.hands(.7, 'Right');
    await expect.poll(async () => (await hands())[1].screen[1]).toBeCloseTo(.7, 1);
    expect((await hands())[0].weight).toBe(0);

    sender.hands(.2, 'Left');
    await expect.poll(async () => (await hands())[1].phase).toBe('resting');
    expect((await hands())[0]).toMatchObject({ side: 'Left', phase: 'resting', weight: 0, landmarks: [] });
    expect((await hands())[1].weight).toBe(0);
    sender.bothHands(.7, .25);
    await expect.poll(async () => (await hands())[1].weight).toBeGreaterThan(.9);
    expect((await hands())[0].weight).toBe(0);

    await sender.control('record');
    await expect(selection).toBeDisabled();
    const rejected = await page.evaluate(async () => {
      const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
      return [phoneCamera.setTrackedHand('Left'), phoneCamera.startHandCalibration('Left', .3, .65)];
    });
    expect(rejected).toEqual([false, false]);
    expect((await phoneInfo(page)).state.trackedHand).toBe('Right');
    expect((await hands())[0].weight).toBe(0);
    await sender.control('stop');
    await expect(selection).toBeEnabled();

    await sender.control('align');
    sender.bothHands(.5, .5, .16);
    await page.getByRole('button', { name: 'Calibrate right hand', exact: true }).click();
    expect((await phoneInfo(page)).state.handCalibration.side).toBe('Right');
    await expect(page.getByText('2 of 2: full reach', { exact: false })).toBeVisible();
    sender.bothHands(.5, .5, .08);
    await page.getByRole('button', { name: 'Save hand calibration', exact: true }).click();
    expect((await phoneInfo(page)).state.handCalibration.profiles.Right?.reachDistance).toBe(.65);
    expect((await phoneInfo(page)).state.handCalibration.profiles.Left).toBeUndefined();
    expect((await hands())[0].weight).toBe(0);
  } finally { sender.close(); }
});

test('POV maps independent fingers and palm rotation onto the loaded hand and replays the recorded grip', async ({ page }) => {
  const sender = await pairPov(page);
  const handState = () => phoneHands(page);
  const curl = async (finger: FingerName, segment: number) => (await handState())[0].articulation?.curls[finger][segment];
  try {
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    await page.getByRole('combobox', { name: 'Tracked hands', exact: true }).selectOption('Left');
    await sender.control('align');
    sender.fingerPose();
    await expect.poll(async () => (await handState())[0].weight).toBeGreaterThan(.99);
    await expect.poll(() => curl('index', 1)).toBeCloseTo(0, 2);
    const open = (await phoneInfo(page)).pov!.joints;
    expect(open['finger.index.2.L']).toBeDefined();
    const rightTargets = Object.keys(open).filter(target => target.endsWith('.R') && (target.startsWith('finger.') || target === 'hand.R'));
    expect(rightTargets).toHaveLength(16);

    await sender.control('record');
    await page.waitForTimeout(150);
    sender.fingerPose({ index: [.6, 1, .8] });
    await expect.poll(() => curl('index', 1)).toBeCloseTo(1, 2);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['finger.index.2.L'], open['finger.index.2.L'])).toBeGreaterThan(40);
    const pointing = (await phoneInfo(page)).pov!.joints;
    for (const finger of ['middle', 'ring', 'pinky', 'thumb']) {
      expect(distance(pointing[`finger.${finger}.2.L`], open[`finger.${finger}.2.L`])).toBeLessThan(1);
    }

    sender.fingerPose({ thumb: [.45, .6, .5] });
    await expect.poll(() => curl('thumb', 1)).toBeCloseTo(.6, 2);
    await expect.poll(() => curl('index', 1)).toBeCloseTo(0, 2);
    const thumbOnly = (await phoneInfo(page)).pov!.joints;
    expect(distance(thumbOnly['finger.thumb.2.L'], open['finger.thumb.2.L'])).toBeGreaterThan(20);
    for (const finger of ['index', 'middle', 'ring', 'pinky']) {
      expect(distance(thumbOnly[`finger.${finger}.2.L`], open[`finger.${finger}.2.L`])).toBeLessThan(1);
    }

    const grip: Record<FingerName, Vec3> = { thumb: [.45, .6, .5], index: [.6, 1, .8], middle: [.6, 1, .8], ring: [.6, 1, .8], pinky: [.6, 1, .8] };
    sender.fingerPose(grip);
    await expect.poll(() => curl('index', 1)).toBeCloseTo(1, 2);
    const closed = (await phoneInfo(page)).pov!.joints;
    for (const finger of FINGERS) expect(distance(closed[`finger.${finger}.2.L`], open[`finger.${finger}.2.L`])).toBeGreaterThan(20);
    for (const target of rightTargets) expect(closed[target]).toEqual(open[target]);
    expect((await handState())[1]).toMatchObject({ side: 'Right', weight: 0 });
    expect((await handState())[1].articulation).toBeUndefined();

    sender.fingerPose(grip, new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .6));
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['hand.L'], closed['hand.L'])).toBeGreaterThan(20);
    await expect.poll(() => curl('thumb', 1)).toBeCloseTo(.6, 2);
    await expect.poll(() => curl('index', 1)).toBeCloseTo(1, 2);
    const rotated = (await phoneInfo(page)).pov!.joints;
    for (const target of rightTargets) expect(rotated[target]).toEqual(open[target]);

    sender.fingerPose();
    await expect.poll(() => curl('index', 1)).toBeCloseTo(0, 2);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['finger.index.2.L'], open['finger.index.2.L'])).toBeLessThan(1);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['finger.thumb.2.L'], open['finger.thumb.2.L'])).toBeLessThan(1);
    await sender.control('stop');
    const project = (await scene(page)).project, clip = project.clips!.at(-1)!;
    const fingers = clip.tracks.filter((track: Track) => track.target.startsWith('finger.'));
    expect(fingers).toHaveLength(30);
    for (const target of ['finger.index.2.L', 'finger.thumb.2.L', 'hand.L']) {
      const track: Track = clip.tracks.find((entry: Track) => entry.target === target)!;
      expect(track.channel).toBe('rotation');
      expect(track.keys.some(key => distance(key.value, track.keys[0].value) > 20)).toBe(true);
    }
    for (const target of rightTargets) {
      const track: Track = clip.tracks.find((entry: Track) => entry.target === target)!;
      expect(track.keys.every(key => distance(key.value, open[target]) < 1e-7)).toBe(true);
    }
    const replay = await page.evaluate(async () => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts';
      const { studio } = await import(storePath), { parseProject, sample } = await import(projectPath);
      const project = studio.get().project, restored = parseProject(JSON.stringify(project)), clip = project.clips!.at(-1)!;
      return clip.tracks.filter((track: Track) => track.target.startsWith('finger.') || track.target === 'hand.L').flatMap((track: Track) =>
        track.keys.map(key => ({ value: key.value, live: sample(project, track.target, track.channel, clip.start + key.time, clip.objectId),
          restored: sample(restored, track.target, track.channel, clip.start + key.time, clip.objectId) })));
    });
    expect(replay.length).toBeGreaterThan(90);
    for (const key of replay) for (let axis = 0; axis < 3; axis++) {
      expect(key.live[axis]).toBeCloseTo(key.value[axis], 5);
      expect(key.restored[axis]).toBeCloseTo(key.value[axis], 5);
    }
  } finally { sender.close(); }
});

test('POV hands drive the loaded arm, show tracking in split view, and record arm motion', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await page.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
    const selection = page.getByRole('combobox', { name: 'Tracked hands', exact: true });
    await selection.selectOption('Left');
    await sender.control('align');
    await page.getByRole('button', { name: 'Open split view', exact: true }).click();
    const overlay = page.getByRole('region', { name: 'Hand tracking visualization', exact: true });
    await expect(overlay).toBeVisible();
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Waiting for hand detector');
    const rest = (await phoneInfo(page)).pov!;
    await sender.control('record');
    await expect(selection).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Move model', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Wireframe', exact: true }).click({ timeout: 1500 });
    await expect(selection).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('data-render-mode', 'wireframe');
    sender.hands(.7);
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Left: visible');
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['arm.L'], rest.joints['arm.L'])).toBeGreaterThan(10);
    await page.screenshot({ path: test.info().outputPath('hand-tracking-split.png') });
    const lower = (await phoneInfo(page)).pov!;
    await page.getByRole('button', { name: 'Solid', exact: true }).click();
    sender.hands(.15);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['arm.L'], lower.joints['arm.L'])).toBeGreaterThan(10);
    const rightWeight = () => page.evaluate(async () => { const path = '/src/scene/phoneCamera.ts'; return (await import(path)).phoneCamera.handDebug().hands[1].weight; });
    expect(await rightWeight()).toBe(0);
    sender.hands(.04);
    await expect.poll(async () => {
      const path = '/src/scene/phoneCamera.ts';
      return page.evaluate(async path => (await import(path)).phoneCamera.handDebug().hands[0].screen[1], path);
    }).toBeLessThan(.12);
    sender.hands(null);
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Left: holding');
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Left: resting');
    await sender.control('pause');
    const paused = (await phoneInfo(page)).pov!;
    sender.hands(.2);
    await expect(overlay.getByLabel('Hand tracking status')).toHaveText('Paused');
    expect((await phoneInfo(page)).pov!.joints['arm.L']).toEqual(paused.joints['arm.L']);
    await sender.control('resume');
    sender.hands(.4, 'Right');
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Right: resting');
    expect(await rightWeight()).toBe(0);
    sender.hands(.4, 'Left');
    await expect(overlay.getByLabel('Hand tracking status')).toContainText('Left: visible');
    expect(await rightWeight()).toBe(0);
    await sender.control('stop');
    const saved = (await scene(page)).project.clips!.at(-1)!;
    expect(saved.tracks.some((track: Track) => track.target === 'arm.L' && track.keys.length > 2)).toBe(true);
    expect(saved.tracks.some((track: Track) => track.target === 'arm.R' && track.keys.length > 2)).toBe(true);
    await expect(page.getByRole('button', { name: 'Solid', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(overlay).toBeHidden();
  } finally { sender.close(); }
});
