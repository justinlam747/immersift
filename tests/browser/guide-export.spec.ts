import { expect, test } from '@playwright/test';
import { splatFixture } from '../fixtures/environment';

test('ten-second guide is playable at 720p and owns its snapshot while the scene remains editable', async ({ page }) => {
  test.setTimeout(120000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const result = await page.evaluate(async () => {
    const projectPath = '/src/core/project.ts', storePath = '/src/core/store.ts', exportPath = '/src/scene/guideExport.ts';
    const { makeProject, makeCamera, putKey, CAMERA_ID } = await import(projectPath);
    const { studio } = await import(storePath), { exportGuide } = await import(exportPath);
    const camera = makeCamera(); camera.position = [0, 1.3, 4]; camera.rotation = [0, 0, 0];
    let source = { ...makeProject(), camera, duration: 10 };
    source = putKey(putKey(source, 'model', 'position', 0, [0, 1.3, 4], 'linear', undefined, CAMERA_ID), 'model', 'position', 10, [2, 1.3, 4], 'linear', undefined, CAMERA_ID);
    studio.import(JSON.stringify(source)); studio.seek(2);
    let edited = false, editable = false, renderedFrames = 0;
    const startedAt = performance.now();
    const exported = await exportGuide({ project: source, onProgress: (progress: { stage: string; completed: number }) => {
      if (progress.stage === 'rendering') renderedFrames = Math.max(renderedFrames, progress.completed);
      if (!edited && progress.stage === 'rendering' && progress.completed > 0) {
        editable = !studio.get().exporting && !document.querySelector('[aria-label="Scene editor"]')?.hasAttribute('inert');
        studio.addBox(); studio.seek(7);
        source.duration = 5; source.camera.position[0] = 99;
        edited = true;
      }
    } });
    const elapsedMs = performance.now() - startedAt;
    const url = URL.createObjectURL(exported.blob), video = document.createElement('video');
    video.muted = true;
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Exported guide could not be decoded')); video.src = url; video.load(); });
      const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
      const context = canvas.getContext('2d')!;
      async function pixels(time: number) {
        await new Promise<void>(resolve => { video.addEventListener('seeked', () => resolve(), { once: true }); video.currentTime = time; });
        context.drawImage(video, 0, 0, canvas.width, canvas.height); return context.getImageData(0, 0, canvas.width, canvas.height).data;
      }
      const first = await pixels(.1), last = await pixels(video.duration - .15);
      const difference = first.reduce((sum, value, index) => sum + Math.abs(value - last[index]), 0) / first.length;
      return { elapsedMs, width: video.videoWidth, height: video.videoHeight, duration: video.duration, difference, edited, editable, renderedFrames,
        sourceDuration: exported.project.duration, sourceCamera: exported.project.camera.position, sourceObjects: exported.project.objects.length,
        liveObjects: studio.get().project.objects.length, liveTime: studio.get().time, exporting: studio.get().exporting, size: exported.blob.size, type: exported.blob.type };
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
  });
  expect(result.width).toBe(1280); expect(result.height).toBe(720); expect(result.duration).toBeCloseTo(10, 2);
  expect(result.difference).toBeGreaterThan(.5); expect(result.renderedFrames).toBe(300); expect(result.size).toBeGreaterThan(1000);
  expect(result.type).toContain('video/'); expect(result.edited).toBe(true); expect(result.editable).toBe(true);
  expect(result.sourceDuration).toBe(10); expect(result.sourceCamera[0]).toBe(0); expect(result.sourceObjects).toBe(1);
  expect(result.liveObjects).toBe(2); expect(result.liveTime).toBe(7); expect(result.exporting).toBe(false);
  expect(errors).toEqual([]);
  console.log(`Ten-second guide: ${Math.round(result.elapsedMs)} ms to export; ${result.width} × ${result.height}; ${result.duration}s; ${result.size} bytes.`);
});

test('Gaussian environment export remains intact after removing the live filming set', async ({ page }) => {
  test.setTimeout(120000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/assets/export-test-env/file', route => route.fulfill({ contentType: 'application/octet-stream', body: splatFixture() }));
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const result = await page.evaluate(async () => {
    const projectPath = '/src/core/project.ts', storePath = '/src/core/store.ts', exportPath = '/src/scene/guideExport.ts';
    const { makeProject, makeCamera, putKey, CAMERA_ID } = await import(projectPath);
    const { studio } = await import(storePath), { exportGuide } = await import(exportPath);
    const camera = makeCamera(); camera.position = [0, 1.3, 4]; camera.rotation = [0, 0, 0];
    let source = { ...makeProject(), camera, duration: 2, environment: { assetId: 'export-test-env', name: 'Blue wall', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'Blue wall', prompt: 'Blue wall', quality: 'draft', model: 'marble-1.0-draft', worldId: 'export-world' } } };
    source = putKey(putKey(source, 'model', 'position', 0, [0, 1.3, 4], 'linear', undefined, CAMERA_ID), 'model', 'position', 2, [.5, 1.3, 4], 'linear', undefined, CAMERA_ID);
    studio.import(JSON.stringify(source));
    let edited = false;
    const exported = await exportGuide({ project: source, onProgress: (progress: { stage: string; completed: number }) => {
      if (!edited && progress.stage === 'rendering' && progress.completed > 0) {
        const latest = structuredClone(studio.get().project); delete latest.environment;
        studio.import(JSON.stringify(latest)); edited = true;
      }
    } });
    const url = URL.createObjectURL(exported.blob), video = document.createElement('video'); video.muted = true;
    try {
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('Environment guide could not be decoded')); video.src = url; video.load(); });
      const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const context = canvas.getContext('2d')!;
      const pixels: number[][] = [];
      for (const time of [.1, 1.8]) {
        await new Promise<void>(resolve => { video.addEventListener('seeked', () => resolve(), { once: true }); video.currentTime = time; });
        context.drawImage(video, 0, 0); pixels.push(Array.from(context.getImageData(canvas.width * .5, canvas.height * .2, 1, 1).data));
      }
      return { pixels, edited, liveEnvironment: !!studio.get().project.environment, exportedEnvironment: exported.project.environment.assetId, duration: video.duration };
    } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
  });
  expect(result.edited).toBe(true); expect(result.liveEnvironment).toBe(false); expect(result.exportedEnvironment).toBe('export-test-env');
  expect(result.duration).toBeCloseTo(2, 2);
  for (const pixel of result.pixels) expect(pixel[2]).toBeGreaterThan(pixel[0] + 30);
  expect(errors).toEqual([]);
});

