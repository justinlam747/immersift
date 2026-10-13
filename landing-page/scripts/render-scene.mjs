// Optional artwork regeneration from the Composition repository checkout.
// Uses the app's existing Three.js, humanoid and installed Edge, not an AI image.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const source = new URL('../../', import.meta.url);
const html = `<!doctype html><html><head><style>body{margin:0}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"/three.js"}}</script></head><body><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from '/loader.js';
const scene = new THREE.Scene(); scene.background = new THREE.Color('#f3f0e9');
const camera = new THREE.PerspectiveCamera(34, 1440/810, .1, 100);
camera.position.set(10,8,13); camera.lookAt(0,1.4,0);
const renderer = new THREE.WebGLRenderer({antialias:true, preserveDrawingBuffer:true});
renderer.setSize(1440,810); renderer.setPixelRatio(1); renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25; document.body.appendChild(renderer.domElement);
scene.add(new THREE.HemisphereLight('#ffffff','#c3b9aa',2));
const sun = new THREE.DirectionalLight('#fff4de',4); sun.position.set(-4,9,5);
sun.castShadow=true; sun.shadow.mapSize.set(2048,2048); sun.shadow.camera.left=-12; sun.shadow.camera.right=12;
sun.shadow.camera.top=12; sun.shadow.camera.bottom=-12; sun.shadow.normalBias=.025; scene.add(sun);
const orange = new THREE.MeshStandardMaterial({color:'#bd542d',roughness:.75});
const cream = new THREE.MeshStandardMaterial({color:'#d7d0c3',roughness:.9});
const dark = new THREE.MeshStandardMaterial({color:'#4f514d',roughness:.9});
function box(x,y,z,w,h,d,mat){const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);mesh.position.set(x,y,z);mesh.castShadow=true;mesh.receiveShadow=true;scene.add(mesh);return mesh;}
const floor=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshStandardMaterial({color:'#f3f0e9',roughness:1}));floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);
box(0,.12,0,7.7,.24,5.8,cream);
box(.3,1.9,-1.9,.6,3.6,.7,orange);box(3.1,1.9,-1.9,.6,3.6,.7,orange);box(1.7,3.8,-1.9,3.4,.5,.7,orange);
box(-1.95,.58,-1.3,1.35,.9,1.25,cream);
const sphere=new THREE.Mesh(new THREE.SphereGeometry(.49,48,48),orange);sphere.position.set(-2.1,1.52,-1.3);sphere.castShadow=true;scene.add(sphere);
box(2.55,.41,1.1,1.35,.6,.95,orange);
const loader=new GLTFLoader();
for (const [x,z,r,mat] of [[.2,.65,.45,dark],[1.9,-.8,-.4,cream]]){
 const gltf=await loader.loadAsync('/humanoid.glb');const model=gltf.scene;
 const bounds=new THREE.Box3().setFromObject(model);const s=1.95/(bounds.max.y-bounds.min.y);
 model.scale.setScalar(s); model.position.set(x,.24-bounds.min.y*s,z); model.rotation.y=r;
 model.traverse(o=>{if(o.isMesh){o.material=mat;o.castShadow=true;o.receiveShadow=true;}});scene.add(model);
}
const points=[new THREE.Vector3(-3,.26,2),new THREE.Vector3(-1,.26,2.7),new THREE.Vector3(1.4,.26,2.6),new THREE.Vector3(3.5,.26,1.9)];
const curve=new THREE.CatmullRomCurve3(points);const line=new THREE.Mesh(new THREE.TubeGeometry(curve,64,.015,6,false),orange);scene.add(line);
for(const p of [points[0],points[3]]){const ring=new THREE.Mesh(new THREE.TorusGeometry(.12,.02,8,24),orange);ring.rotation.x=-Math.PI/2;ring.position.copy(p);scene.add(ring);}
box(-3.2,.65,2,.42,.32,.26,dark);
await renderer.compileAsync(scene,camera);renderer.render(scene,camera);window.ready=true;
</script></body></html>`;
const files = {
  '/three.js': 'node_modules/three/build/three.module.js',
  '/three.core.js': 'node_modules/three/build/three.core.js',
  '/loader.js': 'node_modules/three/examples/jsm/loaders/GLTFLoader.js',
  '/utils/BufferGeometryUtils.js': 'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js',
  '/utils/SkeletonUtils.js': 'node_modules/three/examples/jsm/utils/SkeletonUtils.js',
  '/humanoid.glb': 'public/models/humanoid.glb',
};
const server = createServer(async (req, res) => {
  if (req.url === '/') { res.setHeader('Content-Type', 'text/html'); res.end(html); return; }
  if (!files[req.url]) { res.writeHead(404).end(); return; }
  try { res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript' : 'application/octet-stream'); res.end(await readFile(new URL(files[req.url], source))); }
  catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
  page.on('pageerror', error => console.error(error.message));
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  page.on('requestfailed', request => console.error(request.url(), request.failure()?.errorText));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready, { timeout: 30000 });
  await page.locator('canvas').screenshot({ path: new URL('../public/scene-preview.png', import.meta.url).pathname.replace(/^\/(\w:)/, '$1') });
  console.log('Rendered public/scene-preview.png');
} finally { await browser?.close(); server.close(); }
