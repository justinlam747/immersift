import { z } from 'zod';
import type { ApiProvider, HistoryRow, UsageHistory } from '../src/core/admin';
import { FileStore, AppError } from './storage';
import { periodStart } from './apiUsage';
import { CHARACTER_MODELS } from './characterProvider';
import { CHARACTER_PIPELINE, LEGACY_FAL_CHARACTER_PIPELINE } from '../src/core/characterGeneration';

type Job = { id?: string; createdAt?: string; submittedAt?: string; model?: string; provider?: string; imageProvider?: string; stage?: string; pipeline?: string; requestId?: string; operationId?: string; taskIds?: Record<string, string>; assetId?: string; assetIds?: string[]; paired?: boolean; imagePairs?: Record<string, string>; sourceAssetId?: string; modelAssetId?: string; animation?: unknown };
type StoredHistory = Pick<UsageHistory, 'importedAt' | 'from' | 'until' | 'rows' | 'sources'> & { version: 1 };
const collections = ['jobs', 'image-jobs', 'motion-jobs', 'object-jobs', 'character-jobs', 'environments', 'environment-mesh-jobs'] as const;
const providerIds: ApiProvider[] = ['gemini', 'fal', 'worldlabs', 'stability', 'tripo', 'supabase'];

/** Only completed outputs or acknowledged provider IDs establish a past request. */
export async function savedJobHistory(store: FileStore, from: string, until: string): Promise<{ rows: HistoryRow[]; falModels: string[] }> {
  const all = await Promise.all(collections.map(async collection => ({ collection, jobs: await store.list<Job>(collection) })));
  const rows: HistoryRow[] = [], seen = new Set<string>();
  const models = new Set(['fal-ai/flux-2', 'fal-ai/flux-2/edit', 'fal-ai/hunyuan-motion', ...Object.values(CHARACTER_MODELS)]);
  const add = (provider: ApiProvider, model: string, job: Job, requests = 1, identity = job.id) => {
    const at = job.submittedAt || job.createdAt;
    if (!at || !Number.isFinite(Date.parse(at)) || Date.parse(at) < Date.parse(from) || Date.parse(at) >= Date.parse(until) || requests <= 0) return;
    const key = `${provider}:${model}:${identity}`;
    if (seen.has(key)) return; seen.add(key);
    rows.push({ date: new Date(at).toISOString().slice(0, 10), provider, model, requests, source: 'saved-jobs' });
  };
  for (const { collection, jobs } of all) for (const job of jobs) {
    if (collection === 'jobs') {
      if (job.model && /^[\w./-]{1,160}$/.test(job.model)) models.add(job.model);
      if (job.requestId) add('fal', job.model || 'Video generation (model not saved)', job, 1, job.requestId);
    } else if (collection === 'image-jobs') {
      const count = job.assetIds?.length || (job.assetId ? 1 : 0);
      if (job.provider === 'flux' && job.paired) {
        // Matched last frames use Gemini even when the first frame uses Flux.
        add('fal', 'Flux images (variant not saved)', job, count ? 1 : 0);
        add('gemini', 'Gemini images (model not saved)', job, Object.keys(job.imagePairs ?? {}).length);
      } else add(job.provider === 'flux' ? 'fal' : 'gemini', job.provider === 'flux' ? 'Flux images (variant not saved)' : 'Gemini images (model not saved)', job, count);
    } else if (collection === 'motion-jobs' && job.animation) add('fal', job.model || 'fal-ai/hunyuan-motion', job);
    else if (collection === 'object-jobs') {
      if (job.stage === 'concept' && job.sourceAssetId) add(job.imageProvider === 'flux' ? 'fal' : 'gemini', job.imageProvider === 'flux' ? 'Flux images (variant not saved)' : 'Gemini images (model not saved)', job);
      if (job.stage === 'mesh' && job.modelAssetId) add('stability', 'Stable Fast 3D', job);
    } else if (collection === 'character-jobs' && (job.pipeline === CHARACTER_PIPELINE || job.pipeline === LEGACY_FAL_CHARACTER_PIPELINE)) {
      for (const stage of ['generate', 'optimize', 'rig'] as const) if (job.taskIds?.[stage]) add(stage === 'optimize' ? 'tripo' : 'fal', stage === 'optimize' ? 'Character mesh optimization' : CHARACTER_MODELS[stage], job, 1, job.taskIds[stage]);
    } else if ((collection === 'environments' || collection === 'environment-mesh-jobs') && job.operationId) add('worldlabs', collection === 'environments' ? 'Marble generation' : 'Marble mesh export', job, 1, job.operationId);
  }
  return { rows, falModels: [...models] };
}

const falPage = z.object({
  time_series: z.array(z.object({ bucket: z.string().datetime({ offset: true }), results: z.array(z.object({ endpoint_id: z.string().min(1).max(160), request_count: z.number().int().nonnegative() })) })),
  has_more: z.boolean(), next_cursor: z.string().nullable(),
});

