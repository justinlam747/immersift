import { defineConfig } from 'vitest/config';

// Browser acceptance uses Playwright; generated probes and landing-page tests
// belong to their own runners. Only canonical studio tests enter this suite.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'] } });
