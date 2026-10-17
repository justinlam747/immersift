import { expect, test, type Page } from '@playwright/test';
import type { DirectorAgentProject, DirectorTake } from '../../src/core/directorAgent';
import { directorInputSchema, type DirectorInput } from '../../src/core/director';
import { splatFixture } from '../fixtures/environment';

async function openOptions(page: Page) {
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByText('Options', { exact: true }).click();
  await expect(page.getByLabel('Director mode', { exact: true })).toBeVisible();
}

async function mockMemory(page: Page, takes: DirectorTake[] = []) {
  const projects = new Map<string, DirectorAgentProject>();
  await page.route('**/api/director/projects/**', async route => {
    const match = new URL(route.request().url()).pathname.match(/\/api\/director\/projects\/([^/]+)(.*)$/)!;
    const projectId = decodeURIComponent(match[1]), suffix = match[2];
    let project = projects.get(projectId);
    if (!project) { project = { projectId, memories: [], summary: '', messages: [], takes: takes.map(take => ({ ...take, projectId })), constraints: { canEdit: true, canGenerate: true }, nextActions: [] }; projects.set(projectId, project); }
    const method = route.request().method();
    if (suffix === '/memories' && method === 'POST') {
      const input = route.request().postDataJSON(), existing = project.memories.find(memory => memory.id === input.id);
      const memory = { ...input, id: existing?.id ?? `memory-${project.memories.length + 1}`, source: existing?.source ?? 'user', updatedAt: new Date().toISOString() };
      project.memories = existing ? project.memories.map(item => item.id === memory.id ? memory : item) : [...project.memories, memory];
    } else if (suffix.startsWith('/memories/') && method === 'DELETE') {
      project.memories = project.memories.filter(memory => memory.id !== suffix.split('/')[2]);
    } else if (suffix.startsWith('/takes/') && method === 'PATCH') {
      const input = route.request().postDataJSON();
      project.takes = project.takes.map(take => take.id === suffix.split('/')[2] ? { ...take, ...input } : take);
    }
    await route.fulfill({ json: project });
  });
  return projects;
}

