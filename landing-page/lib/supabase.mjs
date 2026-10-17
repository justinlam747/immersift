import { createClient } from '@supabase/supabase-js';

export const WAITLIST_TABLE = 'users';

// Server-only: the static build copies public/ and never includes this module.
export function createWaitlistClient(env = process.env, options = {}) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Waitlist storage is not configured.');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Waitlist storage requires a secure project URL.');
  }
  let serviceRole = false;
  if (key.startsWith('eyJ')) {
    try { serviceRole = JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'service_role'; }
    catch { /* Invalid keys fail closed. */ }
  }
  if (!key.startsWith('sb_secret_') && !serviceRole) {
    throw new Error('Waitlist storage requires a server secret key.');
  }
  return createClient(url, key, {
    ...options,
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function createSaveSignup(getClient = createWaitlistClient) {
  return async record => {
    const { error } = await getClient().from(WAITLIST_TABLE).upsert({
      user_email: record.email,
      user_registered: record.createdAt,
      consent_version: record.consentVersion,
    }, { onConflict: 'user_email', ignoreDuplicates: true }).abortSignal(AbortSignal.timeout(10000));
    // Atomic conflict-ignore preserves the first signup, including concurrent retries.
    if (error) throw new Error('Waitlist storage could not confirm the signup.');
  };
}
