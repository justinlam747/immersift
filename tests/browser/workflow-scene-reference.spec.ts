import { expect, test, type Page } from '@playwright/test';
import { nodeSettings, workflowMenu } from './workflowUi';

async function setup(page: Page, shots = false) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async withShots => {
    const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', shotsPath = '/src/core/shots.ts';
    const { studio } = await import(storePath), { makeProject, makeCamera, CAMERA_ID, uid } = await import(projectPath);
    const { createShotSequence, splitShot } = await import(shotsPath);
    let project = { ...makeProject(), duration: 2, camera: makeCamera(), tracks: [
      { objectId: 'humanoid', target: 'model', channel: 'position', keys: [
        { id: uid(), time: 0, value: [0, 0, 0], ease: 'linear' },
        { id: uid(), time: 2, value: [1, 0, 0], ease: 'linear' },
      ] },
      { objectId: CAMERA_ID, target: 'model', channel: 'position', keys: [
        { id: uid(), time: 0, value: [3.1, 2.1, 5.2], ease: 'linear' },
        { id: uid(), time: 2, value: [4.1, 2.1, 5.2], ease: 'linear' },
      ] },
    ] };
    if (withShots) {
      project = createShotSequence(project);
      project = splitShot(project, project.shots[0].id, 1);
      // The second shot has an independent camera setup; its source window still starts at 1s.
      project.shots[1].composition.camera.position = [-3.1, 2.1, 5.2];
      project.shots[1].composition.tracks = project.shots[1].composition.tracks.filter((track: any) => track.objectId !== CAMERA_ID);
    }
    studio.openProject(project);
  }, shots);
  await page.getByLabel('View 1 type', { exact: true }).selectOption('workflows');
  const panel = page.getByRole('region', { name: 'Workflow editor', exact: true });
  const menu = await workflowMenu(panel, false, 'Video');
  await menu.getByRole('button', { name: 'Reference Render', exact: true }).click();
  await panel.getByRole('button', { name: 'Fit View', exact: true }).click();
  const card = panel.locator('.workflow-type-reference-render');
  await nodeSettings(card);
  await expect(card.getByLabel('Reference duration', { exact: true })).toHaveValue('2');
  return { panel, card };
}

async function referenceNode(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/core/store.ts';
    return structuredClone((await import(path)).studio.get().project.workflow.nodes.find((node: any) => node.type === 'reference-render'));
  });
}

async function rendered(page: Page) {
  await expect.poll(async () => (await referenceNode(page)).status, { timeout: 90000 }).toMatch(/^(completed|failed)$/);
  const node = await referenceNode(page);
  expect(node.status, node.error?.message).toBe('completed');
  return node.revisions.find((revision: any) => revision.id === node.activeRevisionId);
}

test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    await page.screenshot({ path: info.outputPath('failure.png'), fullPage: true });
    await info.attach('workflow-errors', { body: await page.locator('.workflow-panel').innerText().catch(() => ''), contentType: 'text/plain' });
  }
});

test('Reference Render works without manually wiring inputs and renders current camera and humanoid animation to a playable MP4', async ({ page }, info) => {
  test.setTimeout(120000);
  const { card } = await setup(page);
  const initial = await page.evaluate(async () => {
    const path = '/src/core/store.ts', project = (await import(path)).studio.get().project;
    return { cameraTakes: project.cameraTakes ?? [], cameraConnections: project.workflow.connections.filter((edge: any) => edge.toPortId === 'camera') };
  });
  expect(initial).toEqual({ cameraTakes: [], cameraConnections: [] });
  expect((await referenceNode(page)).inputs.every((input: any) => !input.required)).toBe(true);
  await expect(card).toContainText(/Camera Take.*optional|optional.*Camera Take/i);
  await card.getByRole('button', { name: 'Render reference', exact: true }).click();
  const revision = await rendered(page);
  expect(revision.projectSnapshot.objects.map((object: any) => object.id)).toContain('humanoid');
  const motion = await page.evaluate(async snapshot => {
    const path = '/src/core/project.ts', { sample, CAMERA_ID } = await import(path);
    return { actor: sample(snapshot, 'model', 'position', 1, 'humanoid'), camera: sample(snapshot, 'model', 'position', 1, CAMERA_ID) };
  }, revision.projectSnapshot);
  expect(motion.actor).toEqual([.5, 0, 0]);
  motion.camera.forEach((value: number, axis: number) => expect(value).toBeCloseTo([3.6, 2.1, 5.2][axis], 8));
  const output = revision.outputs.find((output: any) => output.type === 'reference-video');
  expect(output).toMatchObject({ format: 'mp4', duration: 2 });
  const assetResponse = await page.request.get(`/api/assets/${output.assetId}`);
  expect(assetResponse.ok()).toBe(true);
  expect(await assetResponse.json()).toMatchObject({ duration: 2, width: 1280, height: 720 });
  const video = card.locator('video');
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.duration)).toBeCloseTo(2, 1);
  await video.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(.1);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  await page.screenshot({ path: info.outputPath('scene-only-reference.png'), fullPage: true });
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.editProjectDocument((project: any) => ({ ...project, velocities: [{ objectId: 'humanoid', keys: [
      { id: 'velocity-start', time: 0, speed: .5 }, { id: 'velocity-end', time: 2, speed: 1.5 },
    ] }] }));
  });
  await expect.poll(async () => (await referenceNode(page)).status).toBe('stale');
});

