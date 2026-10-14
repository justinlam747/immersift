import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { figure, figureParts } from './scene-figure.mjs';

// Publish only public assets. Signup code and exports never enter dist.
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await cp(new URL('../public/', import.meta.url), new URL('../dist/', import.meta.url), { recursive: true });
await mkdir(new URL('../dist/vendor/', import.meta.url), { recursive: true });
for (const name of ['gsap.min.js', 'ScrollTrigger.min.js']) {
  await cp(new URL(`../node_modules/gsap/dist/${name}`, import.meta.url), new URL(`../dist/vendor/${name}`, import.meta.url));
}
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
await writeFile(new URL('../dist/index.html', import.meta.url), html.replace('<!-- ANATOMY_FIGURE -->', figure));
await cp(new URL('./anatomy/LICENSE', import.meta.url), new URL('../dist/anatomy-license.txt', import.meta.url));
console.log(`Built immersift landing page in dist/ with ${figureParts} Anatomy parts`);
