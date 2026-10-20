import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApiOperation, ApiProvider, CostRow, UsageEvent, UsageModel, UsageSnapshot, UsageTotals } from '../src/core/admin';
import { AppError, FileStore } from './storage';
import { geminiCost } from './apiPricing';

const context = new AsyncLocalStorage<ApiUsageStore>();
const jsonUsage = new WeakMap<Response, { usage: ApiUsageStore; descriptor: Descriptor }>();
export const emptyUsage = (): UsageTotals => ({ requests: 0, failures: 0, durationMs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, tokenReports: 0, estimatedCostUsd: 0, pricedTokenReports: 0 });
type Descriptor = { provider: ApiProvider; model: string; operation: ApiOperation };
type Tokens = { input: number; output: number; total: number; estimatedCostUsd?: number };
type UsageState = { version: 1; startedAt: string; days: { date: string; models: UsageModel[] }[]; recent: UsageEvent[] };

export function geminiTokens(metadata: unknown, live = false, model?: string): Tokens | undefined {
  if (!metadata || typeof metadata !== 'object') return;
  const values = metadata as Record<string, unknown>;
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (!valid(values.totalTokenCount)) return;
  const output = values[live ? 'responseTokenCount' : 'candidatesTokenCount'];
  const cost = model ? geminiCost(model, metadata, live) : undefined;
  return { input: valid(values.promptTokenCount) ? values.promptTokenCount : 0, output: valid(output) ? output : 0, total: values.totalTokenCount, ...(cost === undefined ? {} : { estimatedCostUsd: cost }) };
}

export function periodStart(days: number, now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1)).toISOString();
}
function add(target: UsageTotals, source: UsageTotals) {
  for (const key of Object.keys(emptyUsage()) as (keyof UsageTotals)[]) target[key] = (target[key] ?? 0) + (source[key] ?? 0);
}

/** Aggregate metadata only: never persist URLs, credentials, prompts or response bodies. */
export class ApiUsageStore {
  private state!: UsageState;
  private persistence: 'ok' | 'degraded' = 'ok';
  constructor(private store: FileStore, private now = () => new Date()) {}
  async init() {
    try { this.state = await this.store.get<UsageState>('api-usage', 'summary'); }
    catch (error) {
      if (!(error instanceof AppError && error.status === 404)) throw error;
      this.state = { version: 1, startedAt: this.now().toISOString(), days: [], recent: [] };
      await this.store.put('api-usage', 'summary', this.state);
    }
  }
  run<T>(action: () => T): T { return context.run(this, action); }
  get storage() { return this.store; }
  record(descriptor: Descriptor, status: number, durationMs: number, tokens?: Tokens) {
    const duration = Math.max(0, Math.round(durationMs));
    return this.accumulate(descriptor, { requests: 1, failures: status < 200 || status >= 400 ? 1 : 0, durationMs: duration, inputTokens: tokens?.input ?? 0, outputTokens: tokens?.output ?? 0, totalTokens: tokens?.total ?? 0, tokenReports: tokens ? 1 : 0 }, { ...descriptor, at: this.now().toISOString(), status, durationMs: duration });
  }
  recordTokens(descriptor: Descriptor, tokens: Tokens) {
    return this.accumulate(descriptor, { ...emptyUsage(), inputTokens: tokens.input, outputTokens: tokens.output, totalTokens: tokens.total, tokenReports: 1, estimatedCostUsd: tokens.estimatedCostUsd ?? 0, pricedTokenReports: tokens.estimatedCostUsd === undefined ? 0 : 1 });
  }
  private async accumulate(descriptor: Descriptor, delta: UsageTotals, event?: UsageEvent) {
    const at = this.now().toISOString(), date = at.slice(0, 10);
    this.state.days = this.state.days.filter(day => day.date >= periodStart(90, this.now()).slice(0, 10));
    let day = this.state.days.find(day => day.date === date);
    if (!day) { day = { date, models: [] }; this.state.days.push(day); }
    let model = day.models.find(model => model.provider === descriptor.provider && model.model === descriptor.model && model.operation === descriptor.operation);
    if (!model) { model = { ...descriptor, ...emptyUsage() }; day.models.push(model); }
    add(model, delta);
    if (event) this.state.recent.unshift(event);
    this.state.recent = this.state.recent.slice(0, 50);
    try { await this.store.put('api-usage', 'summary', this.state); this.persistence = 'ok'; }
    catch { this.persistence = 'degraded'; } // Telemetry must not fail or repeat a paid request.
  }
  costRows(days: number): CostRow[] {
    const from = periodStart(days, this.now()).slice(0, 10);
    return this.state.days.filter(day => day.date >= from).flatMap(day => day.models.filter(model => (model.pricedTokenReports ?? 0) > 0).map(model => ({ date: day.date, provider: model.provider, model: model.model, usd: model.estimatedCostUsd ?? 0, requests: model.pricedTokenReports!, basis: 'estimated' as const, unit: 'token-report' as const })));
  }
  snapshot(days: number): UsageSnapshot {
    const from = periodStart(days, this.now()), models = new Map<string, UsageModel>(), totals = emptyUsage();
    const daily = Array.from({ length: days }, (_, index) => ({ date: periodStart(days - index, this.now()).slice(0, 10), ...emptyUsage() }));
    for (const day of this.state.days.filter(day => day.date >= from.slice(0, 10))) {
      for (const model of day.models) {
        const key = `${model.provider}:${model.model}:${model.operation}`;
        if (!models.has(key)) models.set(key, { provider: model.provider, model: model.model, operation: model.operation, ...emptyUsage() });
        add(models.get(key)!, model); add(totals, model);
        const bucket = daily.find(bucket => bucket.date === day.date);
        if (bucket) add(bucket, model);
      }
    }
    return { startedAt: this.state.startedAt, from, persistence: this.persistence, totals, daily, models: [...models.values()].sort((a, b) => b.requests - a.requests), recent: this.state.recent.filter(event => event.at >= from) };
  }
}

