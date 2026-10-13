import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: '*.spec.mjs', workers: 1,
  use: { baseURL: 'http://127.0.0.1:4176', channel: 'msedge', headless: true },
  webServer: { command: 'node scripts/preview.mjs', cwd: new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), url: 'http://127.0.0.1:4176', env: { PORT: '4176' }, reuseExistingServer: false },
  outputDir: '../test-results',
});
