import type { Page } from '@playwright/test';
import { animationFromClip } from '../../../src/core/clips';
import { sampleSequence } from '../../fixtures/animation';

export const sampleScene = sampleSequence();
export const sampleAnimation = animationFromClip(sampleScene, sampleScene.clips![0]);

export async function addSampleAnimation(page: Page) {
  await page.evaluate(async asset => {
    const path = '/src/core/store.ts';
    (await import(path)).studio.addAnimation(asset);
  }, sampleAnimation);
}

export async function loadSampleScene(page: Page) {
  await page.evaluate(async project => {
    const storePath = '/src/core/store.ts', cameraPath = '/src/scene/cameraNavigation.ts';
    (await import(storePath)).studio.openProject(project);
    await (await import(cameraPath)).changeCameraView('shot');
  }, sampleScene);
}
