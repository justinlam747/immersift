import { cp, mkdir } from 'node:fs/promises';

// Publish only public assets. Signup code and exports never enter dist.
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await cp(new URL('../public/', import.meta.url), new URL('../dist/', import.meta.url), { recursive: true });
console.log('Built immersift landing page in dist/');