test('Director remembers editable locked preferences across reloads, forgets them, and sends exploration settings', async ({ page }) => {
  const projects = await mockMemory(page);
  let turn: any;
  await page.route('**/api/director/turns', async route => {
    turn = route.request().postDataJSON();
    await route.fulfill({ json: { message: 'I can refine the scene prompt without generating.', proposal: null } });
  });
  await openOptions(page);
  await page.getByLabel('Director mode', { exact: true }).selectOption('explore');
  await expect(page.getByText('Inspect the scene and refine prompts without generating a world.', { exact: true })).toBeVisible();
  await page.getByLabel('Director prompt strategy', { exact: true }).selectOption('creative');
  await page.locator('.director-agent-disclosure > summary').filter({ hasText: /^Project memory/ }).click();
  await page.getByRole('textbox', { name: 'New Director memory', exact: true }).fill('Preserve the red product and room layout.');
  await page.getByRole('button', { name: 'Remember', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Edit memory Preserve the red product and room layout.', exact: true })).toHaveValue('Preserve the red product and room layout.');
  expect([...projects.values()][0].memories[0]).toMatchObject({ kind: 'preference', source: 'user', locked: true });
  await page.reload();
  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByText('Options', { exact: true }).click();
  await page.locator('.director-agent-disclosure > summary').filter({ hasText: /^Project memory/ }).click();
  const memory = page.getByRole('article', { name: 'Memory: Preserve the red product and room layout.', exact: true });
  await memory.getByRole('textbox').fill('Preserve the red product. Use warm lighting.');
  await memory.getByLabel('Lock memory').uncheck();
  await memory.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Edit memory Preserve the red product. Use warm lighting.', exact: true })).toHaveValue('Preserve the red product. Use warm lighting.');
  expect([...projects.values()][0].memories[0].locked).toBe(false);
  await page.getByLabel('Director mode', { exact: true }).selectOption('explore');
  await page.getByLabel('Director prompt strategy', { exact: true }).selectOption('creative');
  await page.getByLabel('Use project memory', { exact: true }).uncheck();
  await page.getByRole('textbox', { name: 'Message director' }).fill('Optimize the environment prompt');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect.poll(() => turn?.agent).toMatchObject({ mode: 'explore', strategy: 'creative', memoryEnabled: false });
  await expect(page.getByRole('log')).toContainText('without generating');
  await page.getByRole('button', { name: 'Forget memory Preserve the red product. Use warm lighting.', exact: true }).click();
  await expect(page.getByText('No saved memories yet.', { exact: true })).toBeVisible();
});

test('saved takes show prompt provenance and evidence, retain feedback, and apply a selected environment', async ({ page }, testInfo) => {
  const take: DirectorTake = {
    id: 'take-studio', projectId: 'placeholder', executionId: 'execution-studio', brief: 'A warm product studio', prompt: 'Preserve the red product in a warm, softly lit studio.',
    strategy: 'faithful', quality: 'draft', referenceAssetIds: [], model: 'marble-1.0-draft', estimatedCostUsd: .184, createdAt: '2026-10-12T12:00:00.000Z', status: 'completed',
    environment: { name: 'Warm studio', assetId: 'agent-take-splat', format: 'spz', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0, provenance: { source: 'worldlabs', name: 'Warm studio', prompt: 'Warm product studio', quality: 'draft', model: 'marble-1.0-draft', worldId: 'agent-world' } },
    assessmentSignature: 'original-scene', assessment: { summary: 'The studio matches the requested warm lighting.', confidence: 'medium', criteria: [{ criterion: 'fidelity', score: 4, evidence: 'The product remains red in the main camera view.', viewIds: ['main'] }], suggestions: ['Reduce the brightness behind the product.'] },
  };
  const projects = await mockMemory(page, [take]);
  await page.route('**/api/assets/agent-take-splat/file', route => route.fulfill({ contentType: 'application/octet-stream', body: splatFixture() }));
  await openOptions(page);
  await page.locator('.director-agent-disclosure > summary').filter({ hasText: /^Saved takes/ }).click();
  await page.locator('.director-take > summary').click();
  await expect(page.getByRole('region', { name: 'Take 1 assessment' })).toContainText('product remains red');
  await expect(page.getByRole('region', { name: 'Take 1 assessment' })).toContainText('4/5');
  await page.getByText('Prompt and inputs', { exact: true }).click();
  await expect(page.getByText(take.prompt, { exact: true })).toBeVisible();
  await expect(page.getByText('World: agent-world', { exact: true })).toBeVisible();
  await page.getByLabel('Rate take 1', { exact: true }).selectOption('4');
  await page.getByLabel('Feedback for take 1', { exact: true }).fill('Keep the lighting, simplify the background.');
  await page.getByRole('button', { name: 'Save feedback', exact: true }).click();
  await expect.poll(() => [...projects.values()][0].takes[0]).toMatchObject({ rating: 4, feedback: 'Keep the lighting, simplify the background.' });
  await page.reload();
  await openOptions(page);
  await page.locator('.director-agent-disclosure > summary').filter({ hasText: /^Saved takes/ }).click();
  await page.locator('.director-take > summary').click();
  await expect(page.getByLabel('Rate take 1', { exact: true })).toHaveValue('4');
  await page.getByRole('button', { name: 'Apply take 1', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => { const path = '/src/core/store.ts'; return (await import(path)).studio.get().project.environment?.assetId; })).toBe('agent-take-splat');
  await page.screenshot({ path: testInfo.outputPath('director-agent-options.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('director-agent-options-mobile.png'), fullPage: true });
});

test('a delayed memory response from the previous project cannot replace the current project memory', async ({ page }) => {
  let firstProject = '', waiting = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/director/projects/**', async route => {
    const id = new URL(route.request().url()).pathname.split('/')[4];
    firstProject ||= id;
    if (id === firstProject) { waiting++; await gate; }
    const project: DirectorAgentProject = { projectId: id, memories: [{ id: 'scope-memory', text: id === firstProject ? 'Previous project memory' : 'Current project memory', kind: 'preference', source: 'user', locked: true, updatedAt: '2026-10-12T12:00:00Z' }], summary: '', messages: [], takes: [], constraints: { canEdit: true, canGenerate: true }, nextActions: [] };
    await route.fulfill({ json: project });
  });
  await openOptions(page);
  await expect.poll(() => waiting).toBeGreaterThan(0);
  await page.evaluate(async () => { const path = '/src/core/store.ts'; const { studio } = await import(path); studio.import(JSON.stringify({ ...studio.get().project, id: 'different-agent-project' })); });
  await page.locator('.director-agent-disclosure > summary').filter({ hasText: /^Project memory/ }).click();
  await expect(page.getByRole('textbox', { name: 'Edit memory Current project memory', exact: true })).toHaveValue('Current project memory');
  release();
  await expect(page.getByRole('textbox', { name: 'Edit memory Current project memory', exact: true })).toHaveValue('Current project memory');
  await expect(page.getByRole('textbox', { name: 'Edit memory Previous project memory', exact: true })).toHaveCount(0);
});

test('a 4000-character refined prompt fits the next Director request and sends successfully', async ({ page }) => {
  await mockMemory(page);
  const refinedPrompt = 'A warm product studio. '.padEnd(4000, 'x'), requests: DirectorInput[] = [];
  await page.route('**/api/director/turns', async route => {
    const input = route.request().postDataJSON();
    requests.push(input);
    if (!directorInputSchema.safeParse(input).success) {
      await route.fulfill({ status: 400, json: { error: { code: 'BAD_DIRECTOR', message: 'The Director request exceeds its input limits.' } } });
      return;
    }
    await route.fulfill({ json: requests.length === 1
      ? { message: 'I refined the environment prompt.', proposal: null, agent: { trace: [], refinedPrompt, refinementReason: 'Preserve the product and improve the studio lighting.' } }
      : { message: 'The scene prompt was accepted.', proposal: null } });
  });
  await openOptions(page);
  await page.getByRole('textbox', { name: 'Message director' }).fill('Optimize the environment prompt for a warm product studio');
  await page.getByRole('button', { name: 'Send to director' }).click();
  await page.getByText('Director activity', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Refined world prompt', exact: true })).toHaveValue(refinedPrompt.slice(0, 3900));
  await page.getByRole('button', { name: 'Use this prompt', exact: true }).click();
  const composerText = await page.getByRole('textbox', { name: 'Message director' }).inputValue();
  expect(composerText).toContain(refinedPrompt.slice(0, 3900));
  expect(composerText.length).toBeLessThanOrEqual(4000);
  await page.getByRole('button', { name: 'Send to director' }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1].text).toBe(composerText);
  expect(requests[1].text.length).toBeLessThanOrEqual(4000);
  await expect(page.getByRole('log')).toContainText('The scene prompt was accepted.');
  await expect(page.getByRole('log')).not.toContainText('exceeds its input limits');
});
