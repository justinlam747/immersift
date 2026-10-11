import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Parallel browser suites must not rewrite each other's optimized React modules.
  cacheDir: process.env.TEST_WEB_PORT ? `node_modules/.vite-browser-${process.env.TEST_WEB_PORT}` : 'node_modules/.vite',
  // Worker-only imports are outside Vite's scan; discover the encoder before an export can start.
  optimizeDeps: { include: ['mediabunny'] },
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: `http://127.0.0.1:${process.env.API_PORT || 3001}`, ws: true } } },
});
