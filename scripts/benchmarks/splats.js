import * as THREE from 'three';
import { SplatMesh, SparkRenderer, SplatFileType } from '@sparkjsdev/spark';
import { createProp } from '../../src/scene/prop';
import { createMannequin } from '../../src/scene/mannequin';
import { HUMANOID_DIMENSIONS, toQuaternion } from '../../src/core/project';

const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const elapsed = start => performance.now() - start;
const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { medianMs: sorted[Math.floor(sorted.length * .5)], p95Ms: sorted[Math.floor(sorted.length * .95)], frames: sorted.length };
};

// Deliberately separate from the app: no project mutations, AI requests, or default changes.
window.runBenchmark = async (project, options) => {
  const environment = project.environment;
  if (!environment || !project.camera) throw new Error('Benchmark requires a saved environment and shot camera.');
  const renderer = new THREE.WebGLRenderer({ antialias: options.antialias });
  renderer.setPixelRatio(options.pixelRatio); renderer.setSize(1280, 720);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.append(renderer.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#f3f2ef');
  const camera = new THREE.PerspectiveCamera(38, 16 / 9, .05, 60);
  camera.position.fromArray(project.camera.position); camera.quaternion.copy(toQuaternion(project.camera.rotation));
  scene.add(new THREE.HemisphereLight('#ffffff', '#b5b2a9', 2.1));
  const light = new THREE.DirectionalLight('#fff2db', 3.4); light.position.set(3, 6, 4); light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048); Object.assign(light.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7 }); light.shadow.bias = -.0004; scene.add(light);
  const rim = new THREE.DirectionalLight('#b0c7ba', 2); rim.position.set(-3, 3, -3); scene.add(rim);
  const objects = [];
  let splats, spark;
  try {
    for (const object of project.objects.filter(object => !object.hidden)) {
      const instance = object.kind === 'box' ? createProp(object) : await createMannequin(object.modelAssetId);
      objects.push(instance); if (instance.ready) await instance.ready;
      if (instance.appearance) await instance.appearance.ready(object.appearance);
      instance.markers?.forEach(marker => { marker.visible = false; });
      for (const [joint, rotation] of Object.entries(object.pose ?? {})) instance.setJointPose(joint, rotation);
      instance.root.position.fromArray(object.position); instance.root.quaternion.copy(toQuaternion(object.rotation)); instance.root.scale.fromArray(object.scale);
      if (object.kind === 'humanoid') instance.root.scale.multiply(new THREE.Vector3(...object.dimensions.map((v, i) => v / HUMANOID_DIMENSIONS[i])));
      scene.add(instance.root);
    }
    let start = performance.now();
    const response = await fetch(`/api/assets/${encodeURIComponent(environment.assetId)}/file`);
    if (!response.ok) throw new Error(`Asset HTTP ${response.status}`);
    const bytes = await response.arrayBuffer(), fetchMs = elapsed(start);
    start = performance.now();
    splats = new SplatMesh({ fileBytes: bytes.slice(0), fileType: SplatFileType.SPZ, maxSplats: 600000, lod: options.lod, nonLod: true });
    await splats.initialized;
    const decodeMs = elapsed(start);
    const root = new THREE.Group(); root.position.fromArray(environment.position); root.quaternion.copy(toQuaternion(environment.rotation)); root.scale.setScalar(environment.scale); scene.add(root);
    splats.rotation.x = Math.PI; splats.scale.setScalar(environment.metricScale); splats.position.y = environment.groundOffset; root.add(splats);
    spark = new SparkRenderer({ renderer, maxPixelRadius: 256, enableLod: options.lod, lodSplatCount: options.budget ?? 500000 }); scene.add(spark);
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    start = performance.now(); await spark.update({ scene, camera }); renderer.render(scene, camera);
    const firstRenderMs = elapsed(start);
    // Allow shader compilation, asynchronous sorting, and LoD selection to settle.
    for (let i = 0; i < 60; i++) { await frame(); renderer.render(scene, camera); }
    async function measure(moving) {
      const intervals = []; let previous = await frame();
      for (let i = 0; i < 180; i++) {
        const now = await frame(); intervals.push(now - previous); previous = now;
        camera.position.x = project.camera.position[0] + (moving ? .8 * Math.sin(i / 180 * Math.PI * 2) : 0);
        renderer.render(scene, camera);
      }
      return summarize(intervals.slice(1));
    }
    const stationary = await measure(false), moving = await measure(true);
    camera.position.fromArray(project.camera.position); await spark.update({ scene, camera }); renderer.render(scene, camera);
    const image = renderer.domElement.toDataURL('image/png');
    // Byte-cache hit still requires decoding; an already resident scene does not.
    start = performance.now();
    const decodedAgain = new SplatMesh({ fileBytes: bytes.slice(0), fileType: SplatFileType.SPZ, maxSplats: 600000, lod: options.lod, nonLod: true });
    await decodedAgain.initialized; const cachedBytesDecodeMs = elapsed(start); decodedAgain.dispose();
    start = performance.now(); camera.position.x += .25; await spark.update({ scene, camera }); renderer.render(scene, camera); const residentShotMs = elapsed(start);
    const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    return { options, fetchMs, decodeMs, firstRenderMs, cachedBytesDecodeMs, residentShotMs, stationary, moving, image,
      gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      drawingBuffer: [renderer.domElement.width, renderer.domElement.height], selectedSplats: splats.numSplats };
  } finally {
    if (spark) {
      spark.autoUpdate = false; spark.enableDriveLod = false; spark.sortDirty = false; clearTimeout(spark.sortTimeoutId); spark.sortTimeoutId = undefined;
      await spark.lodWorker?.exclusive(async () => {});
      while (spark.sorting) await new Promise(resolve => setTimeout(resolve, 10));
      spark.dispose();
    }
    splats?.dispose(); objects.forEach(object => object.dispose()); light.shadow.map?.dispose();
    renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
  }
};
