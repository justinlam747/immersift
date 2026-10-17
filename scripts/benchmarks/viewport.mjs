import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
const projectFile = process.argv[2], output = path.resolve(process.argv[3] || 'data/splat-viewport');
if (!projectFile) throw new Error('Usage: node scripts/benchmarks/viewport.mjs <project.json> [output-directory]');
const project = JSON.parse(await readFile(projectFile, 'utf8'));
if (!project.environment || !project.camera) throw new Error('A saved environment and shot camera are required.');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${process.env.BENCH_ORIGIN || 'http://127.0.0.1:5173'}/#editor`);
  await page.evaluate(async project => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    studio.openProject(project); studio.patch({ camera: 'shot' });
  }, project);
  await page.waitForFunction(async () => {
    try { const module = '/src/scene/directorCapture.ts'; await (await import(module)).prepareDirectorFrame(); return true; }
    catch { return false; }
  }, null, { timeout: 120000 });
  const result = await page.evaluate(async () => {
    const module = '/src/core/store.ts'; const { studio } = await import(module);
    const intervals = [], base = studio.get().project.camera;
    let previous = await new Promise(requestAnimationFrame);
    for (let i = 0; i < 200; i++) {
      const now = await new Promise(requestAnimationFrame); intervals.push(now - previous); previous = now;
      studio.cameraPose({ ...base, position: [base.position[0] + .8 * Math.sin(i / 200 * Math.PI * 2), base.position[1], base.position[2]] });
    }
    intervals.splice(0, 20); intervals.sort((a, b) => a - b);
    const canvas = document.querySelector('canvas[aria-label="Interactive 3D character viewport"]');
    return { medianMs: intervals[Math.floor(intervals.length * .5)], p95Ms: intervals[Math.floor(intervals.length * .95)],
      buffer: [canvas.width, canvas.height], css: [canvas.clientWidth, canvas.clientHeight] };
  });
  await page.screenshot({ path: path.join(output, 'viewport.png') });
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ date: new Date().toISOString(), browser: browser.version(), result, errors }, null, 2));
  console.log(JSON.stringify({ result, errors }));
  if (errors.length) throw new Error(errors.join('\n'));
} finally { await browser.close(); }
