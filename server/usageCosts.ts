import { z } from 'zod';
import type { ApiProvider, CostRow, CostTotals, UsageCosts } from '../src/core/admin';
import { environmentCost } from '../src/core/environment';
import { ApiUsageStore, periodStart } from './apiUsage';
import { GEMINI_PRICING_URL, PRICING_CHECKED_AT, STABLE_FAST_3D_USD } from './apiPricing';
import { AppError, FileStore } from './storage';

type CostJob = {
  id: string; createdAt: string; submittedAt?: string; status: string; requestId?: string; operationId?: string;
  model?: string; stage?: string; modelAssetId?: string; quality?: 'draft' | 'standard';
  sourceAssetId?: string; sourceAssetIds?: string[]; monitor?: { model?: string };
  costEstimate?: { currency: string; totalUsd: number };
};
type Billing = UsageCosts['falBilling'] & { rows: CostRow[]; models?: string[] };
async function optional<T>(store: FileStore, id: string): Promise<T | undefined> {
  try { return await store.get<T>('api-usage', id); }
  catch (error) { if (error instanceof AppError && error.status === 404) return; throw error; }
}
const money = z.number().finite().nonnegative();
const billingPage = z.object({
  billing_events: z.array(z.object({ request_id: z.string().min(1), endpoint_id: z.string().min(1).max(160), timestamp: z.string().datetime({ offset: true }), cost_total: money })),
  has_more: z.boolean(), next_cursor: z.string().nullable(),
});

