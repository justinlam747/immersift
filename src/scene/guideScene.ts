import * as THREE from 'three';
import { guideDimensions } from '../core/guideQuality';
import { MAX_COMPOSITION_DURATION } from '../core/composition';
import { HUMANOID_DIMENSIONS, sample, toQuaternion, type Project, type SceneObject, type Vec3 } from '../core/project';
import { applyCameraLens, createCameraOpticsRenderer } from './cameraOptics';
import { createEnvironmentController } from './environment';
import { createSkyboxController } from './skybox';
import { createMannequin, type Mannequin } from './mannequin';
import { createProp } from './prop';
import { createPrimitiveGeometryPool } from './primitiveGeometry';
import { SHOT_ASPECT, SHOT_FOV } from './shotCamera';
import { createGuideEncoder } from './guideEncoder';
import { renderGuideFrames } from './guideFrames';
import { recordCanvas, type GuideExportOptions } from './guideExport';
import { applyCharacterLighting } from './sceneTheme';
import { cameraPoseAt } from '../core/cameraPose';
import { sampleSquish } from '../core/squishyBall';
import { shotAt, shotPlayback } from '../core/shots';

export type GuideSceneObjects = { models: Map<string, Mannequin>; props: Map<string, ReturnType<typeof createProp>> };

// This is the same canonical timeline sampler used by the editor. Every root,
// rig, material and appearance controller passed here belongs to the export.
export function sampleGuideScene(project: Project, time: number, { models, props }: GuideSceneObjects, camera: THREE.PerspectiveCamera) {
  ({ project, time } = shotPlayback(project, time));
  for (const object of project.objects) {
    const model = object.kind === 'humanoid' ? models.get(object.id) : undefined;
    const root = model?.root ?? props.get(object.id)?.root;
    if (!root) continue;
    root.visible = !object.hidden;
    root.position.fromArray(sample(project, 'model', 'position', time, object.id));
    root.quaternion.copy(toQuaternion(sample(project, 'model', 'rotation', time, object.id)));
    root.scale.fromArray(sample(project, 'model', 'scale', time, object.id));
    if (object.kind !== 'humanoid') props.get(object.id)?.deform(sampleSquish(project, time, object.id));
    if (model) {
      root.scale.multiply(new THREE.Vector3(...object.dimensions.map((value, index) => value / HUMANOID_DIMENSIONS[index]) as Vec3));
      for (const id of model.bones.keys()) model.setJointPose(id, sample(project, id, 'rotation', time, object.id));
      model.setHipsOffset(sample(project, 'hips', 'position', time, object.id));
    }
  }
  if (project.camera) {
    const pose = cameraPoseAt(project, time)!;
    applyCameraLens(camera, pose.lens);
    camera.position.fromArray(pose.position);
    camera.quaternion.copy(toQuaternion(pose.rotation));
  }
  camera.updateMatrixWorld(true);
}

function awaitWithAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('Guide export was canceled.', 'AbortError'));
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function renderGuideSnapshot(source: Project, fallbackCamera: THREE.PerspectiveCamera,
  options: Omit<GuideExportOptions, 'project'> = {}) {
  // Clone synchronously before asset loading. Editor edits and camera navigation
  // after clicking Generate cannot affect these owned scene instances.
  const project = structuredClone(source), fallback = fallbackCamera.clone();
  // Blocks can be shorter than the editor's two-second composition minimum.
  const duration = options.duration ?? project.duration;
  if (!Number.isFinite(duration) || duration < 1 / 30 || duration > MAX_COMPOSITION_DURATION) throw new Error('Choose a render duration between one frame and 60 seconds.');
  options.signal?.throwIfAborted();
  const renderer = new THREE.WebGLRenderer({ antialias: !project.environment || project.environment.renderMode === 'mesh', preserveDrawingBuffer: true });
  const portrait = options.aspectRatio === '9:16';
  const { width: outputWidth, height: outputHeight } = guideDimensions(options.resolution, options.aspectRatio);
  renderer.setPixelRatio(1); renderer.setSize(outputWidth, outputHeight);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#ffffff'); scene.fog = new THREE.Fog('#ffffff', 6, 18);
  let shotStart = 0;
  const sources = project.shots?.length ? project.shots.map(shot => {
    const source = { key: shot.id, project: shotPlayback(project, shotStart).project };
    shotStart += shot.duration;
    return source;
  }) : [{ key: '', project }];
  const camera = sources.some(source => source.project.camera) ? new THREE.PerspectiveCamera(SHOT_FOV, SHOT_ASPECT, .05, 60) : fallback;
  if (options.aspectRatio) { camera.aspect = portrait ? 9 / 16 : 16 / 9; camera.updateProjectionMatrix(); }
  const optics = createCameraOpticsRenderer(renderer);
  const width = Math.min(outputWidth, Math.round(outputHeight * camera.aspect)), height = Math.min(outputHeight, Math.round(outputWidth / camera.aspect));
  renderer.setViewport((outputWidth - width) / 2, (outputHeight - height) / 2, width, height);
  const ambient = new THREE.HemisphereLight('#ffffff', '#b5b2a9', 2.1); scene.add(ambient);
  const keyLight = new THREE.DirectionalLight('#fff2db', 3.4); keyLight.position.set(3, 6, 4); keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048); keyLight.shadow.camera.left = -7; keyLight.shadow.camera.right = 7;
  keyLight.shadow.camera.top = 7; keyLight.shadow.camera.bottom = -7; keyLight.shadow.bias = -.0004; scene.add(keyLight);
  const rim = new THREE.DirectionalLight('#b0c7ba', 2); rim.position.set(-3, 3, -3); scene.add(rim);
  applyCharacterLighting({ ambient, key: keyLight, rim }, project.characterLighting);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: '#e6e4df', roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -.015; ground.receiveShadow = true; scene.add(ground);
  const skybox = createSkyboxController(scene, ground), environment = createEnvironmentController(scene, ground);
  const models = new Set<Mannequin>(), props = new Set<ReturnType<typeof createProp>>();
  const objectSets = new Map<string, GuideSceneObjects>();
  const resources = new Map<string, { object: SceneObject; sets: GuideSceneObjects[] }>();
  for (const source of sources) {
    const set: GuideSceneObjects = { models: new Map(), props: new Map() };
    objectSets.set(source.key, set);
    for (const object of source.project.objects.filter(object => !object.hidden)) {
      // Position and animation differ per shot. Identical rendered assets can
      // share an owned instance because only one shot is drawn at a time.
      const signature = JSON.stringify([object.id, object.kind, object.modelAssetId, object.dimensions, object.appearance, object.geometry, object.squishy]);
      const resource = resources.get(signature);
      if (resource) resource.sets.push(set);
      else resources.set(signature, { object, sets: [set] });
    }
  }
  const propGeometry = createPrimitiveGeometryPool();
  let disposed = false;
  const total = Math.max(1, resources.size + Number(!!project.skybox && !project.environment) + Number(!!project.environment));
  let completed = 0;
  const loaded = () => { if (!disposed) options.onProgress?.({ stage: 'loading', completed: ++completed, total }); };
  try {
    options.onProgress?.({ stage: 'loading', completed: 0, total });
    const loading = [...resources.values()].map(async ({ object, sets }) => {
      if (object.kind === 'humanoid') {
        const model = await createMannequin(object.modelAssetId);
        if (disposed) { model.dispose(); return; }
        models.add(model); sets.forEach(set => set.models.set(object.id, model)); scene.add(model.root);
        model.helper.visible = false; model.markers.forEach(marker => { marker.visible = false; });
        await model.appearance.ready(object.appearance);
      } else {
        const prop = createProp(object, propGeometry); props.add(prop); sets.forEach(set => set.props.set(object.id, prop)); scene.add(prop.root); await prop.ready;
      }
      loaded();
    });
    if (project.skybox && !project.environment) loading.push(skybox.ready(project.skybox).then(loaded));
    // Collision meshes do not appear in the exported image.
    if (project.environment) loading.push(environment.ready({ ...project.environment, colliderAssetId: undefined }).then(loaded));
    await awaitWithAbort(Promise.all(loading), options.signal);
    options.signal?.throwIfAborted();
    options.onProgress?.({ stage: 'loading', completed: total, total });
    let preparedView = '';
    const sourceTime = (time: number) => Math.min(options.endTime ?? project.duration, (options.startTime ?? 0) + time);
    const sampleFrame = (time: number) => {
      const at = sourceTime(time), playback = shotPlayback(project, at);
      models.forEach(model => { model.root.visible = false; }); props.forEach(prop => { prop.root.visible = false; });
      sampleGuideScene(playback.project, playback.time, objectSets.get(shotAt(project, at)?.shot.id ?? '')!, camera);
      applyCharacterLighting({ ambient, key: keyLight, rim }, playback.project.characterLighting);
      return { lens: cameraPoseAt(playback.project, playback.time)?.lens, theme: playback.project.sceneTheme };
    };
    const draw = (time: number) => {
      const { lens, theme } = sampleFrame(time);
      optics.render(camera, lens, () => environment.render(renderer, camera, lens), theme, !!project.environment);
    };
    const drawFrame = async (time: number) => {
      const { lens, theme } = sampleFrame(time);
      const view = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].join(',');
      if (project.environment && preparedView !== view) {
        await awaitWithAbort(environment.prepare(renderer, camera, lens), options.signal); preparedView = view;
      }
      options.signal?.throwIfAborted(); optics.render(camera, lens, () => environment.render(renderer, camera, lens), theme, !!project.environment);
    };
    const encoder = await createGuideEncoder(renderer.domElement, options.signal, options.fps);
    let blob: Blob;
    if (encoder) blob = await renderGuideFrames(renderer.domElement, duration, drawFrame, encoder, options);
    else {
      // Older browsers still use independent owned scene state. Only this
      // compatibility path needs real-time playback and a visible browser tab.
      await drawFrame(0);
      blob = await recordCanvas(renderer.domElement, duration, draw, options);
    }
    return { blob, project };
  } finally {
    disposed = true; skybox.dispose();
    await environment.dispose(); models.forEach(model => model.dispose()); props.forEach(prop => prop.dispose());
    ground.geometry.dispose(); ground.material.dispose(); keyLight.shadow.map?.dispose();
    optics.dispose(); renderer.dispose(); renderer.forceContextLoss();
  }
}
