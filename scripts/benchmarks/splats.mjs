import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
const projectFile = process.argv[2];
if (!projectFile) throw new Error('Usage: node scripts/benchmarks/splats.mjs <project.json> [output-directory]');
const project = JSON.parse(await readFile(projectFile, 'utf8'));
const output = path.resolve(process.argv[3] || 'data/splat-performance');
await mkdir(output, { recursive: true });
const variants = [
  { name: 'baseline', antialias: true, pixelRatio: 1, lod: false },
  { name: 'no-msaa', antialias: false, pixelRatio: 1, lod: false },
  { name: 'lod-200k', antialias: false, pixelRatio: 1, lod: true, budget: 200000 },
  { name: 'lod-100k', antialias: false, pixelRatio: 1, lod: true, budget: 100000 },
  { name: 'lod-200k-aa', antialias: true, pixelRatio: 1, lod: true, budget: 200000 },
  { name: 'lod-300k-aa', antialias: true, pixelRatio: 1, lod: true, budget: 300000 },
  { name: 'preview-75', antialias: false, pixelRatio: .75, lod: false },
  { name: 'retina-baseline', antialias: true, pixelRatio: 2, lod: false },
];
const selected = process.env.BENCH_CASES?.split(',');
const cases = selected ? variants.filter(variant => selected.includes(variant.name)) : variants;
if (!cases.length || selected?.some(name => !variants.some(variant => variant.name === name))) throw new Error('Unknown BENCH_CASES variant.');
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
const results = [];
try {
  // Reverse order in round two to expose warm-up/order effects. One context per case.
  for (let round = 0; round < 2; round++) for (const options of round ? [...cases].reverse() : cases) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(`${process.env.BENCH_ORIGIN || 'http://127.0.0.1:5173'}/scripts/benchmarks/splats.html`);
      await page.waitForFunction(() => typeof window.runBenchmark === 'function');
      const { image, ...result } = await page.evaluate(({ project, options }) => window.runBenchmark(project, options), { project, options });
      await writeFile(path.join(output, `${options.name}-${round}.png`), Buffer.from(image.split(',')[1], 'base64'));
      results.push({ round, ...result, errors }); console.log(JSON.stringify(results.at(-1)));
      await writeFile(path.join(output, 'results.json'), JSON.stringify({ date: new Date().toISOString(), browser: browser.version(), projectId: project.id, results }, null, 2));
      if (errors.length) throw new Error(errors.join('\n'));
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
