import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { CAMERA_ID, type Track } from '../../src/core/project';

async function scene(page: Page) {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get(); });
}

async function phoneInfo(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/scene/phoneCamera.ts'; const { phoneCamera } = await import(path);
    return { state: phoneCamera.get(), pov: phoneCamera.pov(), view: phoneCamera.pose(), positions: phoneCamera.positionDiagnostics() };
  });
}

async function pairPov(page: Page, prepare?: () => Promise<void>, targetId = 'humanoid') {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  if (prepare) await prepare();
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  const mode = page.getByRole('combobox', { name: 'Phone role', exact: true });
  await expect(mode).toHaveValue('camera');
  await mode.selectOption('pov');
  await expect(page.getByRole('combobox', { name: 'POV character', exact: true })).toHaveValue(targetId);
  await page.getByRole('button', { name: 'Pair iPhone', exact: true }).click();
  const code = await page.locator('.phone-pairing strong').innerText();
  const socket = new WebSocket(`ws://127.0.0.1:${process.env.TEST_PHONE_PORT || 3004}/phone?code=${code}`);
  await once(socket, 'open');
  let sequence = 0, tracking = 'normal', position = [0, 0, 0], quaternion = [0, 0, 0, 1], velocity = [0, 0, 0];
  const timer = setInterval(() => {
    position = position.map((value, axis) => value + velocity[axis] / 30);
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence, time: sequence / 30,
      tracking, position, quaternion }));
  }, 34);
  await expect(page.getByText('Tracking ready', { exact: true })).toBeVisible();
  const sender = {
    pose: (next: number[], rotation = [0, 0, 0, 1]) => { position = next; quaternion = rotation; },
    move: (next: number[]) => { velocity = next; },
    tracking: (value: string) => { tracking = value; },
    close: () => { clearInterval(timer); socket.close(); },
  };
  socket.send(JSON.stringify({ type: 'settings', translationScale: 1 }));
  await expect(page.getByRole('slider', { name: 'Movement sensitivity', exact: true })).toHaveValue('1');
  return sender;
}

const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, axis) => value - b[axis]));
const horizontalDistance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const quaternionDistance = (a: number[], b: number[]) => 2 * Math.acos(Math.min(1, Math.abs(a.reduce((dot, value, axis) => dot + value * b[axis], 0))));
const jointDistance = (a: Record<string, number[]>, b: Record<string, number[]>) =>
  Math.max(...Object.keys(a).filter(target => target !== 'head').map(target => distance(a[target], b[target])));

test('horizontal POV travel plants the stance foot and settles into the calibrated pose without walking for height changes', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    const start = (await phoneInfo(page)).pov!;
    sender.pose([0, .8, 0]);
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([0, .8, 0]);
    const looking = (await phoneInfo(page)).pov!;
    expect(looking.position).toEqual(start.position);
    expect(looking.headRotation).toEqual(start.headRotation);
    expect(jointDistance(looking.joints, start.joints)).toBeLessThan(1e-8);

    sender.move([0, 0, -.9]);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['thigh.L'], start.joints['thigh.L'])).toBeGreaterThan(4);
    const walking = (await phoneInfo(page)).pov!;
    expect(walking.position[1]).toBeLessThan(start.position[1]);
    expect(walking.position[1]).toBeGreaterThanOrEqual(start.position[1] - .075);
    for (const target of ['hips', 'spine', 'chest', 'neck']) expect(walking.joints[target]).toEqual(start.joints[target]);
    await expect.poll(async () => distance((await phoneInfo(page)).pov!.joints['thigh.L'], walking.joints['thigh.L'])).toBeGreaterThan(2);
    const footFrames = await page.evaluate(async () => {
      const phonePath = '/src/scene/phoneCamera.ts', modelPath = '/src/scene/mannequin.ts';
      const { phoneCamera } = await import(phonePath), { createMannequin } = await import(modelPath);
      const model = await createMannequin(), rig = model.createPovLegRig();
      const frames: { position: number[]; feet: Record<'L' | 'R', { position: number[] }> }[] = [];
      try {
        const deadline = performance.now() + 5000;
        let previousTime = -Infinity;
        while (frames.length < 20 && performance.now() < deadline) {
          const pose = phoneCamera.pov()!;
          if (pose.time > previousTime) {
            previousTime = pose.time;
            frames.push({ position: pose.position, feet: rig.feet(pose, pose.joints, pose.scale) });
          }
          await new Promise(resolve => setTimeout(resolve, 16));
        }
        return frames;
      } finally { model.dispose(); }
    });
    expect(footFrames).toHaveLength(20);
    const travellingFrames = footFrames.slice(1).map((frame, index) => ({ frame, previous: footFrames[index] }))
      .filter(({ frame, previous }) => horizontalDistance(frame.position, previous.position) > .005);
    expect(travellingFrames.length).toBeGreaterThan(12);
    const stanceFrames = travellingFrames.filter(({ frame, previous }) =>
      Math.min(distance(frame.feet.L.position, previous.feet.L.position), distance(frame.feet.R.position, previous.feet.R.position)) < .003);
    expect(stanceFrames.length).toBeGreaterThan(10);
    for (const side of ['L', 'R'] as const) {
      const heights = footFrames.map(frame => frame.feet[side].position[1]);
      expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(.015);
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
    await expect.poll(async () => jointDistance((await phoneInfo(page)).pov!.joints, start.joints)).toBeLessThan(.05);
    await expect.poll(async () => (await phoneInfo(page)).pov!.position[1]).toBeCloseTo(start.position[1], 4);
  } finally { sender.close(); }
});

