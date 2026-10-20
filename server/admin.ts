import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse } from 'dotenv';
import { createWaitlistClient, WAITLIST_TABLE } from '../landing-page/lib/supabase.mjs';
import type { Express, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { AdminOverview, AdminProvider, SignupPage, SignupSummary } from '../src/core/admin';
import { ApiUsageStore, periodStart, trackedFetch } from './apiUsage';
import { usageHistory } from './usageHistory';
import { usageCosts } from './usageCosts';

export interface AdminWaitlist {
  summary(from: string): Promise<SignupSummary>;
  list(page: number, search: string): Promise<SignupPage>;
}
const constraints = { readOnly: true } as const;
const storageMessage = 'Waitlist data is unavailable. Check the server’s Supabase configuration and table permissions, then refresh.';

/** Reuse the landing site's server-only configuration without loading other landing settings. */
export async function createAdminWaitlist(env = process.env): Promise<{ waitlist: AdminWaitlist; configured: boolean }> {
  let local: Record<string, string> = {};
  try { local = parse(await readFile(new URL('../landing-page/.env.local', import.meta.url))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const url = env.SUPABASE_URL || local.SUPABASE_URL, key = env.SUPABASE_SECRET_KEY || local.SUPABASE_SECRET_KEY;
  let client: ReturnType<typeof createWaitlistClient> | undefined;
  try { client = createWaitlistClient({ SUPABASE_URL: url, SUPABASE_SECRET_KEY: key }, { global: { fetch: trackedFetch } }); }
  catch { /* Missing or invalid server credentials leave the waitlist unavailable. */ }
  const count = async (filter?: 'period' | 'verified', from?: string) => {
    if (!client) throw new Error(storageMessage);
    // Construct independent HEAD queries so counts never depend on table pagination.
    let query = client.from(WAITLIST_TABLE).select('id', { count: 'exact', head: true });
    if (filter === 'period') query = query.gte('user_registered', from!);
    if (filter === 'verified') query = query.not('verified_at', 'is', null);
    const result = await query.abortSignal(AbortSignal.timeout(10000));
    if (result.error || result.count === null) throw new Error(storageMessage);
    return result.count;
  };
  return { configured: !!client, waitlist: {
    async summary(from) {
      try {
        const [total, inPeriod, verified] = await Promise.all([
          count(), count('period', from), count('verified'),
        ]);
        return { status: 'ok', total, inPeriod, verified };
      } catch { return { status: 'unavailable', message: storageMessage }; }
    },
    async list(page, search) {
      if (!client) throw new Error(storageMessage);
      const pageSize = 25;
      let query = client.from(WAITLIST_TABLE).select('id,user_email,display_name,user_registered,verified_at,consent_version', { count: 'exact' });
      if (search) query = query.ilike('user_email', `%${search.replace(/[\\%_]/g, '\\$&')}%`);
      const result = await query.order('user_registered', { ascending: false }).order('id', { ascending: false }).range((page - 1) * pageSize, page * pageSize - 1).abortSignal(AbortSignal.timeout(10000));
      if (result.error || result.count === null) throw new Error(storageMessage);
      return { data: result.data ?? [], total: result.count, page, pageSize, constraints, nextActions: ['search', 'paginate', 'refresh'] };
    },
  } };
}

export function adminProviders(supabaseConfigured: boolean, env = process.env): AdminProvider[] {
  return [
    { id: 'gemini', name: 'Google Gemini', description: 'Director, scene analysis, prompt refinement, images & live voice', configured: !!env.GEMINI_API_KEY, consoleUrl: 'https://aistudio.google.com/usage' },
    { id: 'fal', name: 'fal.ai', description: 'Seedance video, Flux images, Hunyuan motion, Tripo & Meshy characters', configured: !!env.FAL_KEY, consoleUrl: 'https://fal.ai/dashboard/usage' },
    { id: 'worldlabs', name: 'World Labs', description: 'Marble environments, mesh extraction & asset uploads', configured: !!env.WORLDLABS_API_KEY, consoleUrl: 'https://platform.worldlabs.ai/' },
    { id: 'stability', name: 'Stability AI', description: 'Stable Fast 3D object generation', configured: !!env.STABILITY_API_KEY, consoleUrl: 'https://platform.stability.ai/account/credits' },
    { id: 'tripo', name: 'Tripo', description: 'Direct character mesh optimization between fal generation & rigging', configured: !!env.TRIPO_API_KEY, consoleUrl: 'https://platform.tripo3d.ai/' },
    { id: 'supabase', name: 'Supabase', description: 'Private waitlist database · dashboard reads on this server', configured: supabaseConfigured, consoleUrl: 'https://supabase.com/dashboard' },
  ];
}

export function attachAdmin(app: Express, usage: ApiUsageStore, waitlist: AdminWaitlist, providers: AdminProvider[], token = process.env.ADMIN_TOKEN) {
  const fail = (res: Response, status: number, code: string, reason: string, remediation: string) => res.status(status).json({ error: { code, message: reason, reason, remediation }, constraints, nextActions: ['retry'] });
  app.use('/api/admin', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization');
    const address = req.socket.remoteAddress;
    if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(req.hostname) || !address || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address) || req.get('sec-fetch-site') === 'cross-site') {
      return fail(res, 403, 'ADMIN_LOCAL_ONLY', 'Admin access is limited to this computer.', 'Open the dashboard through localhost.');
    }
    if (token) {
      const supplied = req.get('authorization') ?? '';
      const digest = (value: string) => createHash('sha256').update(value).digest();
      if (!timingSafeEqual(digest(supplied), digest(`Bearer ${token}`))) return fail(res, 401, 'ADMIN_AUTH_REQUIRED', 'Enter the admin access token.', 'Use the ADMIN_TOKEN configured on the server.');
    }
    next();
  });
  app.get('/api/admin/overview', async (req, res) => {
    const input = z.object({ days: z.enum(['1', '7', '30']).default('7') }).strict().safeParse(req.query);
    if (!input.success) return fail(res, 400, 'INVALID_ADMIN_QUERY', 'Choose Today, 7 days or 30 days.', 'Use days=1, 7 or 30.');
    const days = Number(input.data.days);
    const [signups, history, costs] = await Promise.all([waitlist.summary(periodStart(days)), usageHistory(usage.storage, days), usageCosts(usage, days)]);
    const body: AdminOverview = { generatedAt: new Date().toISOString(), days, signups, history, costs, providers, usage: usage.snapshot(days), constraints, nextActions: ['refresh', 'list_signups'] };
    res.json(body);
  });
  app.get('/api/admin/signups', async (req, res) => {
    const input = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), search: z.string().trim().max(254).default('') }).strict().safeParse(req.query);
    if (!input.success) return fail(res, 400, 'INVALID_ADMIN_QUERY', 'The search or page number is invalid.', 'Use a positive page and an email search of at most 254 characters.');
    try { res.json(await waitlist.list(input.data.page, input.data.search)); }
    catch { fail(res, 503, 'WAITLIST_UNAVAILABLE', storageMessage, 'Check Supabase credentials and SELECT privileges on public.users.'); }
  });
}