/** fal reports generation executions, not queue polls, downloads or this dashboard's fetches. */
export async function falRequestHistory(key: string, models: string[], from: string, until: string, fetcher: typeof fetch = fetch): Promise<HistoryRow[]> {
  const rows: HistoryRow[] = [], cursors = new Set<string>();
  if (!models.length || models.length > 50) throw new Error('Choose between 1 and 50 fal model endpoints.');
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const url = new URL('https://api.fal.ai/v1/models/analytics');
    for (const [name, value] of Object.entries({ start: from, end: until, endpoint_id: models.join(','), expand: 'time_series,request_count', timeframe: 'day', timezone: 'UTC', bound_to_timeframe: 'false', limit: '100', ...(cursor ? { cursor } : {}) })) url.searchParams.set(name, value);
    const response = await fetcher(url, { headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`fal history returned HTTP ${response.status}. Check models:metrics:read permission.`); }
    const data = falPage.parse(await response.json());
    for (const bucket of data.time_series) for (const result of bucket.results) {
      const date = new Date(bucket.bucket).toISOString().slice(0, 10);
      if (date >= from.slice(0, 10) && date <= until.slice(0, 10) && models.includes(result.endpoint_id) && result.request_count) rows.push({ date, provider: 'fal', model: result.endpoint_id, requests: result.request_count, source: 'provider' });
    }
    if (!data.has_more) return rows;
    if (!data.next_cursor || cursors.has(data.next_cursor)) throw new Error('fal history pagination did not complete.');
    cursor = data.next_cursor; cursors.add(cursor);
  }
  throw new Error('fal history exceeded the page limit.');
}

export async function backfillUsageHistory(store: FileStore, options: { now?: Date; falKey?: string; fetcher?: typeof fetch } = {}) {
  const now = options.now ?? new Date(), from = periodStart(30, now), until = now.toISOString();
  const local = await savedJobHistory(store, from, until);
  let rows = local.rows, falNote = 'Saved job confirmations only; request totals are a minimum.';
  let falSource: 'provider' | 'saved-jobs' = 'saved-jobs';
  if (options.falKey) {
    try {
      const remote = await falRequestHistory(options.falKey, local.falModels, from, until, options.fetcher);
      rows = [...rows.filter(row => row.provider !== 'fal'), ...remote]; falSource = 'provider';
      falNote = 'Provider-reported executions for studio model endpoints in this fal workspace; excludes queue polls and transfers.';
    } catch { falNote = 'Provider analytics unavailable; showing saved job confirmations only. Check fal metrics permissions and retry the backfill.'; }
  }
  const aggregated = new Map<string, HistoryRow>();
  for (const row of rows) {
    const key = `${row.date}:${row.provider}:${row.model}`;
    if (!aggregated.has(key)) aggregated.set(key, { ...row, requests: 0 });
    aggregated.get(key)!.requests += row.requests;
  }
  const history: StoredHistory = { version: 1, importedAt: until, from, until, rows: [...aggregated.values()].sort((a, b) => a.date.localeCompare(b.date)), sources: providerIds.map(provider => ({
    provider,
    source: provider === 'fal' && falSource === 'provider' ? 'provider' : rows.some(row => row.provider === provider) ? 'saved-jobs' : 'unavailable',
    note: provider === 'fal' ? falNote : provider === 'gemini' ? 'Minimum confirmed image calls from saved jobs. Historical model IDs, Director, voice, token counts, retries and failures were not saved.' : provider === 'supabase' ? 'Older HTTP request logs are not available from local signup records.' : rows.some(row => row.provider === provider) ? 'Saved provider acknowledgments or completed jobs only; counts are a minimum. Stage dates use the parent job date.' : 'No confirmed historical submissions in the saved jobs; this does not establish zero API usage.',
  })) };
  // A separate replaceable snapshot makes reruns idempotent and preserves all measured telemetry.
  await store.put('api-usage', 'history', history);
  return { ...history, falModels: local.falModels };
}

export async function usageHistory(store: FileStore, days: number, now = new Date()): Promise<UsageHistory | undefined> {
  let saved: StoredHistory;
  try { saved = await store.get<StoredHistory>('api-usage', 'history'); }
  catch (error) { if (error instanceof AppError && error.status === 404) return; throw error; }
  const from = periodStart(days, now), rows = saved.rows.filter(row => row.date >= from.slice(0, 10) && row.date <= now.toISOString().slice(0, 10));
  return { ...saved, from: saved.from > from ? saved.from : from, rows, requests: rows.reduce((n, row) => n + row.requests, 0), daily: Array.from({ length: days }, (_, index) => { const date = periodStart(days - index, now).slice(0, 10); return { date, requests: rows.filter(row => row.date === date).reduce((n, row) => n + row.requests, 0) }; }) };
}