test('Scene-only connections preserve shot cameras and motion, and camera changes invalidate the rendered reference', async ({ page }) => {
  test.setTimeout(180000);
  const { panel, card } = await setup(page, true);
  await card.getByRole('button', { name: 'More Reference Render options', exact: true }).click();
  const detail = panel.getByRole('complementary', { name: 'Node settings', exact: true });
  const sceneConnection = await page.evaluate(async () => {
    const path = '/src/core/store.ts';
    const graph = (await import(path)).studio.get().project.workflow;
    return { sceneId: graph.nodes.find((node: any) => node.type === 'scene').id,
      edges: graph.connections.filter((edge: any) => edge.toNodeId === graph.nodes.find((node: any) => node.type === 'reference-render').id) };
  });
  expect(sceneConnection.edges).toHaveLength(1);
  expect(sceneConnection.edges[0]).toMatchObject({ fromNodeId: sceneConnection.sceneId, fromPortId: 'scene', toPortId: 'scene' });
  await expect(detail.locator('.workflow-connections > div > span')).toHaveText('Scene → Scene');
  await detail.getByRole('button', { name: 'Close node settings', exact: true }).click();
  await card.getByRole('button', { name: 'Render reference', exact: true }).click();
  const revision = await rendered(page);
  expect(revision.projectSnapshot.shots).toHaveLength(2);
  const shotSamples = await page.evaluate(async snapshot => {
    const projectPath = '/src/core/project.ts', shotsPath = '/src/core/shots.ts';
    const { sample, CAMERA_ID } = await import(projectPath), { shotPlayback } = await import(shotsPath);
    return [.5, 1.5].map(time => {
      const source = shotPlayback(snapshot, time);
      return { actor: sample(source.project, 'model', 'position', source.time, 'humanoid'),
        camera: sample(source.project, 'model', 'position', source.time, CAMERA_ID) };
    });
  }, revision.projectSnapshot);
  expect(shotSamples.map((sample: any) => sample.actor)).toEqual([[.25, 0, 0], [.75, 0, 0]]);
  shotSamples.forEach((sample: any, index: number) => sample.camera.forEach((value: number, axis: number) =>
    expect(value).toBeCloseTo([[3.35, 2.1, 5.2], [-3.1, 2.1, 5.2]][index][axis], 8)));
  await page.evaluate(async () => {
    const path = '/src/core/store.ts', { studio } = await import(path);
    studio.editProjectDocument((project: any) => ({ ...project, shots: project.shots.map((shot: any, index: number) => index !== 1 ? shot : {
      ...shot, composition: { ...shot.composition, camera: { ...shot.composition.camera, position: [-4, 2.1, 5.2] } },
    }) }));
  });
  await expect.poll(async () => (await referenceNode(page)).status).toBe('stale');
  expect((await referenceNode(page)).revisions.at(-1).projectSnapshot.shots[1].composition.camera.position).toEqual([-3.1, 2.1, 5.2]);
  await card.getByRole('button', { name: 'Render reference', exact: true }).click();
  const updated = await rendered(page);
  expect(updated.id).not.toBe(revision.id);
  expect(updated.projectSnapshot.shots[1].composition.camera.position).toEqual([-4, 2.1, 5.2]);
  expect(updated.projectSnapshot.shots[1].composition.objects.map((object: any) => object.id)).toContain('humanoid');
});
