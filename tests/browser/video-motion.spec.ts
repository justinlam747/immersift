import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpeg from 'ffmpeg-static';
import { bodyPoseFixture } from '../fixtures/bodyPose';
import { addWorkflowNode } from './workflowUi';
import type { Project } from '../../src/core/project';
import { sampleHumanoidPose, toQuaternion } from '../../src/core/project';

let clip: Buffer;
test.beforeAll(async () => {
  const result = await promisify(execFile)(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=24', '-t', '2', '-an', '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { encoding: 'buffer', maxBuffer: 4_000_000, windowsHide: true });
  clip = result.stdout;
});
async function motionNode(page: Page, mocked = true, delay = 0, coverage: 'full' | 'upper' | 'transition' = 'full') {
  if (mocked) {
    const raised = bodyPoseFixture(), lowered = bodyPoseFixture();
    for (const index of [13, 15, 17, 19, 21]) {
      lowered.worldLandmarks[index] = { x: .24, y: index === 13 ? -.23 : .07, z: 0, visibility: .95 };
      lowered.landmarks[index] = { x: .572, y: .4, z: 0, visibility: .95 };
    }
    for (const pose of coverage === 'upper' ? [raised, lowered] : coverage === 'transition' ? [lowered] : []) {
      for (let index = 23; index < 33; index++) { pose.landmarks[index].y = 1.2; pose.landmarks[index].visibility = .1; }
    }
    await page.route('**/forearmTracking.worker.ts*', route => route.fulfill({ contentType: 'application/javascript', body: `
      self.postMessage({type:'ready',delegate:'CPU'});
      self.onmessage = ({data}) => {
        data.image.close();
        const body = {...(data.time < 1 ? ${JSON.stringify(raised)} : ${JSON.stringify(lowered)}), key:data.key, time:data.time};
        setTimeout(() => self.postMessage({type:'result',id:data.id,observation:{key:data.key,time:data.time,arms:[],inferenceMs:4,body}}), ${delay});
      };` }));
  }
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.object({ position: [3, 0, -2] });
  });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  await addWorkflowNode(panel, 'video-to-motion');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const node = panel.locator('.workflow-type-video-to-motion');
  await node.getByLabel('Motion reference video', { exact: true }).setInputFiles({ name: 'movement.mp4', mimeType: 'video/mp4', buffer: clip });
  await expect(node.getByRole('button', { name: 'Extract motion', exact: true })).toBeEnabled();
  return { node, panel };
}
async function project(page: Page): Promise<Project> {
  return page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project; });
}

test('video frames become reusable robot motion with preview, timeline placement and reload', async ({ page, request }, info) => {
  const { node, panel } = await motionNode(page), original = await project(page);
  await node.getByRole('button', { name: 'Extract motion', exact: true }).click();
  await expect(node.getByRole('button', { name: 'Add to timeline', exact: true })).toBeEnabled({ timeout: 40000 });
  const converted = await project(page), output = converted.workflow!.nodes.find(value => value.type === 'video-to-motion')!.revisions[0].outputs[0];
  expect(output.type).toBe('motion');
  if (output.type !== 'motion') throw new Error('Expected saved motion');
  const arm = output.animation.tracks.find(track => track.target === 'arm.L')!;
  expect(arm.keys.length).toBeGreaterThan(20);
  expect(arm.keys.at(-1)!.value).not.toEqual(arm.keys[0].value);
  expect(converted.objects).toEqual(original.objects); expect(converted.clips).toEqual(original.clips);
  await node.getByRole('button', { name: 'Preview on humanoid', exact: true }).click();
  await expect(panel).not.toBeVisible();
  expect(await page.evaluate(async () => { const path = '/src/core/store.ts'; return !!(await import(path)).studio.get().preview; })).toBe(true);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; (await import(path)).studio.patch({ preview: null, playing: false, time: 0 }); });
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  await node.getByRole('button', { name: 'Add to timeline', exact: true }).click();
  await expect(panel).not.toBeVisible();
  const added = await project(page), motion = added.clips!.find(value => value.name === 'Reference video motion')!;
  expect(motion.duration).toBe(2);
  expect(motion.tracks.find(track => track.target === 'model' && track.channel === 'position')!.keys[0].value).toEqual([3, 0, -2]);
  await expect.poll(async () => (await (await request.get(`/api/projects/${added.id}`)).json()).clips?.length).toBe(added.clips!.length);
  await page.screenshot({ path: info.outputPath('reference-motion-robot.png'), fullPage: true });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  expect((await project(page)).clips).toEqual(added.clips);
});

test('cancelling extraction discards unfinished motion and releases the workflow', async ({ page }) => {
  const { node, panel } = await motionNode(page, true, 150), before = await project(page);
  await node.getByRole('button', { name: 'Extract motion', exact: true }).click();
  await node.getByRole('button', { name: 'Cancel extraction', exact: true }).click();
  await expect(panel.locator('.workflow-error')).toContainText('cancelled');
  await expect(node.getByRole('button', { name: 'Extract motion', exact: true })).toBeEnabled();
  expect((await project(page)).clips).toEqual(before.clips);
});

for (const coverage of ['upper', 'transition'] as const) test(`${coverage} body footage saves moving arms and holds hidden legs`, async ({ page }) => {
  const { node } = await motionNode(page, true, 0, coverage), original = await project(page);
  await node.getByRole('button', { name: 'Extract motion', exact: true }).click();
  await expect(node.getByRole('button', { name: 'Add to timeline', exact: true })).toBeEnabled({ timeout: 40000 });
  const converted = await project(page), output = converted.workflow!.nodes.find(value => value.type === 'video-to-motion')!.revisions[0].outputs[0];
  if (output.type !== 'motion') throw new Error('Expected saved motion');
  const arm = output.animation.tracks.find(track => track.target === 'arm.L')!;
  expect(toQuaternion(arm.keys[0].value).angleTo(toQuaternion(arm.keys.at(-1)!.value))).toBeGreaterThan(.1);
  const baseline = sampleHumanoidPose(original, 0);
  for (const id of ['hips', 'thigh.L', 'shin.L', 'foot.L', 'thigh.R', 'shin.R', 'foot.R']) {
    const keys = output.animation.tracks.find(track => track.target === id)!.keys;
    const held = coverage === 'upper' ? baseline[id] : keys.find(key => key.time >= .9)!.value;
    for (const key of keys.filter(key => coverage === 'upper' || key.time >= 1)) expect(toQuaternion(key.value).angleTo(toQuaternion(held))).toBeLessThan(1e-6);
  }
  expect(converted.clips).toEqual(original.clips);
});

test('the real local MediaPipe model rejects footage without a person', async ({ page }) => {
  const { node, panel } = await motionNode(page, false), before = await project(page);
  await node.getByRole('button', { name: 'Extract motion', exact: true }).click();
  await expect(panel.locator('.workflow-error')).toContainText('body was hidden', { timeout: 45000 });
  expect((await project(page)).clips).toEqual(before.clips);
  await expect(node.getByRole('button', { name: 'Add to timeline', exact: true })).toHaveCount(0);
});