test('POV maps gaze independently from horizontal travel without creating a camera or persisting live poses', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const sender = await pairPov(page);
  try {
    const original = (await scene(page)).project;
    expect(original.camera).toBeUndefined();
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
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
    expect(sideways.position[1]).toBeGreaterThanOrEqual(start.position[1] - .075);
    expect(sideways.headRotation).toEqual(start.headRotation);
    sender.pose([.4, .8, 0], [0, Math.sin(.3), 0, Math.cos(.3)]);
    await expect.poll(async () => (await phoneInfo(page)).pov!.headRotation).not.toEqual(start.headRotation);
    const looking = (await phoneInfo(page)).pov!;
    expect(horizontalDistance(looking.position, sideways.position)).toBeLessThan(1e-8);
    expect(quaternionDistance(looking.quaternion, start.quaternion)).toBeGreaterThan(0);
    sender.pose([.4, .8, .3], [0, Math.sin(.3), 0, Math.cos(.3)]);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, looking.position)).toBeCloseTo(.3, 6);
    expect(quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, looking.view.quaternion)).toBeLessThan(1e-7);
    expect((await scene(page)).project).toEqual(original);
    await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: 'POV character', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Return to editing', exact: true }).click();
    expect((await phoneInfo(page)).pov).toBeUndefined();
    expect((await scene(page)).phoneControl).toBe(false);
    expect((await scene(page)).project).toEqual(original);
    await expect(page.getByRole('combobox', { name: 'Phone role', exact: true })).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { sender.close(); }
});

