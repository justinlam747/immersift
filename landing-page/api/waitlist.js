import { put, head } from '@vercel/blob';
import { createSignup } from '../lib/waitlist.mjs';

export function createSaveSignup(storage = { put, head }) {
  return async (pathname, record) => {
    try {
      await storage.put(pathname, JSON.stringify(record), {
        access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json',
      });
    } catch (cause) {
      // SDK errors do not expose a stable "already exists" error class.
      // Confirm the record after a failed create, including ambiguous retries.
      try { if ((await storage.head(pathname)).pathname === pathname) return; }
      catch { /* Missing/unreachable records must remain failures. */ }
      throw cause;
    }
  };
}

const signup = createSignup({ save: createSaveSignup() });

export function createHandler(action = signup) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const fail = (status, code, message) => res.status(status).json({ ok: false, error: { code, message } });
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return fail(405, 'METHOD_NOT_ALLOWED', 'Use the waitlist form to sign up.');
    }
    // Browsers supply Origin. Reject foreign origins rather than enabling CORS.
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin) {
      try {
        if (new URL(origin).host !== host) return fail(403, 'ORIGIN_REJECTED', 'Please sign up from this website.');
      } catch { return fail(403, 'ORIGIN_REJECTED', 'Please sign up from this website.'); }
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return fail(415, 'INVALID_CONTENT_TYPE', 'Please use the signup form.');
    }
    let input;
    try {
      const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!raw || Buffer.byteLength(raw) > 2048) return fail(400, 'INVALID_INPUT', 'Please check your signup details.');
      input = typeof req.body === 'string' ? JSON.parse(raw) : req.body;
    } catch { return fail(400, 'INVALID_INPUT', 'Please check your signup details.'); }
    const result = await action(input);
    return res.status(result.status).json(result.body);
  };
}

export default createHandler();
