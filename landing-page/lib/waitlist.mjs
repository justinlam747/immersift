export const CONSENT_VERSION = 'demo-waitlist-submit-v4';

const error = (status, code, message) => ({ status, body: { ok: false, error: { code, message } } });

// The same action is used by the Vercel endpoint and focused storage tests.
export function createSignup({ save, now = () => new Date() }) {
  return async function signup(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return error(400, 'INVALID_INPUT', 'Please use the waitlist form to request a demo invitation.');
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
      return error(400, 'CONSENT_REQUIRED', 'Please use the waitlist form to request a demo invitation.');
    }
    if (input.consentVersion !== CONSENT_VERSION) {
      return error(400, 'CONSENT_OUTDATED', 'Please refresh the page and review the current consent wording.');
    }
    const record = { email, createdAt: now().toISOString(), consentVersion: CONSENT_VERSION };
    try {
      await save(record);
      return { status: 200, body: { ok: true } };
    } catch (cause) {
      return error(503, 'STORAGE_UNAVAILABLE', 'We couldn’t save your signup. Please try again in a moment.');
    }
  };
}
