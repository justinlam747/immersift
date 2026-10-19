import type { SupabaseClient, SupabaseClientOptions } from '@supabase/supabase-js';

export const WAITLIST_TABLE: 'users';
export function createWaitlistClient(env?: Record<string, string | undefined>, options?: SupabaseClientOptions<'public'>): SupabaseClient;
export function createSaveSignup(getClient?: () => SupabaseClient): (record: { email: string; createdAt: string; consentVersion: string }) => Promise<void>;
