import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium, expect } from '../../node_modules/@playwright/test/index.mjs';
import { createServer } from '../../node_modules/vite/dist/node/index.js';
import { WebSocket } from '../../node_modules/ws/wrapper.mjs';
import { once } from 'node:events';

// Reproducible public demo captures. The browser test server has temporary data,
// mock providers, and no access to the user's saved project directory or paid AI.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = path.join(root, 'landing-page/public/showcase');
const ports = { web: '5189', api: '3029', phone: '3039' };
const env = { ...process.env, TEST_WEB_PORT: ports.web, TEST_API_PORT: ports.api, TEST_PHONE_PORT: ports.phone, API_PORT: ports.api, APP_ORIGIN: `http://127.0.0.1:${ports.web}` };
const children = [];
const start = (file, args) => { const child = spawn(process.execPath, [file, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); children.push(child); child.stderr.on('data', value => process.stderr.write(value)); return child; };
async function ready(url) { for (let attempt = 0; attempt < 100; attempt++) { try { if ((await fetch(url)).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 300)); } throw new Error(`Server did not start: ${url}`); }
let browser, vite;
try {
  await mkdir(output, { recursive: true });
  await rm(path.join(output, 'capture-debug.txt'), { force: true });
  await rm(path.join(output, 'pose-controls.png'), { force: true });
  start(path.join(root, 'node_modules/tsx/dist/cli.mjs'), ['tests/browser/server.ts']);
  Object.assign(process.env, env);
  vite = await createServer({ root,
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime', 'three', 'three/addons/controls/OrbitControls.js', 'three/addons/controls/TransformControls.js', 'three/addons/loaders/GLTFLoader.js', 'three/addons/utils/SkeletonUtils.js', '@xyflow/react', 'lucide-react', 'zod', '@sparkjsdev/spark', 'mediabunny', '@mediapipe/tasks-vision'] },
    server: { host: '127.0.0.1', port: Number(ports.web), watch: { ignored: ['**/landing-page/**', '**/src/**', '**/.tmp/**', '**/test-results*/**', '**/playwright-report/**'] } } });
  await vite.listen();
  await Promise.all([ready(`http://127.0.0.1:${ports.api}/api/capabilities`), ready(`http://127.0.0.1:${ports.web}`)]);
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader', '--enable-webgl'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1400 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => console.error(error.message));
  const menu = async name => { await page.getByRole('button', { name: 'Scene menu', exact: true }).click(); await page.getByRole('button', { name, exact: true }).click(); };
  const capture = async name => { await page.mouse.move(1750, 1100); await page.waitForTimeout(700); await page.screenshot({ path: path.join(output, name) }); console.log(`Captured ${name}`); };
  await page.goto(`http://127.0.0.1:${ports.web}/#editor`);
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });
  // Warm the lazily loaded workflow dependency before composing the demo. Vite
  // may reload once when optimizing React Flow on a completely fresh checkout.
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  await page.waitForTimeout(6500);
  await page.goto(`http://127.0.0.1:${ports.web}/#editor`);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });
  if (!process.argv.includes('--extras-only')) {
  await page.evaluate(async () => {
    const { studio } = await import('/src/core/store.ts');
    const { makeProject, makeObject, putKey } = await import('/src/core/project.ts');
    const { seedIdle } = await import('/tests/fixtures/project.ts');
    const { deskGeometry } = await import('/src/core/propGeometry.ts');
    let project = seedIdle({ ...makeProject(), name: 'Studio / A moment in motion', duration: 8 });
    project.objects[0] = { ...project.objects[0], name: 'Performer', appearance: { preset: 'graphite' }, position: [-.65, 0, .1], pose: { 'arm.L': [0, 0, 60], 'forearm.L': [-55, 0, 0], 'head': [0, -12, 0] } };
    project.objects.push({ ...makeObject('box'), name: 'Studio desk', dimensions: [1.4, .9, .85], position: [.95, 0, -.1], geometry: deskGeometry() });
    const arm = project.tracks.find(track => track.target === 'arm.L');
    if (arm) arm.keys.forEach((key, index) => { key.value = [0, -12, 25 + index * 9]; });
    project = putKey(project, 'model', 'rotation', 0, [0, -8, 0]);
    project = putKey(project, 'model', 'rotation', 8, [0, 20, 0]);
    studio.openProject(project); studio.patch({ showGrid: true, selectionActive: false }); studio.seek(2.7);
  });
  await page.waitForTimeout(2200);
  await page.mouse.move(700, 650); await page.mouse.wheel(0, -110);
  await page.mouse.down({ button: 'right' }); await page.mouse.move(550, 565, { steps: 10 }); await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(output, 'hero-composition.png'), clip: { x: 250, y: 200, width: 1040, height: 1040 } });
  console.log('Captured hero-composition.png');

  await page.setViewportSize({ width: 1800, height: 1160 });
  await menu('Objects');
  await page.getByRole('combobox', { name: 'Selected object', exact: true }).selectOption('humanoid');
  await capture('scene-editor.png');
  await page.getByRole('button', { name: 'Edit transforms', exact: true }).click();
  await page.getByLabel('Selected joint', { exact: true }).selectOption('arm.L');
  await page.evaluate(async () => { const { studio } = await import('/src/core/store.ts'); studio.patch({ showRig: true }); });
  await capture('interactions.png');

  await menu('Animate');
  if (await page.getByRole('button', { name: 'Expand timeline', exact: true }).isVisible()) await page.getByRole('button', { name: 'Expand timeline', exact: true }).click();
  await page.evaluate(async () => {
    const { studio } = await import('/src/core/store.ts');
    const { makeCamera, CAMERA_ID, uid, fromQuaternion } = await import('/src/core/project.ts');
    const { insertClip } = await import('/src/core/clips.ts');
    const THREE = await import('/node_modules/three/build/three.module.js');
    const project = structuredClone(studio.get().project);
    const rotation = fromQuaternion(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(3.6, 2.2, 5.6), new THREE.Vector3(.2, .9, 0), new THREE.Vector3(0, 1, 0))));
    project.camera = { ...makeCamera(), position: [3.6, 2.2, 5.6], rotation };
    const asset = { id: uid(), name: 'Reach and place', kind: 'humanoid', source: 'edited', duration: 8, tracks: project.tracks };
    project.tracks = [];
    let next = insertClip(project, asset, 'humanoid', 0);
    next = insertClip(next, { id: uid(), name: 'Slow push in', kind: 'camera', source: 'edited', duration: 8, tracks: [{ objectId: CAMERA_ID, target: 'model', channel: 'position', keys: [{ id: uid(), time: 0, value: [3.6, 2.2, 5.6], ease: 'smooth' }, { id: uid(), time: 8, value: [3.1, 2.0, 4.8], ease: 'smooth' }] }] }, CAMERA_ID, 0);
    studio.openProject(next); studio.patch({ showRig: false }); studio.seek(2.7);
    await (await import('/src/scene/cameraNavigation.ts')).changeCameraView('shot');
  });
  await capture('timeline.png');
  await page.getByRole('button', { name: 'Minimize timeline', exact: true }).click();

  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Phone mapping', exact: true })).toBeVisible();
  await capture('phone-camera.png');
  await page.getByRole('button', { name: 'Close phone mapping', exact: true }).click();

  await page.getByRole('button', { name: 'Director', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message director', exact: true }).fill('Block a slow reach toward the desk. Keep the camera moving gently toward the performer.');
  await capture('director.png');
  await page.getByRole('button', { name: 'Close director', exact: true }).click();

  await page.evaluate(async () => {
    const { studio } = await import('/src/core/store.ts');
    const { synchronizeWorkflow } = await import('/src/core/workflowSession.ts');
    const { createWorkflowNode, addWorkflowNode, updateWorkflowNode, connectWorkflow } = await import('/src/core/workflow.ts');
    const { api } = await import('/src/core/api.ts');
    const { projectPreview } = await import('/src/core/projectPreview.ts');
    const { renderProjectPreview } = await import('/src/scene/projectPreview.ts');
    const desk = structuredClone(studio.get().project);
    desk.objects = desk.objects.filter(object => object.kind === 'box'); desk.tracks = []; desk.clips = []; delete desk.camera;
    const renderedDesk = await renderProjectPreview('showcase-studio-desk', projectPreview(desk), new AbortController().signal);
    const deskAsset = await api.upload(await (await fetch(renderedDesk)).blob(), 'reference');
    studio.saveCurrentCameraTake('Studio / Reach and place', '__shot_camera__', { start: 0, duration: 4 });
    studio.editWorkflowProject(synchronizeWorkflow);
    studio.editWorkflowProject(project => {
      let graph = project.workflow;
      const take = graph.nodes.find(node => node.type === 'take');
      graph = updateWorkflowNode(graph, take.id, { prompt: 'A precise reach toward the studio desk. Natural materials, soft daylight, and a slow cinematic push in.' });
      graph = { ...graph, nodes: graph.nodes.map(node => node.id === take.id ? { ...node, position: { x: 0, y: 0 } } : node) };
      graph = addWorkflowNode(graph, createWorkflowNode('object', { prompt: 'A minimal timber studio desk with dark graphite legs.', sourceAssetId: deskAsset.id }, { label: 'Studio desk', position: { x: 1000, y: 0 } }));
      const output = createWorkflowNode('video-output', { fileName: 'Studio / First cut' }, { label: 'Final composition', position: { x: 500, y: 0 } });
      graph = addWorkflowNode(graph, output);
      graph = connectWorkflow(graph, { fromNodeId: take.id, fromPortId: 'video', toNodeId: output.id, toPortId: 'clips' });
      return { ...project, workflow: graph };
    });
    const takeId = studio.get().project.workflow.nodes.find(node => node.type === 'take').id;
    await (await import('/src/core/workflowSession.ts')).runWorkflowNode(takeId);
  });
  await page.getByRole('button', { name: 'Shot workflow', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Workflow editor', exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(3, { timeout: 30000 });
  const previewVideo = page.locator('.workflow-type-take video').first();
  await expect(previewVideo).toBeVisible();
  await previewVideo.evaluate(async video => { if (video.readyState < 1) await new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true })); video.currentTime = 2.7; await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true })); });
  const reference = await previewVideo.evaluate(async video => { const response = await fetch(video.src), blob = await response.blob(); return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); }); });
  await writeFile(path.join(output, 'composition-reference.mp4'), Buffer.from(reference.split(',')[1], 'base64'));
  await page.waitForTimeout(2200);
  await capture('project-workflow.png');
  await page.getByRole('button', { name: 'Close workflow', exact: true }).click();
  await page.evaluate(async () => {
    const { studio } = await import('/src/core/store.ts');
    const { api } = await import('/src/core/api.ts');
    const { makeProject, makeObject, putKey } = await import('/src/core/project.ts');
    await api.saveProject(studio.get().project);
    const base = structuredClone(studio.get().project);
    const orbit = { ...base, id: crypto.randomUUID(), name: 'Camera / A quieter perspective', workflow: undefined, cameraTakes: undefined, selectedCameraTakeId: undefined };
    orbit.objects[0].appearance = { preset: 'clay' }; orbit.objects[0].position = [.3, 0, 0];
    await api.saveProject(orbit);
    let motion = { ...makeProject(), name: 'Motion / Small gestures', duration: 8 };
    motion.objects[0].appearance = { preset: 'mannequin' };
    motion = putKey(motion, 'arm.L', 'rotation', 0, [0, 0, 85]);
    motion = putKey(motion, 'arm.L', 'rotation', 8, [0, 0, 25]);
    await api.saveProject(motion);
  });
  await menu('All projects');
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await expect(page.locator('.project-card img').first()).toHaveJSProperty('naturalWidth', 640, { timeout: 30000 });
  await capture('projects.png');
  }

  await page.setViewportSize({ width: 1800, height: 1160 });
  await page.goto(`http://127.0.0.1:${ports.web}/#editor`);
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(async () => {
    const { studio } = await import('/src/core/store.ts');
    const { makeProject, makeObject, fromQuaternion } = await import('/src/core/project.ts');
    const { deskGeometry } = await import('/src/core/propGeometry.ts');
    const THREE = await import('/node_modules/three/build/three.module.js');
    const scene = { ...makeProject(), name: 'Scene / After hours', duration: 8 };
    scene.objects[0] = { ...scene.objects[0], name: 'Performer', appearance: { preset: 'mannequin', bodyColor: '#e3e8eb', accentColor: '#526a7e' }, position: [-.55, .08, 0], rotation: [0, -12, 0], pose: { 'arm.L': [0, -10, 55], 'forearm.L': [-55, 0, 0], head: [0, -15, 0] } };
    scene.objects.push({ ...makeObject('box'), name: 'Studio desk', dimensions: [1.4, .9, .85], position: [.95, .08, -.2], geometry: deskGeometry() });
    const box = (name, dimensions, position, color) => ({ ...makeObject('box'), name, dimensions, position, geometry: { parts: [{ shape: 'box', position: [0, .5, 0], size: [1, 1, 1], rotation: [0, 0, 0], color }] } });
    scene.objects.push(box('Stage floor', [12, .08, 12], [0, 0, -2], '#131f2d'));
    scene.objects.push(box('Blue stage wall', [12, 6, .2], [0, 0, -4.1], '#14263e'));
    scene.objects.push(box('Side wall', [.2, 6, 12], [-4.2, 0, -2], '#15253b'));
    for (let index = 0; index < 7; index++) {
      scene.objects.push(box(`Architectural fin ${index + 1}`, [.12, 4.5, .4], [-3.3 + index * 1.05, 0, -3.65], index % 2 ? '#243d55' : '#30516a'));
      scene.objects.push(box(`Warm light panel ${index + 1}`, [.05, 3.8, .08], [-3.1 + index * 1.05, .18, -3.4], '#efc39a'));
    }
    scene.characterLighting = { ambientColor: '#91a2b4', groundColor: '#182d43', ambientIntensity: 1.6, keyColor: '#f8e6d5', keyIntensity: 3.4, keyPosition: [3, 6, 4], rimColor: '#69a8ff', rimIntensity: 2.2, rimPosition: [-3, 3, -3] };
    const position = [3.5, 1.55, 4.9];
    const rotation = fromQuaternion(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(...position), new THREE.Vector3(.15, .95, -.5), new THREE.Vector3(0, 1, 0))));
    scene.camera = { position, rotation };
    studio.openProject(scene); studio.patch({ showGrid: false, showRig: false, selectionActive: false });
    await (await import('/src/scene/cameraNavigation.ts')).changeCameraView('shot');
  });
  await page.waitForTimeout(1600);
  await page.screenshot({ path: path.join(output, 'cinematic-scene.png'), clip: { x: 24, y: 94, width: 1752, height: 960 } });
  console.log('Captured cinematic-scene.png');

  // Retained interaction prototype, deliberately enabled only in this isolated
  // browser capture. The phone pose and hand landmarks are public test fixtures.
  await page.route('**/src/core/releaseFeatures.ts*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const EXPERIMENTAL_OBJECT_INTERACTIONS = true;' }));
  await page.goto(`http://127.0.0.1:${ports.web}/#editor`); await page.reload();
  await expect(page.getByRole('region', { name: 'Scene editor', exact: true })).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });
  await page.evaluate(async () => {
    const { studio } = await import('/src/core/store.ts');
    const { makeProject } = await import('/src/core/project.ts');
    const project = { ...makeProject(), name: 'Interactions / Reach and grasp', duration: 8 };
    project.objects[0].appearance = { preset: 'graphite' };
    studio.openProject(project); studio.patch({ showGrid: false });
  });
  await page.getByRole('button', { name: 'Phone mapping', exact: true }).click();
  await page.getByRole('combobox', { name: 'Phone role', exact: true }).selectOption('pov');
  await page.locator('.phone-reach-details > summary').click();
  const reach = page.getByRole('region', { name: 'Hand tracking', exact: true });
  await reach.getByRole('checkbox', { name: 'Hand tracking', exact: true }).check();
  await reach.getByRole('button', { name: 'Add test cup', exact: true }).click();
  const code = await page.evaluate(async () => (await import('/src/scene/phoneCamera.ts')).phoneCamera.get().pairing.code);
  const openPacket = await page.evaluate(async () => (await import('/tests/fixtures/reachHands.ts')).reachHandPacket(1, 1, 0, 'Left', [-.075, -.155, -.32]));
  const closedPacket = await page.evaluate(async () => (await import('/tests/fixtures/reachHands.ts')).reachHandPacket(1, 1, [.8, 1.25, .6], 'Left', [-.075, -.155, -.32]));
  const socket = new WebSocket(`ws://127.0.0.1:${ports.phone}/phone?code=${code}`);
  await once(socket, 'open');
  let seq = 0, packet = openPacket;
  const timer = setInterval(() => { if (socket.readyState !== WebSocket.OPEN) return; const time = ++seq / 15; socket.send(JSON.stringify({ type: 'pose', version: 1, seq, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] })); socket.send(JSON.stringify({ ...packet, seq, time })); }, 67);
  try {
    await expect.poll(() => page.evaluate(async () => (await import('/src/scene/phoneCamera.ts')).phoneCamera.get().tracking)).toBe('normal');
    await page.getByRole('button', { name: 'Set starting pose', exact: true }).click();
    await reach.getByRole('slider', { name: 'Reach amplification', exact: true }).fill('1.65');
    await expect.poll(() => page.evaluate(async () => (await import('/src/scene/phoneCamera.ts')).phoneCamera.handDebug().hands[0]?.weight)).toBeGreaterThan(.95);
    await page.waitForTimeout(800); packet = closedPacket;
    await expect(reach.getByRole('status')).toContainText('Holding', { timeout: 12000 });
    await page.getByRole('combobox', { name: 'View 1 type', exact: true }).selectOption('editor');
    await page.getByRole('button', { name: 'Split view 1', exact: true }).focus(); await page.keyboard.press('Enter');
    await page.getByRole('combobox', { name: 'View 2 type', exact: true }).selectOption('pov');
    await page.locator('.phone-mapping-scroll').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await capture('interactions.png');
  } finally { clearInterval(timer); socket.close(); }
  await rm(path.join(output, 'capture-debug.txt'), { force: true });
  await rm(path.join(output, 'composition-scene.png'), { force: true });
} finally {
  await browser?.close();
  await vite?.close();
  for (const child of children) child.kill();
}
