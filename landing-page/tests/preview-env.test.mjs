import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('preview loads local credentials and preserves environment overrides without printing secrets', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'immersive-env-'));
  const path = join(directory, '.env.local');
  const moduleUrl = new URL('../scripts/preview-env.mjs', import.meta.url).href;
  const source = `import { loadPreviewEnv } from ${JSON.stringify(moduleUrl)};
    const configured = loadPreviewEnv(process.argv[1]);
    console.log(JSON.stringify({ configured, usesOverride: process.env.SUPABASE_SECRET_KEY === 'sb_secret_override_fixture' }));`;
  const env = { ...process.env };
  delete env.SUPABASE_URL;
  delete env.SUPABASE_SECRET_KEY;
  const run = overrides => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', source, path], { env: { ...env, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes('sb_secret_'));
    return JSON.parse(result.stdout);
  };
  try {
    assert.deepEqual(run({}), { configured: false, usesOverride: false });
    await writeFile(path, 'SUPABASE_URL=https://example.supabase.co\nSUPABASE_SECRET_KEY=sb_secret_file_fixture\n');
    assert.deepEqual(run({}), { configured: true, usesOverride: false });
    assert.deepEqual(run({ SUPABASE_SECRET_KEY: 'sb_secret_override_fixture' }), { configured: true, usesOverride: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
