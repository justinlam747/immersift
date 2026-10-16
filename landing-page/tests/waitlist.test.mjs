import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignup } from '../lib/waitlist.mjs';
import { createHandler, createSaveSignup } from '../api/waitlist.js';

const valid = { email: 'creator@example.com', consent: true, website: '' };
test('persists a private-ready record with normalized email and dated consent', async () => {
  const writes = [];
  const signup = createSignup({ save: async (...args) => writes.push(args), now: () => new Date('2026-10-13T12:00:00Z') });
  assert.equal((await signup({ ...valid, email: '  Creator@Example.com  ' })).status, 200);
  assert.match(writes[0][0], /^waitlist\/[a-f0-9]{64}\.json$/);
  assert.deepEqual(writes[0][1], { email: valid.email, createdAt: '2026-10-13T12:00:00.000Z', consentVersion: 'demo-waitlist-submit-v2', source: 'immersift-landing' });
});
test('retries and concurrent submissions keep only the original signup', async () => {
  const saved = new Map();
  const signup = createSignup({ save: createSaveSignup({
    put: async (path, raw, options) => {
      assert.equal(options.access, 'private'); assert.equal(options.allowOverwrite, false); assert.equal(options.addRandomSuffix, false);
      if (saved.has(path)) throw new Error('Exists');
      saved.set(path, JSON.parse(raw));
    },
    head: async path => { if (!saved.has(path)) throw new Error('Missing'); return { pathname: path }; },
  }) });
  const results = await Promise.all([signup(valid), signup({ ...valid, email: 'CREATOR@example.com' }), signup(valid)]);
  assert.ok(results.every(result => result.status === 200));
  assert.equal(saved.size, 1);
});
test('validation, consent and bot rejection never write storage', async () => {
  let writes = 0;
  const signup = createSignup({ save: async () => { writes++; } });
  for (const input of [null, [], {}, { ...valid, consent: false }, { ...valid, consent: 'true' }, { ...valid, website: 'spam' },
    ...['invalid', 'a@b', '.a@example.com', 'a..b@example.com', 'a.@example.com', 'a@-example.com', 'a@example-.com', `${'a'.repeat(65)}@example.com`].map(email => ({ ...valid, email }))]) {
    assert.equal((await signup(input)).status, 400, JSON.stringify(input));
  }
  assert.equal(writes, 0);
});
test('unconfigured or failing storage cannot report success or expose provider details', async () => {
  const signup = createSignup({ save: createSaveSignup({ put: async () => { throw new Error('secret token provider detail'); }, head: async () => { throw new Error('Unavailable'); } }) });
  const result = await signup(valid);
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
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