export function describeApiRequest(input: string | URL | Request, method = 'GET'): Descriptor | undefined {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const host = url.hostname, route = url.pathname;
  if (host === 'generativelanguage.googleapis.com') return { provider: 'gemini', model: decodeURIComponent(route.match(/\/models\/([^/:]+)/)?.[1] ?? 'Gemini'), operation: 'generation' };
  if (host === 'fal.run' || host.endsWith('.fal.run')) return { provider: 'fal', model: route.slice(1).split('/requests/')[0].slice(0, 160) || 'fal inference', operation: method === 'POST' ? 'generation' : 'status' };
  if (host === 'fal.ai' || host.endsWith('.fal.ai') || host === 'fal.media' || host.endsWith('.fal.media')) return { provider: 'fal', model: 'Asset storage', operation: 'transfer' };
  if (host === 'api.worldlabs.ai') return { provider: 'worldlabs', model: 'Marble', operation: route.includes('generate') || route.includes(':export') ? 'generation' : route.includes('operations') ? 'status' : method === 'POST' ? 'transfer' : 'read' };
  if (host === 'api.stability.ai') return { provider: 'stability', model: 'Stable Fast 3D', operation: 'generation' };
  if (host === 'openapi.tripo3d.ai') return { provider: 'tripo', model: 'Character mesh optimization', operation: method === 'POST' ? 'generation' : 'status' };
  if (host.endsWith('.supabase.co') || host.endsWith('.supabase.in')) return { provider: 'supabase', model: 'Waitlist database', operation: 'read' };
}

/** Shared fetch for provider HTTP and the fal SDK, preserving existing retry/timeout behavior. */
export async function trackedFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1], attribution?: Descriptor): Promise<Response> {
  const usage = context.getStore();
  const descriptor = usage ? attribution ?? describeApiRequest(input, init?.method ?? (input instanceof Request ? input.method : 'GET')) : undefined;
  if (!usage || !descriptor) return fetch(input, init);
  const started = performance.now();
  let response: Response;
  try { response = await fetch(input, init); }
  catch (error) { await usage.record(descriptor, 0, performance.now() - started); throw error; }
  if (descriptor.provider === 'gemini' && descriptor.operation === 'generation' && response.ok) {
    jsonUsage.set(response, { usage, descriptor });
  }
  await usage.record(descriptor, response.status, performance.now() - started);
  return response;
}

/** Parse generated images/text once; a cloned image JSON would duplicate its large base64 payload. */
export async function providerJson(response: Response) {
  const body = await response.json();
  await recordProviderTokens(response, body);
  return body;
}

export async function recordProviderTokens(response: Response, body: unknown) {
  const tracking = jsonUsage.get(response); jsonUsage.delete(response);
  const tokens = geminiTokens(body && typeof body === 'object' ? (body as Record<string, unknown>).usageMetadata : undefined, false, tracking?.descriptor.model);
  if (tracking && tokens) await tracking.usage.recordTokens(tracking.descriptor, tokens);
}

/** SDK-owned storage URLs can use shared CDNs; retain attribution without persisting the URL. */
export const falFetch: typeof fetch = (input, init) => trackedFetch(input, init, describeApiRequest(input, init?.method ?? 'GET') ?? { provider: 'fal', model: 'Asset storage', operation: 'transfer' });
