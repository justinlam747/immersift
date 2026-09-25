import { expect, test } from '@playwright/test';
import { sceneSignature } from '../../src/core/proposals';
import { sampleAnimation } from './helpers/animation';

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
