import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Parallel browser suites must not rewrite each other's optimized React modules.
  cacheDir: process.env.TEST_WEB_PORT ? `node_modules/.vite-browser-${process.env.TEST_WEB_PORT}` : 'node_modules/.vite',
  // Discover worker dependencies before live capture; late optimization reloads release phone alignment.
  optimizeDeps: { entries: ['index.html'], include: ['mediabunny', '@mediapipe/tasks-vision'] },
  server: { port: 5173, strictPort: true,
    // Generated trace HTML and perception dependencies must not reload a live phone capture.
    watch: { ignored: ['**/test-results*/**', '**/playwright-report/**', '**/data/**'] },
    proxy: { '/api': { target: `http://127.0.0.1:${process.env.API_PORT || 3001}`, ws: true } } },
});
