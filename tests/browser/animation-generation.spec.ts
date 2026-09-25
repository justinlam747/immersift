import { expect, test } from '@playwright/test';
import { sceneSignature } from '../../src/core/proposals';
import { sampleAnimation } from './helpers/animation';
import type { Project } from '../../src/core/project';

for (const action of ['apply', 'drag'] as const) {
  test(`generated motion can ${action} without recreating the retired library cache`, async ({ page }) => {
    await page.route('**/api/motion-jobs', async route => {
      const input = route.request().postDataJSON();
      await route.fulfill({ json: {
        id: input.id, projectId: input.project.id, status: 'completed', prompt: input.prompt,
        duration: sampleAnimation.duration, model: 'fal-ai/hunyuan-motion', createdAt: new Date().toISOString(),
        baseSignature: sceneSignature(input.project), animation: sampleAnimation,
      } });
    });
    await page.goto('/#editor');
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
    await page.getByRole('button', { name: 'Animate', exact: true }).click();
    await page.getByRole('button', { name: 'Scene menu' }).click();
    await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await page.getByRole('tab', { name: 'Motion', exact: false }).click();
    await page.getByRole('textbox', { name: 'Regeneration prompt' }).fill('Drop to the floor');
    await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
    const result = page.getByRole('region', { name: 'Hunyuan Motion result' });
    await expect(result.getByRole('button', { name: 'Add animation' })).toBeVisible();
    if (action === 'apply') await result.getByRole('button', { name: 'Add animation' }).click();
    else {
      const target = page.getByLabel('Mannequin animation track', { exact: true });
      await result.dragTo(target, { targetPosition: { x: 8, y: 30 } });
    }
    await expect(page.getByRole('button', { name: 'Drop to floor animation block', exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('composition-animation-library-v1'))).toBeNull();
  });
}

for (const action of ['add', 'replace', 'stale'] as const) {
  test(`generated rig motion keeps its requested target when selection changes: ${action}`, async ({ page }) => {
    let release!: () => void, requestedTarget: string | undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/motion-jobs', async route => {
      const input = route.request().postDataJSON(); requestedTarget = input.objectId;
      await pending;
      await route.fulfill({ json: {
        id: input.id, projectId: input.project.id, objectId: input.objectId, status: 'completed', prompt: input.prompt,
        duration: sampleAnimation.duration, model: 'fal-ai/hunyuan-motion', createdAt: new Date().toISOString(),
        baseSignature: sceneSignature(input.project), animation: sampleAnimation,
      } });
    });
    await page.goto('/#editor');
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
    const originalClip = await page.evaluate(async ({ asset, replace }) => {
      const storePath = '/src/core/store.ts', projectPath = '/src/core/project.ts', directorPath = '/src/core/director.ts';
      const { studio } = await import(storePath), { makeObject } = await import(projectPath);
      const { rebaseMotion } = await import(directorPath);
      const project = studio.get().project;
      studio.openProject({ ...project, objects: [...project.objects, { ...makeObject('humanoid'), id: 'second-actor', name: 'Second actor', position: [3, 0, 2], rotation: [0, 90, 0] }] });
      studio.selectObject('second-actor');
      if (replace) studio.addAnimation(rebaseMotion({ ...asset, name: 'Original take' }, studio.get().project, 0, 'second-actor'));
      return studio.get().selectedClip;
    }, { asset: sampleAnimation, replace: action === 'replace' });
    await page.getByRole('button', { name: 'Scene menu' }).click();
    await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await page.getByRole('tab', { name: action === 'replace' ? 'Redefine' : 'Motion', exact: false }).click();
    await page.getByRole('textbox', { name: 'Regeneration prompt' }).fill('Wave');
    await page.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await expect.poll(() => requestedTarget).toBe('second-actor');
    await page.evaluate(async stale => {
      const path = '/src/core/store.ts', { studio } = await import(path);
      studio.selectObject('humanoid');
      if (stale) studio.addBox();
    }, action === 'stale');
    release();
    const result = page.getByRole('region', { name: 'Hunyuan Motion result' });
    await result.getByRole('button', { name: action === 'replace' ? 'Replace animation' : 'Add animation' }).click();
    const clips = await page.evaluate<NonNullable<Project['clips']>>(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.clips ?? []; });
    if (action === 'stale') {
      expect(clips).toHaveLength(0);
      await expect(page.getByRole('alert')).toContainText('scene changed');
    } else {
      expect(clips).toHaveLength(1); expect(clips[0].objectId).toBe('second-actor');
      expect(clips[0].tracks.find(track => track.target === 'model' && track.channel === 'position')!.keys[0].value).toEqual([3, 0, 2]);
      const facing = clips[0].tracks.find(track => track.target === 'model' && track.channel === 'rotation')!.keys[0].value;
      expect(facing[0]).toBeCloseTo(0); expect(facing[1]).toBeCloseTo(90); expect(facing[2]).toBeCloseTo(0);
      if (originalClip) expect(clips[0].id).not.toBe(originalClip);
    }
  });
}
