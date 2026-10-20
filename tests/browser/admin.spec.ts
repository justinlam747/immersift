import { expect, test } from '@playwright/test';
import type { AdminOverview, SignupPage } from '../../src/core/admin';
import { emptyUsage } from '../../server/apiUsage';
import { costTotals } from '../../server/usageCosts';

const providers: AdminOverview['providers'] = [
  ['gemini', 'Google Gemini'], ['fal', 'fal.ai'], ['worldlabs', 'World Labs'], ['stability', 'Stability AI'], ['tripo', 'Tripo'], ['supabase', 'Supabase'],
].map(([id, name]) => ({ id: id as AdminOverview['providers'][number]['id'], name, description: `${name} integration`, configured: true, consoleUrl: 'https://example.com/usage' }));
function overview(days = 30): AdminOverview {
  const totals = { ...emptyUsage(), requests: 120, failures: 3, durationMs: 60000, totalTokens: 8500, inputTokens: 5000, outputTokens: 3500, tokenReports: 50 };
  return { generatedAt: '2026-10-19T12:00:00Z', days, providers, signups: { status: 'ok', total: 31, inPeriod: 4, verified: 0 }, constraints: { readOnly: true }, nextActions: [], usage: { startedAt: '2026-10-19T00:00:00Z', from: '2026-10-13T00:00:00Z', persistence: 'ok', totals, daily: [{ date: '2026-10-19', ...totals }], recent: [], models: [{ provider: 'gemini', model: 'gemini-2.5-flash', operation: 'generation', ...totals }] } };
}

