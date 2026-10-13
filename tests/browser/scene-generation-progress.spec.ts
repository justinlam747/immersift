import { expect, test } from '@playwright/test';
import type { EnvironmentJob } from '../../src/core/environment';

test('scene monitor follows the saved job in editor and knowledge without a new submission', async ({ page }, info) => {
  let job: EnvironmentJob, submissions = 0;
  await page.route('**/api/environment-jobs', route => { submissions++; return route.abort(); });
  await page.route('**/api/environment-jobs/monitor-job**', route => route.fulfill({ json: job }));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 });
  job = await page.evaluate(() => {
    return { name: 'Atrium', prompt: 'A bright atrium', quality: 'standard', id: 'monitor-job', projectId: '', status: 'running', createdAt: new Date(Date.now() - 30000).toISOString(), operationId: 'existing-operation',
      monitor: { stage: 'generating', submittedAt: new Date(Date.now() - 30000).toISOString(), lastCheckedAt: new Date().toISOString(), progressPercent: 42, estimateMinMs: 90000, estimateMaxMs: 150000 } };
  });
  job.projectId = await page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.id; });
  await page.evaluate(async job => {
    const s = '/src/core/store.ts', k = '/src/core/sceneKnowledge.ts';
    const { studio } = await import(s), { seedSceneKnowledge, sceneKnowledgeSignature } = await import(k);
    const knowledge = { ...seedSceneKnowledge(undefined, job.projectId), brief: 'A bright atrium' };
    const request = { name: job.name, prompt: job.prompt, quality: job.quality };
    studio.setSceneKnowledge({ ...knowledge, run: { id: job.id, request, signature: sceneKnowledgeSignature(knowledge), job } });
  }, job);
  const monitor = page.getByRole('region', { name: 'Scene generation progress' });
  await expect(monitor).toContainText('Generating world');
  await expect(monitor).toContainText('Estimated');
  await expect(monitor.getByRole('progressbar')).toHaveAttribute('value', '42');
  const monitorBox = await monitor.boundingBox(), timelineBox = await page.locator('.timeline-panel').boundingBox();
  if (timelineBox) expect(monitorBox!.y + monitorBox!.height).toBeLessThan(timelineBox.y);
  await page.screenshot({ path: info.outputPath('scene-monitor-editor.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(monitor).toBeInViewport();
  expect(await monitor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('scene-monitor-mobile.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await monitor.getByRole('button', { name: 'Minimize scene progress' }).click();
  await expect(monitor.getByRole('progressbar')).toHaveCount(0);
  await monitor.getByRole('button', { name: 'Expand scene progress' }).click();
  await monitor.getByRole('button', { name: 'Open Scene Knowledge' }).click();
  await expect(page.getByRole('main', { name: 'Scene Knowledge workspace' })).toBeVisible();
  await expect(monitor).toHaveCount(1);
  job = { ...job, monitor: undefined };
  await expect(monitor).toContainText('ETA unavailable', { timeout: 10000 });
  await expect(monitor.getByRole('progressbar')).toHaveCount(0);
  job = { ...job, monitor: { stage: 'downloading' } };
  await expect(monitor).toContainText('Finishing asset downloads', { timeout: 10000 });
  await expect(monitor.getByRole('progressbar')).toHaveCount(0);
  job = { ...job, status: 'completed', monitor: { ...job.monitor!, stage: 'ready', finishedAt: new Date().toISOString() } };
  await expect(monitor.getByRole('status')).toHaveText('Scene ready', { timeout: 10000 });
  expect(submissions).toBe(0);
});
