import { cp, mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Publish only public assets. Signup code and exports never enter dist.
await rm(new URL('../dist/', import.meta.url), { recursive: true, force: true });
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await cp(new URL('../public/', import.meta.url), new URL('../dist/', import.meta.url), { recursive: true });
await mkdir(new URL('../dist/vendor/', import.meta.url), { recursive: true });
for (const name of ['gsap.min.js', 'ScrollTrigger.min.js']) {
  await cp(new URL(`../node_modules/gsap/dist/${name}`, import.meta.url), new URL(`../dist/vendor/${name}`, import.meta.url));
}
await build({
  entryPoints: [fileURLToPath(new URL('../components/hero.jsx', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/dither-hero.js', import.meta.url)),
  bundle: true, minify: true, format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: '/*! DitherVeil adapted from React Bits by David Haz. License: /react-bits-license.txt */' },
});
await cp(new URL('../components/REACT-BITS-LICENSE.txt', import.meta.url), new URL('../dist/react-bits-license.txt', import.meta.url));
console.log('Built immersift landing page in dist/');