test('shows USD amounts, partial coverage and unknown costs without pricing HTTP polls', async ({ page }) => {
  const rows: NonNullable<AdminOverview['costs']>['rows'] = [{ date: '2026-10-19', provider: 'fal', model: 'fal-ai/flux-2', usd: 12.50, requests: 5, basis: 'estimated', unit: 'generation' }, { date: '2026-10-19', provider: 'worldlabs', model: 'Marble', usd: 1.28, requests: 1, basis: 'estimated', unit: 'generation' }];
  const costs: NonNullable<AdminOverview['costs']> = { currency: 'USD', from: '2026-09-20T00:00:00Z', rows, ...costTotals(rows), providers: providers.map(provider => ({ provider: provider.id, ...costTotals(rows.filter(row => row.provider === provider.id)), note: provider.id === 'supabase' ? 'Plan charges are unallocated.' : 'Partial cost coverage.', pricingUrl: 'https://example.com/pricing' })), falBilling: { status: 'unavailable', note: 'Billing import unavailable.' } };
  const data = overview();
  data.usage.models.push(...(['generation', 'status'] as const).map(operation => ({ ...emptyUsage(), requests: operation === 'status' ? 100 : 1, provider: 'worldlabs' as const, model: 'Marble', operation })));
  await page.route('**/api/admin/overview?*', route => route.fulfill({ json: { ...data, costs } }));
  await page.goto('/admin');
  await expect(page.locator('.admin-kpi').filter({ hasText: 'Known API cost' })).toContainText('$13.78');
  await expect(page.locator('.admin-kpi').filter({ hasText: 'Avg. generation cost' })).toContainText('$2.30');
  const panel = page.locator('.admin-costs');
  await expect(panel.getByRole('row').filter({ hasText: 'fal.ai' })).toContainText('$12.50');
  await expect(panel.getByRole('row').filter({ hasText: 'Google Gemini' })).toContainText('Unavailable');
  await expect(panel.getByRole('row').filter({ hasText: 'Supabase' })).toContainText('Plan costs unallocated');
  await expect(page.locator('.admin-provider').filter({ hasText: 'fal.ai' })).toContainText('$12.50');
  const worldRows = page.locator('#api-usage tbody tr').filter({ hasText: 'Marble' });
  await expect(worldRows.filter({ hasNotText: 'Status check' })).toContainText('$1.28');
  await expect(worldRows.filter({ hasText: 'Status check' })).toContainText('In generation cost');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test.beforeEach(async ({ page }) => {
  await page.route('**/api/admin/overview?*', route => route.fulfill({ json: overview(Number(new URL(route.request().url()).searchParams.get('days'))) }));
  await page.route('**/api/admin/signups?*', route => {
    const params = new URL(route.request().url()).searchParams, pageNumber = Number(params.get('page'));
    const result: SignupPage = { data: [{ id: 'person', user_email: params.get('search') ? 'search@example.com' : `person${pageNumber}@example.com`, display_name: null, user_registered: '2026-10-19T10:00:00Z', verified_at: null, consent_version: 'demo-waitlist-submit-v4' }], total: params.get('search') ? 1 : 31, page: pageNumber, pageSize: 25, constraints: { readOnly: true }, nextActions: [] };
    return route.fulfill({ json: result });
  });
});
test('shows KPI cards, provider breakdown, period filtering and signup search/pagination', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.locator('.admin-kpi').filter({ hasText: 'Total signups' })).toContainText('31');
  await expect(page.locator('.admin-kpi').filter({ hasText: 'API requests' })).toContainText('120');
  await expect(page.locator('.admin-provider')).toHaveCount(6);
  await expect(page.getByText('gemini-2.5-flash', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Reporting period' }).selectOption('30');
  await expect(page.getByText('30 days', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Filter API provider' }).selectOption('fal');
  await expect(page.getByText('gemini-2.5-flash', { exact: true })).toHaveCount(0);
  await expect(page.getByText('person1@example.com')).toBeVisible();
  await page.getByRole('button', { name: 'Next signup page' }).click();
  await expect(page.getByText('person2@example.com')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search signup emails' }).fill('search@example.com');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('search@example.com', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous signup page' })).toBeDisabled();
});
test('defaults to a populated 30-day history and keeps unavailable sources distinct', async ({ page }) => {
  await page.route('**/api/admin/overview?*', route => {
    const days = Number(new URL(route.request().url()).searchParams.get('days'));
    return route.fulfill({ json: { ...overview(days), history: { importedAt: '2026-10-19T12:00:00Z', from: '2026-09-20T00:00:00Z', until: '2026-10-19T12:00:00Z', requests: 146, rows: [{ date: '2026-10-01', provider: 'fal', model: 'fal-ai/hunyuan-motion', requests: 85, source: 'provider' }, { date: '2026-10-02', provider: 'gemini', model: 'Gemini images', requests: 61, source: 'saved-jobs' }], daily: [{ date: '2026-10-01', requests: 85 }, { date: '2026-10-02', requests: 61 }], sources: [{ provider: 'fal', source: 'provider', note: 'Provider executions' }, { provider: 'gemini', source: 'saved-jobs', note: 'Minimum confirmed calls' }, { provider: 'supabase', source: 'unavailable', note: 'No historical logs' }] } } });
  });
  await page.goto('/admin');
  await expect(page.getByRole('combobox', { name: 'Reporting period' })).toHaveValue('30');
  const history = page.locator('.admin-history');
  await expect(history.getByRole('heading', { name: 'Historical generation requests' })).toBeVisible();
  await expect(history.locator('.admin-history-total')).toContainText('146');
  await expect(history.getByRole('row').filter({ hasText: 'fal.ai' })).toContainText('85');
  await expect(history.getByRole('row').filter({ hasText: 'Supabase' })).toContainText('—');
  await expect(page.locator('.admin-kpi').filter({ hasText: 'API requests' })).toContainText('120');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('keeps an unavailable waitlist distinct from an empty table and supports retry', async ({ page }) => {
  await page.route('**/api/admin/overview?*', route => route.fulfill({ json: { ...overview(), signups: { status: 'unavailable', message: 'Waitlist data is unavailable.' } } }));
  await page.route('**/api/admin/signups?*', route => route.fulfill({ status: 503, json: { error: { message: 'Waitlist data is unavailable.' } } }));
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Signups unavailable' })).toBeVisible();
  await expect(page.locator('.admin-kpi').filter({ hasText: 'Total signups' })).toContainText('—');
  await expect(page.getByText('No signups yet', { exact: true })).toHaveCount(0);
  await page.route('**/api/admin/signups?*', route => route.fulfill({ json: { data: [], total: 0, page: 1, pageSize: 25 } }));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No signups yet' })).toBeVisible();
});
test('unlocks protected endpoints without persisting the access token', async ({ page }) => {
  await page.route('**/api/admin/**', route => route.request().headers().authorization === 'Bearer test-owner-token' ? route.fulfill({ json: route.request().url().includes('overview') ? overview() : { data: [], total: 0, page: 1, pageSize: 25 } }) : route.fulfill({ status: 401, json: { error: { message: 'Enter access token.' } } }));
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admin access' })).toBeVisible();
  await page.getByLabel('Access token', { exact: true }).fill('test-owner-token');
  await page.getByRole('button', { name: 'Open dashboard' }).click();
  await expect(page.locator('.admin-provider')).toHaveCount(6);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('test-owner-token');
});
test('fits phone and desktop layouts and provides studio navigation', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.locator('.admin-provider')).toHaveCount(6);
  await page.screenshot({ path: 'test-results/admin-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results/admin-mobile.png', fullPage: true });
  await page.getByRole('link', { name: 'Workspace', exact: true }).click();
  await page.getByRole('link', { name: 'Admin dashboard', exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
});
