import * as THREE from 'three';
import { createProp } from './prop';
import { createPrimitiveGeometryPool } from './primitiveGeometry';
import type { ProjectPreview } from '../core/projectPreview';
import { HUMANOID_DIMENSIONS, toQuaternion } from '../core/project';
import { createMannequin, type Mannequin } from './mannequin';
import { SHOT_ASPECT, SHOT_FOV } from './shotCamera';
import { createEnvironmentController } from './environment';
import { createSkyboxController } from './skybox';
import { applyCameraLens, createCameraOpticsRenderer } from './cameraOptics';
import { applyCharacterLighting } from './sceneTheme';

function createPreviewRenderer() {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(640, 360); renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#ffffff');
  const content = new THREE.Group(); scene.add(content);
  const camera = new THREE.PerspectiveCamera(SHOT_FOV, SHOT_ASPECT, .05, 500);
  const optics = createCameraOpticsRenderer(renderer);
  const propGeometry = createPrimitiveGeometryPool();
  const ambient = new THREE.HemisphereLight('#ffffff', '#b5b2a9', 2.1); scene.add(ambient);
  const light = new THREE.DirectionalLight('#fff2db', 3.4); light.position.set(3, 6, 4); light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024); light.shadow.camera.left = light.shadow.camera.bottom = -12;
  light.shadow.camera.right = light.shadow.camera.top = 12; light.shadow.bias = -.0004; scene.add(light);
  const rim = new THREE.DirectionalLight('#b0c7ba', 2); rim.position.set(-3, 3, -3); scene.add(rim);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(500, 500), new THREE.MeshStandardMaterial({ color: '#e6e4df', roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -.015; ground.receiveShadow = true; scene.add(ground);
  const skybox = createSkyboxController(scene, ground);
  const environment = createEnvironmentController(scene, ground);
  let props: ReturnType<typeof createProp>[] = [];
  const mannequins = new Map<string, Mannequin>();

  return {
    async capture(preview: ProjectPreview, fov = SHOT_FOV) {
      applyCharacterLighting({ ambient, key: light, rim }, preview.characterLighting);
      await skybox.ready(preview.environment ? undefined : preview.skybox);
      await environment.ready(preview.environment);
      props.forEach(prop => prop.dispose()); props = [];
      content.clear();
      const humanoidIds = new Set(preview.objects.filter(object => object.kind === 'humanoid').map(object => object.id));
      for (const [id, mannequin] of mannequins) if (!humanoidIds.has(id)) { mannequin.dispose(); mannequins.delete(id); }
      await Promise.all(preview.objects.filter(object => object.kind === 'humanoid').map(async object => {
        let mannequin = mannequins.get(object.id);
        if (mannequin && mannequin.assetId !== object.modelAssetId) { mannequin.dispose(); mannequins.delete(object.id); mannequin = undefined; }
        if (!mannequin) { mannequin = await createMannequin(object.modelAssetId); mannequin.markers.forEach(marker => { marker.visible = false; }); mannequins.set(object.id, mannequin); }
        await mannequin.appearance.ready(object.appearance);
      }));
      for (const object of preview.objects) {
        const prop = object.kind === 'box' ? createProp(object, propGeometry) : undefined;
        const mannequin = object.kind === 'humanoid' ? mannequins.get(object.id)! : undefined;
        const root = prop ? prop.root : mannequin!.root;
        if (object.kind === 'box') {
          props.push(prop!);
          await prop!.ready;
        } else {
          for (const [id, rotation] of Object.entries(preview.poses[object.id] ?? {})) mannequin!.setJointPose(id, rotation);
        }
        root.position.fromArray(object.position); root.quaternion.copy(toQuaternion(object.rotation)); root.scale.fromArray(object.scale);
        if (object.kind === 'humanoid') root.scale.multiply(new THREE.Vector3(...object.dimensions.map((value, index) => value / HUMANOID_DIMENSIONS[index]) as [number, number, number]));
        content.add(root);
      }
      content.updateMatrixWorld(true);
      camera.far = 500; camera.fov = fov;
      applyCameraLens(camera, preview.camera?.lens);
      if (preview.camera) {
        camera.position.fromArray(preview.camera.position); camera.quaternion.copy(toQuaternion(preview.camera.rotation));
      } else {
        mannequins.forEach(mannequin => mannequin.meshes.forEach(mesh => mesh.computeBoundingBox()));
        const bounds = new THREE.Box3().setFromObject(content);
        const center = bounds.isEmpty() ? new THREE.Vector3(0, .95, 0) : bounds.getCenter(new THREE.Vector3());
        const radius = bounds.isEmpty() ? 1.2 : Math.max(1.2, bounds.getBoundingSphere(new THREE.Sphere()).radius);
        const distance = radius / Math.sin(THREE.MathUtils.degToRad(SHOT_FOV / 2)) * 1.12;
        camera.position.copy(center).add(new THREE.Vector3(3.1, 1.7, 5.2).normalize().multiplyScalar(distance));
        camera.lookAt(center);
        camera.far = Math.max(500, distance + radius * 2);
      }
      camera.updateProjectionMatrix();
      await environment.prepare(renderer, camera, preview.camera?.lens);
      optics.render(camera, preview.camera?.lens, () => environment.render(renderer, camera, preview.camera?.lens), preview.sceneTheme, !!preview.environment);
      return renderer.domElement.toDataURL('image/jpeg', .85);
    },
    dispose() {
      void environment.dispose().then(() => { optics.dispose(); renderer.dispose(); renderer.forceContextLoss(); }); skybox.dispose();
      mannequins.forEach(mannequin => mannequin.dispose()); props.forEach(prop => prop.dispose()); ground.geometry.dispose(); ground.material.dispose();
      light.shadow.map?.dispose();
    },
  };
}

// Cards share one short-lived renderer; cached images never keep WebGL contexts alive.
let worker: ReturnType<typeof createPreviewRenderer> | undefined;
let queue = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | undefined;
const images = new Map<string, string>();
export function renderProjectPreview(key: string, preview: ProjectPreview, signal: AbortSignal, fov?: number): Promise<string | null> {
  const cached = images.get(key);
  if (cached) return Promise.resolve(cached);
  const result = queue.then(async () => {
    if (signal.aborted) return null;
    const ready = images.get(key);
    if (ready) return ready;
    clearTimeout(idle);
    try {
      worker ??= createPreviewRenderer();
      const image = await worker.capture(preview, fov);
      images.set(key, image);
      if (images.size > 48) images.delete(images.keys().next().value!);
      return signal.aborted ? null : image;
    } finally {
      idle = setTimeout(() => { worker?.dispose(); worker = undefined; }, 500);
    }
  });
  queue = result.then(() => {}, () => {});
  return result;
}
