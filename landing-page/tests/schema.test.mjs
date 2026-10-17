import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('users schema preserves first signup and denies browser roles', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    await db.exec(await readFile(new URL('../database/users.sql', import.meta.url), 'utf8'));
    assert.equal((await db.query("select relrowsecurity from pg_class where oid = 'public.users'::regclass")).rows[0].relrowsecurity, true);
    const columns = (await db.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'users' order by ordinal_position")).rows.map(row => row.column_name);
    assert.deepEqual(columns, ['id', 'user_login', 'user_email', 'user_url', 'user_registered', 'user_status', 'display_name', 'consent_version', 'verified_at']);
    await db.exec('set role service_role;');
    await db.query("insert into public.users (user_email, consent_version) values ($1, $2) on conflict (user_email) do nothing", ['creator@example.com', 'first']);
    await db.query("insert into public.users (user_email, consent_version) values ($1, $2) on conflict (user_email) do nothing", ['creator@example.com', 'second']);
    const { rows } = await db.query('select * from public.users');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].consent_version, 'first');
    assert.match(rows[0].id, /^[0-9a-f-]{36}$/);
    assert.equal(rows[0].verified_at, null);
    assert.equal(rows[0].user_status, 0);
    await assert.rejects(db.exec('delete from public.users'), /permission denied/);
    await db.exec('reset role;');
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.users'), /permission denied/);
      await assert.rejects(db.query("insert into public.users (user_email, consent_version) values ('other@example.com', 'v1')"), /permission denied/);
      await db.exec('reset role;');
    }
  } finally { await db.close(); }
});