/** Net billed amounts, not fal's default estimated usage endpoint. */
export async function falBillingHistory(key: string, models: string[], from: string, until: string, fetcher: typeof fetch = fetch): Promise<CostRow[]> {
  if (!models.length || models.length > 50) throw new Error('Choose between 1 and 50 fal model endpoints.');
  const rows: CostRow[] = [], cursors = new Set<string>(), seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const url = new URL('https://api.fal.ai/v1/models/billing-events');
    for (const [name, value] of Object.entries({ start: from, end: until, endpoint_id: models.join(','), source: 'billed', limit: '100', ...(cursor ? { cursor } : {}) })) url.searchParams.set(name, value);
    const response = await fetcher(url, { headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Billing unavailable.'); }
    const data = billingPage.parse(await response.json());
    for (const event of data.billing_events) {
      if (!models.includes(event.endpoint_id) || Date.parse(event.timestamp) < Date.parse(from) || Date.parse(event.timestamp) >= Date.parse(until)) continue;
      const id = `${event.endpoint_id}:${event.request_id}`;
      // Each billing event describes the request's net cost; repeated pages must not double-charge it.
      if (seen.has(id)) continue; seen.add(id);
      rows.push({ date: new Date(event.timestamp).toISOString().slice(0, 10), at: event.timestamp, provider: 'fal', model: event.endpoint_id, requests: 1, usd: event.cost_total, basis: 'billed', unit: 'generation' });
    }
    if (!data.has_more) return rows;
    if (!data.next_cursor || cursors.has(data.next_cursor)) throw new Error('Billing pagination did not complete.');
    cursor = data.next_cursor; cursors.add(cursor);
  }
  throw new Error('Billing history exceeded the page limit.');
}

export async function backfillUsageCosts(store: FileStore, models: string[], options: { now?: Date; falKey?: string; fetcher?: typeof fetch } = {}) {
  const now = options.now ?? new Date(), from = periodStart(30, now), until = now.toISOString();
  const previous = await optional<Billing>(store, 'billing');
  let billing: Billing;
  try {
    if (!options.falKey) throw new Error('No billing key.');
    const rows = await falBillingHistory(options.falKey, models, from, until, options.fetcher);
    billing = { status: 'ok', importedAt: until, from, until, rows, models, note: 'Account-wide net billed fal usage for the selected studio model endpoints, through the last import. May include other apps or API keys in the fal account.' };
  } catch {
    billing = { ...previous, rows: previous?.rows ?? [], status: 'unavailable', note: 'fal billing is unavailable. Configure a server-only FAL_BILLING_KEY with billing read permissions and rerun npm run admin:backfill. Saved video estimates are used outside any previously imported billing range.' };
  }
  await store.put('api-usage', 'billing', billing);
  return billing;
}

/** Completed saved jobs establish billable outputs, never every HTTP poll or download. */
async function savedCosts(store: FileStore, from: string, until: string): Promise<CostRow[]> {
  const collections = ['jobs', 'environments', 'object-jobs'] as const;
  const groups = await Promise.all(collections.map(async collection => ({ collection, jobs: await store.list<CostJob>(collection) })));
  const rows: CostRow[] = [], seen = new Set<string>();
  for (const { collection, jobs } of groups) for (const job of jobs) {
    const at = job.submittedAt || job.createdAt;
    if (job.status !== 'completed' || !at || !Number.isFinite(Date.parse(at)) || Date.parse(at) < Date.parse(from) || Date.parse(at) >= Date.parse(until)) continue;
    let provider: ApiProvider, model: string, usd: number, identity: string;
    if (collection === 'jobs' && job.requestId && job.costEstimate?.currency === 'USD' && money.safeParse(job.costEstimate.totalUsd).success) {
      provider = 'fal'; model = job.model || 'Video generation'; usd = job.costEstimate.totalUsd; identity = job.requestId;
    } else if (collection === 'environments' && job.operationId && ['draft', 'standard'].includes(job.quality ?? '')) {
      const cost = environmentCost(job.quality!, job.sourceAssetIds?.length || (job.sourceAssetId ? 1 : 0));
      // Do not price legacy/unknown model versions using today's model price.
      if (job.monitor?.model && job.monitor.model !== cost.model) continue;
      provider = 'worldlabs'; model = 'Marble'; usd = cost.usd; identity = job.operationId;
    } else if (collection === 'object-jobs' && job.stage === 'mesh' && job.modelAssetId) {
      provider = 'stability'; model = 'Stable Fast 3D'; usd = STABLE_FAST_3D_USD; identity = job.id;
    } else continue;
    const key = `${provider}:${identity}`;
    if (seen.has(key)) continue; seen.add(key);
    rows.push({ date: new Date(at).toISOString().slice(0, 10), at, provider, model, usd, requests: 1, basis: 'estimated', unit: 'generation' });
  }
  return rows;
}

export function costTotals(rows: CostRow[]): CostTotals {
  const sum = (values: CostRow[]) => values.length ? values.reduce((n, row) => n + row.usd, 0) : null;
  const generations = rows.filter(row => row.unit === 'generation'), pricedRequests = generations.reduce((n, row) => n + row.requests, 0);
  return { usd: sum(rows), billedUsd: sum(rows.filter(row => row.basis === 'billed')), estimatedUsd: sum(rows.filter(row => row.basis === 'estimated')), pricedRequests, tokenReports: rows.filter(row => row.unit === 'token-report').reduce((n, row) => n + row.requests, 0), averageGenerationUsd: pricedRequests ? sum(generations)! / pricedRequests : null };
}

export async function usageCosts(usage: ApiUsageStore, days: number, now = new Date()): Promise<UsageCosts> {
  const from = periodStart(days, now), until = now.toISOString();
  const [local, billing] = await Promise.all([savedCosts(usage.storage, from, until), optional<Billing>(usage.storage, 'billing')]);
  // Billing replaces local fal estimates across its entire imported interval, including $0 rows.
  const rows = [...local.filter(row => row.provider !== 'fal' || !billing?.models?.includes(row.model) || !billing.from || !billing.until || Date.parse(row.at!) < Date.parse(billing.from) || Date.parse(row.at!) >= Date.parse(billing.until)), ...usage.costRows(days), ...(billing?.rows ?? []).filter(row => row.date >= from.slice(0, 10) && row.date <= until.slice(0, 10))];
  const sources: { provider: ApiProvider; note: string; pricingUrl: string }[] = [
    { provider: 'gemini', pricingUrl: GEMINI_PRICING_URL, note: 'Standard paid-tier token estimates from new usage reports. Older image models and unreported/mixed tokens are unpriced. Free tier, grounding and invoice discounts are excluded.' },
    { provider: 'fal', pricingUrl: 'https://fal.ai/docs/platform-apis/v1/models/billing-events', note: billing?.note ?? 'Saved video quotes for completed jobs only. Import fal billing to cover other models and reconcile actual charges.' },
    { provider: 'worldlabs', pricingUrl: 'https://docs.worldlabs.ai/api/pricing', note: 'Completed world generation estimates from saved quality and reference counts. Mesh exports are unpriced because cached exports may be free.' },
    { provider: 'stability', pricingUrl: 'https://docs.stability.ai/pricing', note: `Completed Stable Fast 3D outputs at current list price, $0.10 each (checked ${PRICING_CHECKED_AT}). Older actual charges may differ.` },
    { provider: 'tripo', pricingUrl: 'https://docs.tripo3d.ai/get-started/pricing.html', note: 'Direct mesh optimization charges have not been imported. Tripo generation through fal belongs to fal costs.' },
    { provider: 'supabase', pricingUrl: 'https://supabase.com/pricing', note: 'Plan, compute and egress charges are unallocated. A dashboard database read has no fixed per-request price.' },
  ];
  return { currency: 'USD', from, rows, ...costTotals(rows), providers: sources.map(source => ({ ...source, ...costTotals(rows.filter(row => row.provider === source.provider)) })), falBilling: billing ? { status: billing.status, from: billing.from, until: billing.until, importedAt: billing.importedAt, note: billing.note } : { status: 'unavailable', note: 'No billing import yet.' } };
}
