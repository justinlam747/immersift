import { createHash } from 'node:crypto';

export const WAITLIST_PREFIX = 'waitlist/';
export const CONSENT_VERSION = 'demo-waitlist-submit-v2';

const error = (status, code, message) => ({ status, body: { ok: false, error: { code, message } } });

// The same action is used by the Vercel endpoint and focused storage tests.
export function createSignup({ save, now = () => new Date() }) {
  return async function signup(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return error(400, 'INVALID_INPUT', 'Please enter your email and agree to receive a demo invitation.');
    }
    if (typeof input.website === 'string' && input.website.trim()) {
      return error(400, 'INVALID_INPUT', 'Please refresh the page and try again.');
    }
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const localPart = email.split('@')[0];
    if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email)
      || localPart.length > 64 || localPart.startsWith('.')
      || localPart.endsWith('.') || localPart.includes('..')) {
      return error(400, 'INVALID_EMAIL', 'Enter a valid email address.');
    }
    if (input.consent !== true) {
      return error(400, 'CONSENT_REQUIRED', 'Please agree to receive your demo invitation.');
    }
    const id = createHash('sha256').update(email).digest('hex');
    const record = { email, createdAt: now().toISOString(), consentVersion: CONSENT_VERSION, source: 'immersift-landing' };
    try {
      // A deterministic path and create-only write preserve the first signup,
      // including when requests race or a visitor retries after a timeout.
      await save(`${WAITLIST_PREFIX}${id}.json`, record);
      return { status: 200, body: { ok: true } };
    } catch (cause) {
      return error(503, 'STORAGE_UNAVAILABLE', 'We couldn’t save your signup. Please try again in a moment.');
    }
  };
}
