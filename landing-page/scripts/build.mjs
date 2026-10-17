import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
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
// Content-address fonts so repeat visits can cache them without stale deploys.
const replacements = [];
for (const weight of ['regular', 'medium', 'bold']) {
  const name = `caros-${weight}`;
  const bytes = await readFile(new URL(`../public/fonts/${name}.woff`, import.meta.url));
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  const filename = `${name}.${hash}.woff`;
  await writeFile(new URL(`../dist/fonts/${filename}`, import.meta.url), bytes);
  await rm(new URL(`../dist/fonts/${name}.woff`, import.meta.url));
  replacements.push([`/fonts/${name}.woff`, `/fonts/${filename}`]);
}
for (const filename of ['index.html', 'features.html', 'privacy.html', 'terms.html', 'styles.css']) {
  const target = new URL(`../dist/${filename}`, import.meta.url);
  let content = await readFile(target, 'utf8');
  for (const [source, replacement] of replacements) content = content.replaceAll(source, replacement);
  await writeFile(target, content);
}
console.log('Built immersift landing page in dist/');