test('a new gaze direction smoothly turns the torso, guides physical travel, and replays the recorded body turn', async ({ page }) => {
  const sender = await pairPov(page);
  try {
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    const start = (await phoneInfo(page)).pov!;
    const targets = await page.evaluate(async ({ body, gaze }) => {
      const path = '/src/core/project.ts'; const { toQuaternion } = await import(path);
      const yaw = toQuaternion([0, 90, 0]);
      return { body: yaw.clone().multiply(yaw.clone().fromArray(body)).toArray(),
        gaze: yaw.clone().fromArray(gaze).multiply(yaw).toArray() };
    }, { body: start.quaternion, gaze: start.view.quaternion });
    await page.getByRole('button', { name: 'Record POV performance', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.recording).toBe(true);
    await page.waitForTimeout(100);
    const phoneTurn = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    sender.pose([0, 0, 0], phoneTurn);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.view.quaternion, targets.gaze)).toBeLessThan(1e-7);
    const beginningTurn = (await phoneInfo(page)).pov!;
    expect(quaternionDistance(beginningTurn.quaternion, start.quaternion)).toBeGreaterThan(.01);
    expect(quaternionDistance(beginningTurn.quaternion, targets.body)).toBeGreaterThan(.01);
    expect(horizontalDistance(beginningTurn.position, start.position)).toBeLessThan(1e-8);

    // After a 90-degree phone yaw, its forward direction is physical -X.
    // That displacement is transformed through the original calibration once.
    sender.move([-.6, 0, 0]);
    await expect.poll(async () => horizontalDistance((await phoneInfo(page)).pov!.position, start.position)).toBeGreaterThan(.4);
    await expect.poll(async () => quaternionDistance((await phoneInfo(page)).pov!.quaternion, targets.body)).toBeLessThan(.04);
    const walking = (await phoneInfo(page)).pov!;
    expect(quaternionDistance(walking.view.quaternion, targets.gaze)).toBeLessThan(1e-7);
    const forward = await page.evaluate(async quaternion => {
      const path = '/src/core/project.ts'; const { toQuaternion } = await import(path);
      // Rotate camera forward -Z without depending on the model's local yaw.
      const rotation = toQuaternion([0, 0, 0]).fromArray(quaternion);
      const x = rotation.x, y = rotation.y, z = rotation.z, w = rotation.w;
      return [-2 * (x * z + w * y), 0, -(1 - 2 * (x * x + y * y))];
    }, targets.gaze);
    const travel = walking.position.map((value: number, axis: number) => value - start.position[axis]);
    expect((travel[0] * forward[0] + travel[2] * forward[2]) / horizontalDistance(walking.position, start.position)).toBeGreaterThan(.999);
    sender.move([0, 0, 0]);
    await page.getByRole('button', { name: /Stop & save/ }).click();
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
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    const viewport = page.getByRole('region', { name: 'Scene editor', exact: true });
    await expect(viewport.getByRole('region', { name: 'Character POV pane', exact: true })).toBeVisible();
    await expect(viewport.getByRole('region', { name: 'Camera pane', exact: true })).toBeVisible();
    await expect(viewport.getByRole('combobox', { name: 'Desktop camera', exact: true })).toHaveValue(CAMERA_ID);
    await page.getByRole('button', { name: 'Record POV performance', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.recording).toBe(true);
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
    await page.getByRole('button', { name: /Stop & save/ }).click();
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
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    sender.pose([.2, .5, -.3], [0, Math.sin(.6), 0, Math.cos(.6)]);
    await expect.poll(async () => (await phoneInfo(page)).positions.received).toEqual([.2, .5, -.3]);
    sender.move([0, 0, -.8]);
    await expect.poll(async () => Math.abs((await phoneInfo(page)).pov!.joints['thigh.L'][0])).toBeGreaterThan(4);
    await page.getByRole('button', { name: 'Pause character', exact: true }).click();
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
    await page.getByRole('button', { name: 'Record POV performance', exact: true }).click();
    await page.waitForTimeout(300); sender.tracking('limited');
    await expect(page.getByText(/Tracking is limited\. The captured portion/)).toBeVisible();
    const stopped = await phoneInfo(page), saved = await scene(page);
    expect(stopped.state.recording).toBe(false); expect(stopped.state.aligned).toBe(false);
    expect(stopped.pov).toBeUndefined(); expect(saved.phoneControl).toBe(false);
    expect(saved.project.clips).toHaveLength(1);
    expect(saved.project.clips![0].objectId).toBe('humanoid');
    sender.pose([8, 3, 5]); sender.tracking('normal');
    await expect(page.getByText('Tracking ready', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record POV performance', exact: true })).toBeDisabled();
    expect((await phoneInfo(page)).pov).toBeUndefined();
    expect((await scene(page)).project).toEqual(saved.project);
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    const realigned = (await phoneInfo(page)).pov!;
    expect(distance(realigned.position, held.position)).toBeLessThan(.2);
    expect(Math.abs(realigned.position[1] - held.position[1])).toBeLessThan(.075);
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
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await expect.poll(async () => (await phoneInfo(page)).state.aligned).toBe(true);
    const start = (await phoneInfo(page)).pov!;
    expect(start.objectId).toBe('performer');
    expect(start.position).toEqual(before.position);
    const initialHead = before.joints.head;
    for (let axis = 0; axis < 3; axis++) expect(start.headRotation[axis]).toBeCloseTo(initialHead[axis], 6);
    await page.getByRole('button', { name: 'Record POV performance', exact: true }).click();
    await page.waitForTimeout(150); sender.pose([.15, .5, -.1], [0, Math.sin(.15), 0, Math.cos(.15)]);
    await page.waitForTimeout(250);
    await page.getByRole('button', { name: /Stop & save/ }).click();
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
    for (const [target, rotation] of Object.entries(before.joints) as [string, number[]][]) {
      const played = replay.joints[target];
      for (let axis = 0; axis < 3; axis++) expect(played[axis]).toBeCloseTo(rotation[axis], 6);
    }
    await page.reload(); expect(await samples(take.start)).toEqual(JSON.parse(JSON.stringify(replay)));
  } finally { sender.close(); }
});
