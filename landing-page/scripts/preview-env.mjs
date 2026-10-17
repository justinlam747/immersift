import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

export function loadPreviewEnv(path = new URL('../.env.local', import.meta.url)) {
  try {
    loadEnvFile(path instanceof URL ? fileURLToPath(path) : path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Could not load local waitlist configuration.');
  }
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);
}
