import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignup } from '../lib/waitlist.mjs';
import { createHandler } from '../api/waitlist.js';
import { createWaitlistClient, createSaveSignup } from '../lib/supabase.mjs';

const valid = { email: 'creator@example.com', consent: true, consentVersion: 'demo-waitlist-submit-v4', website: '' };
test('persists a private-ready record with normalized email and dated consent', async () => {
  const writes = [];
  const signup = createSignup({ save: async (...args) => writes.push(args), now: () => new Date('2026-10-13T12:00:00Z') });
  assert.equal((await signup({ ...valid, email: '  Creator@Example.com  ' })).status, 200);
  assert.deepEqual(writes[0][0], { email: valid.email, createdAt: '2026-10-13T12:00:00.000Z', consentVersion: 'demo-waitlist-submit-v4' });
});
test('retries and concurrent submissions keep only the original signup', async () => {
  const saved = new Map();
  const client = createWaitlistClient({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' }, {
    global: { fetch: async (url, options) => {
      assert.equal(new URL(url).pathname, '/rest/v1/users');
      assert.equal(new URL(url).searchParams.get('on_conflict'), 'user_email');
      assert.match(new Headers(options.headers).get('prefer'), /resolution=ignore-duplicates/);
      const row = JSON.parse(options.body);
      assert.deepEqual(Object.keys(row).sort(), ['consent_version', 'user_email', 'user_registered']);
      if (!saved.has(row.user_email)) saved.set(row.user_email, row);
      return new Response(null, { status: 201 });
    } },
  });
  const signup = createSignup({ save: createSaveSignup(() => client) });
  const results = await Promise.all([signup(valid), signup({ ...valid, email: 'CREATOR@example.com' }), signup(valid)]);
  assert.ok(results.every(result => result.status === 200));
  assert.equal(saved.size, 1);
});
test('validation, consent and bot rejection never write storage', async () => {
  let writes = 0;
  const signup = createSignup({ save: async () => { writes++; } });
  for (const input of [null, [], {}, { ...valid, consent: false }, { ...valid, consent: 'true' }, { ...valid, consentVersion: undefined }, { ...valid, consentVersion: 'demo-waitlist-submit-v2' }, { ...valid, consentVersion: 'demo-waitlist-checkbox-v3' }, { ...valid, website: 'spam' },
    ...['invalid', 'a@b', '.a@example.com', 'a..b@example.com', 'a.@example.com', 'a@-example.com', 'a@example-.com',
      'a@example.123', 'a@@example.com', 'a@example.com\r\nBcc:b@example.com',
      `${'a'.repeat(65)}@example.com`, `a@${'b'.repeat(64)}.com`].map(email => ({ ...valid, email }))]) {
    assert.equal((await signup(input)).status, 400, JSON.stringify(input));
  }
  assert.equal(writes, 0);
});

test('accepts custom domains and plus addressing without restricting email providers', async () => {
  const writes = [];
  const signup = createSignup({ save: async record => writes.push(record) });
  for (const email of ['Creator+Demo@My-Studio.CA', 'creator@video.custom.studio']) {
    assert.equal((await signup({ ...valid, email })).status, 200);
  }
  assert.deepEqual(writes.map(record => record.email), ['creator+demo@my-studio.ca', 'creator@video.custom.studio']);
});
test('unconfigured or failing storage cannot report success or expose provider details', async () => {
  const signup = createSignup({ save: createSaveSignup(() => { throw new Error('secret token provider detail'); }) });
  const result = await signup(valid);
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
  assert.ok(!JSON.stringify(result).includes('secret'));
});

test('public keys and missing configuration fail closed', async () => {
  for (const env of [{}, { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_publishable_test' }]) {
    const signup = createSignup({ save: createSaveSignup(() => createWaitlistClient(env)) });
    assert.equal((await signup(valid)).status, 503);
  }
});

test('database errors cannot become successful signups or expose provider details', async () => {
  const client = createWaitlistClient({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' }, {
    global: { fetch: async () => new Response(JSON.stringify({ message: 'secret provider detail', code: '42501' }), { status: 403, headers: { 'Content-Type': 'application/json' } }) },
  });
  const result = await createSignup({ save: createSaveSignup(() => client) })(valid);
  assert.equal(result.status, 503);
  assert.ok(!JSON.stringify(result).includes('secret'));
});

function response() {
  return { headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
}
test('endpoint permits only same-origin JSON POST with bounded valid input', async () => {
  let calls = 0;
  const handler = createHandler(async () => { calls++; return { status: 200, body: { ok: true } }; });
  const req = { method: 'POST', headers: { host: 'immersift.example', origin: 'https://immersift.example', 'content-type': 'application/json' }, body: valid };
  for (const [change, code] of [
    [{ method: 'GET' }, 405],
    [{ headers: { ...req.headers, origin: 'https://another.example' } }, 403],
    [{ headers: { ...req.headers, origin: 'null' } }, 403],
    [{ headers: { ...req.headers, 'content-type': 'text/plain' } }, 415],
    [{ body: '{broken' }, 400], [{ body: 'x'.repeat(2049) }, 400], [{ body: undefined }, 400],
  ]) {
    const res = response(); await handler({ ...req, ...change }, res); assert.equal(res.statusCode, code); assert.equal(res.headers['Cache-Control'], 'no-store');
  }
  assert.equal(calls, 0);
  const res = response(); await handler(req, res); assert.equal(res.statusCode, 200); assert.equal(calls, 1);
  const jsonRes = response(); await handler({ ...req, body: JSON.stringify(valid) }, jsonRes); assert.equal(jsonRes.statusCode, 200);
});
