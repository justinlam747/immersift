import { expect, test } from '@playwright/test';

test('shared theme grades a real Spark splat and mesh together without altering their geometry or flickering', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /THREE\.|WebGL|shader/i.test(message.text())) errors.push(message.text()); });
  await page.goto('/ios-layout.html');
  const result = await page.evaluate(async () => {
    // Spark registers shader chunks on Vite's shared Three instance. Import
    // that instance instead of a second raw module with separate shader state.
    const threePath = `/node_modules/.vite-browser-${location.port}/deps/three.js`, opticsPath = '/src/scene/cameraOptics.ts', themePath = '/src/core/sceneTheme.ts', sparkPath = '/src/scene/spark.ts';
    const THREE = await import(threePath), { createCameraOpticsRenderer } = await import(opticsPath), { makeSceneTheme } = await import(themePath);
    const { loadSpark } = await import(sparkPath), { SparkRenderer, SplatMesh } = await loadSpark();
    const renderer = new THREE.WebGLRenderer({ preserveDrawingBuffer: true }); renderer.setSize(256, 144); renderer.setPixelRatio(1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
    const optics = createCameraOpticsRenderer(renderer), camera = new THREE.PerspectiveCamera(38, 16 / 9, .05, 60);
    camera.position.z = 3;
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#c4c8ce');
    const geometry = new THREE.PlaneGeometry(1.2, 1.5), lit = new THREE.MeshStandardMaterial({ color: '#70a0d0', roughness: .8 });
    const left = new SplatMesh({ lod: false, constructSplats(splats: { pushSplat: (...args: unknown[]) => void }) {
      for (let index = 0; index < 99; index++) splats.pushSplat(new THREE.Vector3((index % 9 - 4) * .13, (Math.floor(index / 9) - 5) * .13, 0),
        new THREE.Vector3(.08, .08, .02), new THREE.Quaternion(), 1, new THREE.Color('#dd9070'));
    } });
    await left.initialized;
    const right = new THREE.Mesh(geometry, lit); left.position.x = -.65; right.position.x = .65; scene.add(left, right);
    const spark = new SparkRenderer({ renderer, enableLod: false, autoUpdate: false }); scene.add(spark);
    scene.add(new THREE.HemisphereLight('#ffffff', '#b5b2a9', 2.1));
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true); await spark.update({ scene, camera });
    while (spark.sorting) await new Promise(resolve => setTimeout(resolve, 10));
    const positionsBefore = [...geometry.attributes.position.array], splatsBefore = [...left.packedSplats!.packedArray!], transformsBefore = [...left.position.toArray(), ...right.position.toArray()];
    const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 144; const context = canvas.getContext('2d')!;
    const lens = { focalLength: 35, aperture: 16, focusDistance: 3, exposure: 0 };
    function pixels(theme?: ReturnType<typeof makeSceneTheme>, lensSettings?: typeof lens) {
      optics.render(camera, lensSettings, () => renderer.render(scene, camera), theme, true);
      context.drawImage(renderer.domElement, 0, 0); return [...context.getImageData(0, 0, 256, 144).data];
    }
    const neutral = pixels(), neutralDirect = pixels(makeSceneTheme('neutral')), neutralPass = pixels(undefined, lens), neutralLens = pixels(makeSceneTheme('neutral'), lens);
    const zeroStrength = pixels(makeSceneTheme('gritty_realistic', 0)), tinyStrength = pixels(makeSceneTheme('gritty_realistic', .000001));
    const gritty = pixels(makeSceneTheme('gritty_realistic'), lens);
    const repeat = pixels(makeSceneTheme('gritty_realistic'), lens), cartoon = pixels(makeSceneTheme('cartoon'), lens), restored = pixels(undefined, lens);
    const sample = (data: number[], x: number) => data.slice((72 * 256 + x) * 4, (72 * 256 + x) * 4 + 3);
    const result = {
      neutralDirectDifference: neutral.reduce((difference, value, index) => Math.max(difference, Math.abs(value - neutralDirect[index])), 0),
      neutralLensDifference: neutralPass.reduce((difference, value, index) => Math.max(difference, Math.abs(value - neutralLens[index])), 0),
      noLensDifference: neutral.reduce((difference, value, index) => Math.max(difference, Math.abs(value - neutralPass[index])), 0),
      zeroStrengthDifference: neutral.reduce((difference, value, index) => Math.max(difference, Math.abs(value - zeroStrength[index])), 0),
      tinyStrengthDifference: neutral.reduce((difference, value, index) => Math.max(difference, Math.abs(value - tinyStrength[index])), 0),
      meshNeutralDifference: Math.max(...sample(neutral, 172).map((value, index) => Math.abs(value - sample(neutralPass, 172)[index]))),
      leftBefore: sample(neutralPass, 84), leftAfter: sample(gritty, 84), rightBefore: sample(neutralPass, 172), rightAfter: sample(gritty, 172),
      deterministic: gritty.every((value, index) => value === repeat[index]), clearRestores: neutralPass.every((value, index) => value === restored[index]),
      cartoonChanges: cartoon.some((value, index) => value !== gritty[index]),
      geometryPreserved: positionsBefore.every((value, index) => value === geometry.attributes.position.array[index]),
      splatsPreserved: splatsBefore.every((value, index) => value === left.packedSplats!.packedArray![index]),
      transformsPreserved: transformsBefore.join() === [...left.position.toArray(), ...right.position.toArray()].join(), exposureRestored: renderer.toneMappingExposure,
    };
    spark.autoUpdate = false; clearTimeout(spark.sortTimeoutId); while (spark.sorting) await new Promise(resolve => setTimeout(resolve, 10));
    spark.dispose(); left.dispose(); optics.dispose(); geometry.dispose(); lit.dispose(); renderer.dispose(); renderer.forceContextLoss(); return result;
  });
  expect(result.neutralDirectDifference).toBeLessThanOrEqual(1); expect(result.neutralLensDifference).toBeLessThanOrEqual(1); expect(result.meshNeutralDifference).toBeLessThanOrEqual(1);
  expect(result.noLensDifference).toBeLessThanOrEqual(1); expect(result.zeroStrengthDifference).toBeLessThanOrEqual(1); expect(result.tinyStrengthDifference).toBeLessThanOrEqual(1);
  expect(result.leftBefore[0]).toBeGreaterThan(result.leftBefore[2] + 25); expect(result.rightBefore[2]).toBeGreaterThan(result.rightBefore[0] + 20);
  expect(result.leftAfter).not.toEqual(result.leftBefore); expect(result.rightAfter).not.toEqual(result.rightBefore);
  expect(result.deterministic).toBe(true); expect(result.clearRestores).toBe(true); expect(result.cartoonChanges).toBe(true);
  expect(result.geometryPreserved).toBe(true); expect(result.splatsPreserved).toBe(true); expect(result.transformsPreserved).toBe(true); expect(result.exposureRestored).toBe(1.1);
  expect(errors).toEqual([]);
});
