export type ApiProvider = 'gemini' | 'fal' | 'worldlabs' | 'stability' | 'tripo' | 'supabase';
export type ApiOperation = 'generation' | 'status' | 'transfer' | 'read' | 'session';
export type UsageTotals = { requests: number; failures: number; durationMs: number; inputTokens: number; outputTokens: number; totalTokens: number; tokenReports: number; estimatedCostUsd?: number; pricedTokenReports?: number };
export type UsageModel = UsageTotals & { provider: ApiProvider; model: string; operation: ApiOperation };
export type UsageEvent = { at: string; provider: ApiProvider; model: string; operation: ApiOperation; status: number; durationMs: number };
export type UsageSnapshot = {
  startedAt: string; from: string; persistence: 'ok' | 'degraded';
  totals: UsageTotals; models: UsageModel[];
  daily: (UsageTotals & { date: string })[]; recent: UsageEvent[];
};
export type AdminProvider = { id: ApiProvider; name: string; description: string; configured: boolean; consoleUrl: string };
export type SignupSummary = { status: 'ok'; total: number; inPeriod: number; verified: number } | { status: 'unavailable'; message: string };
export type HistoryRow = { date: string; provider: ApiProvider; model: string; requests: number; source: 'provider' | 'saved-jobs' };
export type UsageHistory = {
  importedAt: string; from: string; until: string; requests: number;
  rows: HistoryRow[]; daily: { date: string; requests: number }[];
  sources: { provider: ApiProvider; source: 'provider' | 'saved-jobs' | 'unavailable'; note: string }[];
};
export type CostRow = { date: string; at?: string; provider: ApiProvider; model: string; usd: number; requests: number; basis: 'billed' | 'estimated'; unit: 'generation' | 'token-report' };
export type CostTotals = { usd: number | null; billedUsd: number | null; estimatedUsd: number | null; pricedRequests: number; tokenReports: number; averageGenerationUsd: number | null };
export type UsageCosts = CostTotals & {
  currency: 'USD'; from: string; rows: CostRow[];
  providers: (CostTotals & { provider: ApiProvider; note: string; pricingUrl: string })[];
  falBilling: { status: 'ok' | 'unavailable'; importedAt?: string; from?: string; until?: string; note: string };
};
export type AdminOverview = { generatedAt: string; days: number; usage: UsageSnapshot; history?: UsageHistory; costs?: UsageCosts; providers: AdminProvider[]; signups: SignupSummary; constraints: { readOnly: true }; nextActions: string[] };
export type SignupRow = { id: string; user_email: string; display_name: string | null; user_registered: string; verified_at: string | null; consent_version: string };
export type SignupPage = { data: SignupRow[]; total: number; page: number; pageSize: number; constraints: { readOnly: true }; nextActions: string[] };
