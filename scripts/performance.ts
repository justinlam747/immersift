import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import { chromium, expect, type Browser, type Page } from '@playwright/test';
import { WebSocket } from 'ws';
import type { Environment } from '../src/core/environment';
import { BONES, makeObject, makeProject, type Project } from '../src/core/project';

// Run against the built app and isolated mock providers; never touches saved work.
const quick = process.argv.includes('--quick');
const specialOnly = process.argv.includes('--special-only');
const ordinaryOnly = process.argv.includes('--ordinary-only');
if (specialOnly && ordinaryOnly) throw new Error('Choose either --special-only or --ordinary-only.');
const repetitions = Number(process.env.PERF_REPETITIONS ?? (quick ? 1 : 3));
const sampleMs = Number(process.env.PERF_SAMPLE_MS ?? (quick ? 2000 : 4000));
if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 10) throw new Error('PERF_REPETITIONS must be an integer from 1 to 10.');
if (!Number.isInteger(sampleMs) || sampleMs < 1000 || sampleMs > 30000) throw new Error('PERF_SAMPLE_MS must be an integer from 1000 to 30000.');
const output = process.env.PERF_OUTPUT || 'test-results-performance/report.json';
const children: ChildProcess[] = [];
const closedChildren = new WeakSet<ChildProcess>();
async function port() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a benchmark port.');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}
function start(args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, args, { cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(child);
  child.once('close', () => closedChildren.add(child));
  let log = '';
  child.stdout?.on('data', bytes => { log += bytes.toString(); });
  child.stderr?.on('data', bytes => { log += bytes.toString(); });
  return { child, log: () => log };
}
async function stop(child: ChildProcess) {
  if (closedChildren.has(child)) return;
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const finished = (error?: Error) => {
      clearTimeout(timer); child.off('close', exited); child.off('error', failed);
      if (error) reject(error); else resolve();
    };
    const exited = () => finished(), failed = (error: Error) => finished(error);
    child.once('close', exited); child.once('error', failed);
    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
        timer = setTimeout(() => finished(new Error(`Benchmark child ${child.pid} did not exit.`)), 5000);
      } catch (error) { finished(error as Error); }
    }, 5000);
    try { if (child.exitCode === null && child.signalCode === null) child.kill(); } catch (error) { finished(error as Error); }
  });
}
async function removeBenchmarkData(dataDir: string) {
  const resolved = path.resolve(dataDir), root = path.resolve(os.tmpdir());
  if (!path.isAbsolute(dataDir) || path.dirname(resolved) !== root || !path.basename(resolved).startsWith('composition-performance-'))
    throw new Error('Refusing to remove a directory outside the benchmark temporary root.');
  await rm(resolved, { recursive: true, force: true });
}
async function ready(url: string, process: ReturnType<typeof start>) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (process.child.exitCode !== null) throw new Error(`Benchmark server exited: ${process.log()}`);
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return; } catch { /* Still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Benchmark server timed out: ${process.log()}`);
}
function fixture(count: number): Project {
  const project = makeProject();
  project.name = `Performance ${count}`; project.duration = 10;
  project.objects = Array.from({ length: count }, (_, index) => ({ ...makeObject('humanoid'),
    id: index ? `perf-${index}` : 'humanoid', position: [(index % 6) * 1.3, 0, Math.floor(index / 6) * 1.3] }));
  project.tracks = project.objects.flatMap(object => BONES.slice(0, 4).map(bone => ({ objectId: object.id, target: bone.id, channel: 'rotation',
    keys: Array.from({ length: 61 }, (_, index) => ({ id: `${object.id}-${bone.id}-${index}`, time: index / 6, value: [Math.sin(index) * 15, 0, 0], ease: 'smooth' })) }))) as Project['tracks'];
  return project;
}
async function openScene(browser: Browser, origin: string, project: Project) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage(), errors: string[] = [];
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(project => {
      // tsx preserves nested function names with this helper when serializing callbacks.
      (window as unknown as { __name: (fn: unknown) => unknown }).__name = fn => fn;
      localStorage.setItem('take-one-scene-v1', JSON.stringify(project));
      const audit = { drawCalls: 0, colorClears: 0 };
      (window as unknown as { __performanceAudit: typeof audit }).__performanceAudit = audit;
      for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
        for (const method of ['drawElements', 'drawArrays'] as const) {
          const original = prototype[method];
          prototype[method] = function (...args: Parameters<typeof original>) { if ((this.canvas as HTMLCanvasElement).getAttribute('aria-label') === 'Interactive 3D character viewport') audit.drawCalls++; return Reflect.apply(original, this, args); };
        }
        const clear = prototype.clear;
        prototype.clear = function (mask) { if ((mask & this.COLOR_BUFFER_BIT) && (this.canvas as HTMLCanvasElement).getAttribute('aria-label') === 'Interactive 3D character viewport') audit.colorClears++; clear.call(this, mask); };
      }
    }, project);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable'); await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.goto(`${origin}/`);
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    const home = await page.evaluate(() => ({ jsTransferBytes: performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('.js')).reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).transferSize, 0), domContentLoadedMs: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).domContentLoadedEventEnd }));
    const environmentLoaded = project.environment ? page.waitForResponse(response => response.url().includes(`/api/assets/${project.environment!.assetId}/file`) && response.ok()) : undefined;
    await page.goto(`${origin}/#editor`);
    await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
    const expand = page.getByRole('button', { name: 'Expand timeline', exact: true });
    if (await expand.isVisible()) await expand.click();
    if (project.environment) {
      await environmentLoaded;
      await expect(page.getByText('Loading filming environment…', { exact: true })).toHaveCount(0);
      await expect(page.locator('.skybox-status')).toHaveCount(0);
    }
    await page.waitForTimeout(2000);
    return { context, page, cdp, errors, home };
  } catch (error) { await context.close(); throw error; }
}
async function metrics(scene: Awaited<ReturnType<typeof openScene>>) {
  return Object.fromEntries((await scene.cdp.send('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
}
function record(result: Record<string, unknown>, before: Record<string, number>, after: Record<string, number>) {
  const seconds = after.Timestamp - before.Timestamp;
  const entry = { ...result, mainThreadBusyPercent: (after.TaskDuration - before.TaskDuration) / seconds * 100,
    scriptPercent: (after.ScriptDuration - before.ScriptDuration) / seconds * 100, heapMB: after.JSHeapUsedSize / 1048576 };
  results.push(entry); console.log(JSON.stringify(entry));
}
function assertNoErrors(scene: Awaited<ReturnType<typeof openScene>>) {
  if (scene.errors.length) throw new Error(`Browser errors: ${scene.errors.join('\n')}`);
}
async function measure(page: Page, duration: number) {
  return page.evaluate(duration => new Promise<{ rafFps: number; p95RafGapMs: number; rafGapsOver33Ms: number; viewportFps: number; p95ViewportFrameMs: number | null; drawCalls: number; colorClears: number }>(resolve => {
    const audit = (window as unknown as { __performanceAudit: { drawCalls: number; colorClears: number } }).__performanceAudit;
    audit.drawCalls = audit.colorClears = 0;
    const gaps: number[] = [], renderedGaps: number[] = [], start = performance.now();
    let previous = start, previousDraws = 0, lastRendered: number | undefined, renderedFrames = 0;
    function frame(now: number) {
      gaps.push(now - previous); previous = now;
      if (audit.drawCalls > previousDraws) {
        if (lastRendered !== undefined) renderedGaps.push(now - lastRendered);
        lastRendered = now; renderedFrames++; previousDraws = audit.drawCalls;
      }
      if (now - start < duration) requestAnimationFrame(frame);
      else { gaps.sort((a, b) => a - b); renderedGaps.sort((a, b) => a - b); resolve({ rafFps: gaps.length * 1000 / (now - start), p95RafGapMs: gaps[Math.floor(gaps.length * .95)],
        rafGapsOver33Ms: gaps.filter(value => value > 33.4).length, viewportFps: renderedFrames * 1000 / (now - start),
        p95ViewportFrameMs: renderedGaps.length ? renderedGaps[Math.floor(renderedGaps.length * .95)] : null, drawCalls: audit.drawCalls, colorClears: audit.colorClears }); }
    }
    requestAnimationFrame(frame);
  }), duration);
}

const results: Record<string, unknown>[] = [];
const webPort = await port(), apiPort = await port(), phonePort = await port();
const origin = `http://127.0.0.1:${webPort}`;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let dataDir: string | undefined, benchmarkFailed = false;
try {
  dataDir = await mkdtemp(path.join(path.resolve(os.tmpdir()), 'composition-performance-'));
  const api = start(['--import', 'tsx', 'scripts/performanceServer.ts'], { TEST_API_PORT: String(apiPort), TEST_PHONE_PORT: String(phonePort), APP_ORIGIN: origin, PERF_DATA_DIR: dataDir });
  const web = start(['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort', ...(process.env.PERF_DIST_DIR ? ['--outDir', process.env.PERF_DIST_DIR] : [])], { API_PORT: String(apiPort) });
  await Promise.all([ready(`${origin}/`, web), ready(`http://127.0.0.1:${apiPort}/api/capabilities`, api)]);
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'), headless: true });
  for (let run = 1; !specialOnly && run <= repetitions; run++) for (const humanoids of [1, 8, 24]) {
    const scene = await openScene(browser, origin, fixture(humanoids));
    const { page, context, home } = scene;
    try {
      for (const mode of ['idle', 'playback', ...(quick ? [] : ['scrub', 'orbit'])]) {
        let orbitBounds: { x: number; y: number; width: number; height: number } | null = null;
        if (mode === 'playback') await page.getByRole('button', { name: 'Play timeline', exact: true }).click();
        if (mode === 'scrub') {
          await page.getByRole('button', { name: 'Pause timeline', exact: true }).click();
          await page.getByRole('slider', { name: 'Timeline playhead', exact: true }).evaluate(element => {
            const input = element as HTMLInputElement;
            const handle = window.setInterval(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(input, (Number(input.value) + .2) % Number(input.max)); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, 100);
            (window as unknown as { __scrubTimer: number }).__scrubTimer = handle;
          });
        }
        if (mode === 'orbit') {
          await page.evaluate(() => clearInterval((window as unknown as { __scrubTimer: number }).__scrubTimer));
          orbitBounds = await page.locator('canvas[aria-label="Interactive 3D character viewport"]').boundingBox();
          if (!orbitBounds) throw new Error('Viewport did not mount.');
          await page.mouse.move(orbitBounds.x + orbitBounds.width * .75, orbitBounds.y + orbitBounds.height * .4); await page.mouse.down();
        }
        const before = await metrics(scene);
        const orbitMotion = orbitBounds ? (async () => {
          const end = Date.now() + sampleMs;
          while (Date.now() < end) {
            await page.mouse.move(orbitBounds!.x + orbitBounds!.width * (.75 + .05 * Math.sin(Date.now() / 300)), orbitBounds!.y + orbitBounds!.height * (.4 + .05 * Math.cos(Date.now() / 300)));
            await page.waitForTimeout(16);
          }
        })() : undefined;
        const timing = await measure(page, sampleMs);
        await orbitMotion;
        const after = await metrics(scene);
        if (orbitBounds) await page.mouse.up();
        record({ run, scenario: 'humanoids', humanoids, mode, ...timing, home }, before, after);
      }
      assertNoErrors(scene);
    } finally { await context.close(); }
  }
  if (!ordinaryOnly) {
    const environmentResponse = await fetch(`http://127.0.0.1:${apiPort}/__performance/environment`);
    if (!environmentResponse.ok) throw new Error('Could not read the isolated Gaussian benchmark fixture.');
    const environmentFixture = await environmentResponse.json() as { environment: Environment; splats: number };
    for (let run = 1; run <= repetitions; run++) {
      const project = fixture(8); project.environment = environmentFixture.environment;
      const scene = await openScene(browser, origin, project);
      try {
        for (const mode of ['idle', 'playback']) {
          if (mode === 'playback') await scene.page.getByRole('button', { name: 'Play timeline', exact: true }).click();
          const before = await metrics(scene), timing = await measure(scene.page, sampleMs), after = await metrics(scene);
          record({ run, scenario: 'gaussian-environment', humanoids: 8, syntheticSplats: environmentFixture.splats, mode, ...timing, home: scene.home }, before, after);
        }
        assertNoErrors(scene);
      } finally { await scene.context.close(); }
      const phoneScene = await openScene(browser, origin, fixture(8));
      let phone: WebSocket | undefined, timer: ReturnType<typeof setInterval> | undefined;
      try {
        const page = phoneScene.page;
        await page.getByRole('button', { name: 'Camera view', exact: true }).click();
        const pairingResponse = page.waitForResponse(response => response.url().endsWith('/api/phone/session') && response.request().method() === 'POST' && response.ok());
        await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
        const { code } = await (await pairingResponse).json() as { code: string };
        await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('camera');
        phone = new WebSocket(`ws://127.0.0.1:${phonePort}/phone?code=${code}`); await once(phone, 'open');
        let sequence = 0, previews = 0, previousPreview: number | undefined;
        const previewGaps: number[] = [];
        phone.on('message', (_data, binary) => {
          if (!binary) return;
          const now = performance.now(); previews++;
          if (previousPreview !== undefined) previewGaps.push(now - previousPreview);
          previousPreview = now;
        });
        // A synthetic socket has no WebRTC peer; explicitly benchmark the retained JPEG transport.
        phone.send(JSON.stringify({ type: 'settings', preview: { mode: 'jpeg' } }));
        phone.send(JSON.stringify({ type: 'preview-ready', version: 1 }));
        timer = setInterval(() => {
          if (phone?.readyState === WebSocket.OPEN) phone.send(JSON.stringify({ type: 'pose', version: 1, seq: ++sequence, time: sequence / 30,
            tracking: 'normal', position: [Math.sin(sequence / 30) * .1, 0, 0], quaternion: [0, 0, 0, 1] }));
        }, 1000 / 30);
        await expect(page.getByRole('button', { name: 'Set starting pose', exact: true })).toBeEnabled();
        await expect.poll(() => previews).toBeGreaterThan(0);
        for (const mode of ['connected-unaligned', 'aligned', 'released']) {
          if (mode === 'aligned') {
            await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
            await expect(page.getByRole('button', { name: 'Release phone control', exact: true })).toBeVisible();
          }
          if (mode === 'released') await page.getByRole('button', { name: 'Release phone control', exact: true }).click();
          await page.waitForTimeout(500);
          const previewStart = previews, gapStart = previewGaps.length, poseStart = sequence;
          const before = await metrics(phoneScene), timing = await measure(page, sampleMs), after = await metrics(phoneScene);
          const seconds = after.Timestamp - before.Timestamp, gaps = previewGaps.slice(gapStart).sort((a, b) => a - b);
          if (previews - previewStart < 3) throw new Error(`Connected phone preview stalled in ${mode}.`);
          record({ run, scenario: 'synthetic-phone-jpeg', humanoids: 8, mode, ...timing,
            sentPoseHz: (sequence - poseStart) / seconds, receivedJpegFps: (previews - previewStart) / seconds,
            p95JpegGapMs: gaps.length ? gaps[Math.floor(gaps.length * .95)] : null, home: phoneScene.home }, before, after);
        }
        assertNoErrors(phoneScene);
      } finally { clearInterval(timer); phone?.close(); await phoneScene.context.close(); }
    }
  }
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ measuredAt: new Date().toISOString(), browser: browser.version(), mode: 'production', sampleMs, repetitions, viewport: [1440, 1000], deviceScaleFactor: 1,
    limitations: ['Gaussian fixture contains 357 synthetic splats; it does not measure dense real-world environments.', 'Phone input is a local WebSocket sender targeting 30 Hz (actual sentPoseHz is recorded) with JPEG previews; it does not measure physical iPhone tracking, Wi-Fi, decoding or motion-to-photon latency.'], results }, null, 2));
  console.log(`Performance report: ${path.resolve(output)}`);
} catch (error) {
  benchmarkFailed = true; console.error(error); process.exitCode = 1;
} finally {
  const cleanup = await Promise.allSettled([Promise.resolve().then(() => browser?.close()), ...children.map(stop)]);
  const errors = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (dataDir && children.every(child => !child.pid || child.exitCode !== null || child.signalCode !== null)) {
    try { await removeBenchmarkData(dataDir); } catch (error) { errors.push(error); }
  }
  if (errors.length) {
    if (benchmarkFailed) console.error('Benchmark cleanup failed:', ...errors);
    else { console.error(new AggregateError(errors, 'Benchmark cleanup failed.')); process.exitCode = 1; }
  }
}