test('the recording fallback also keeps scene edits and produces a valid motion guide', async ({ page }) => {
  test.setTimeout(120000);
  await page.goto('/#editor');
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  const result = await page.evaluate(async () => {
    const projectPath = '/src/core/project.ts', storePath = '/src/core/store.ts', exportPath = '/src/scene/guideExport.ts';
    const { makeProject, makeCamera } = await import(projectPath);
    const { studio } = await import(storePath), { exportGuide } = await import(exportPath);
    const source = { ...makeProject(), camera: makeCamera(), duration: 2 }; studio.import(JSON.stringify(source));
    const original = globalThis.VideoFrame;
    Object.defineProperty(globalThis, 'VideoFrame', { value: undefined, configurable: true, writable: true });
    let edited = false, exported;
    try {
      exported = await exportGuide({ project: source, onProgress: (progress: { stage: string; completed: number }) => {
        if (!edited && progress.stage === 'rendering' && progress.completed > 0) { studio.addBox(); studio.seek(1); edited = true; }
      } });
    } finally { Object.defineProperty(globalThis, 'VideoFrame', { value: original, configurable: true, writable: true }); }
    // The server validates and normalizes the compatibility recording for the provider.
    const response = await fetch('/api/assets?role=guide&duration=2', { method: 'POST', headers: { 'Content-Type': exported.blob.type }, body: exported.blob });
    if (!response.ok) throw new Error(`Fallback guide validation failed: ${await response.text()}`);
    const asset = await response.json();
    return { width: asset.width, height: asset.height, duration: asset.duration, edited, sourceObjects: exported.project.objects.length,
      liveObjects: studio.get().project.objects.length, liveTime: studio.get().time, exporting: studio.get().exporting };
  });
  expect(result.width).toBe(1280); expect(result.height).toBe(720); expect(result.duration).toBeCloseTo(2, 1);
  expect(result.edited).toBe(true); expect(result.sourceObjects).toBe(1); expect(result.liveObjects).toBe(2); expect(result.liveTime).toBe(1); expect(result.exporting).toBe(false);
});
