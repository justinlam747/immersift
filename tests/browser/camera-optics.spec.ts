import { expect, test } from '@playwright/test';

test('film optics render depth-dependent blur and EV compensation into real WebGL pixels', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /THREE\.|WebGL|shader/i.test(message.text())) errors.push(message.text()); });
  await page.goto('/ios-layout.html');
  const result = await page.evaluate(async () => {
    const libraryPath = '/node_modules/three/build/three.module.js', opticsPath = '/src/scene/cameraOptics.ts';
    const THREE = await import(libraryPath), { applyCameraLens, createCameraOpticsRenderer } = await import(opticsPath);
    const renderer = new THREE.WebGLRenderer({ preserveDrawingBuffer: true });
    renderer.setSize(256, 144); renderer.setPixelRatio(1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
    const optics = createCameraOpticsRenderer(renderer), camera = new THREE.PerspectiveCamera(38, 16 / 9, .05, 60);
    const scene = new THREE.Scene(); scene.background = new THREE.Color('black');
    const material = new THREE.MeshBasicMaterial({ color: '#808080' }), geometry = new THREE.PlaneGeometry(.24, .24);
    const block = new THREE.Mesh(geometry, material); block.position.set(.3, 0, -3); scene.add(block);
    const lens = { focalLength: 70, aperture: 1.4, focusDistance: 1, exposure: 0 };
    applyCameraLens(camera, lens);
    const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 144;
    const context = canvas.getContext('2d')!;
    function pixels(aperture: number, exposure = 0, focusDistance = 1) {
      optics.render(camera, { ...lens, aperture, exposure, focusDistance }, () => renderer.render(scene, camera));
      context.drawImage(renderer.domElement, 0, 0);
      return [...context.getImageData(0, 0, 256, 144).data];
    }
    function edges(data: number[]) {
      let sum = 0;
      for (let y = 1; y < 143; y++) for (let x = 1; x < 255; x++) {
        const index = (y * 256 + x) * 4;
        sum += Math.abs(data[index] - data[index - 4]) + Math.abs(data[index] - data[index - 1024]);
      }
      return sum;
    }
    const wide = pixels(1.4), closed = pixels(16), focused = pixels(1.4, 0, 3), bright = pixels(16, 2), dark = pixels(16, -2);
    const redTotal = (data: number[]) => data.reduce((sum, value, index) => sum + (index % 4 === 0 ? value : 0), 0);
    const result = { wideEdges: edges(wide), closedEdges: edges(closed), focusedEdges: edges(focused), bright: redTotal(bright), dark: redTotal(dark),
      exposureRestored: renderer.toneMappingExposure, viewport: renderer.getViewport(new THREE.Vector4()).toArray() };
    optics.dispose(); geometry.dispose(); material.dispose(); renderer.dispose(); renderer.forceContextLoss();
    return result;
  });
  expect(result.wideEdges).toBeLessThan(result.closedEdges);
  expect(result.wideEdges).toBeLessThan(result.focusedEdges);
  expect(result.bright).toBeGreaterThan(result.dark * 2);
  expect(result.exposureRestored).toBe(1.1);
  expect(result.viewport).toEqual([0, 0, 256, 144]);
  expect(errors).toEqual([]);
});
