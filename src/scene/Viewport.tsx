import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import DismissibleNotice from '../components/DismissibleNotice';
import { createPortal } from 'react-dom';
import { createProp, propSignature } from './prop';
import { createPrimitiveGeometryPool } from './primitiveGeometry';
import { registerDirectorCapture, registerDirectorSurfaceProbes } from './directorCapture';
import { captureSurfaceProbes } from './surfaceProbes';
import { sceneSignature } from '../core/proposals';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { MousePointer2, Move, Rotate3D, Maximize, Camera, Box, Minimize2, Maximize2, Focus } from 'lucide-react';
import { BONES, CAMERA_ID, MAX_SCENE_CAMERAS, HUMANOID_DIMENSIONS, HUMANOID_ID, cameraLensAt, clipAt, clipSourceTime, getSceneCamera, isSceneCamera, sceneCameras, hasCharacter, hasTarget, type Project, MAX_ROTATION_PATH_POINTS, fromQuaternion, rotationPathTo, sample, toQuaternion, unwrapRotation, type Vec3 } from '../core/project';
import { clipPreview } from '../core/clips';
import { studio, useStudioFields } from '../core/store';
import { refineRotationPath } from '../core/rotationPath';
import { createMannequin, type Mannequin } from './mannequin';
import { registerGuideExporter } from './guideExport';
import { renderGuideSnapshot } from './guideScene';
import { gizmoSizeForPart } from './gizmoSize';
import { cameraFrame, cameraPreviewFrame, createShotCamera, MIN_PREVIEW_SCALE, SHOT_ASPECT } from './shotCamera';
import { changeCameraView, registerCameraNavigation } from './cameraNavigation';
import { phoneMappings, registerPhonePovAnchor, registerPhoneHandPose, registerPhoneHandFrame, usePhoneMappings, type PhoneMapping } from './phoneCamera';
import { createEnvironmentController } from './environment';
import { createSkyboxController } from './skybox';
import { createFrameScheduler } from './frameScheduler';
import { editorPixelRatio, type PreviewQuality } from './editorResolution';
import { createLiveCameraSmoothing } from './liveCameraSmoothing';
import { createLiveHandObjects, createLivePovSmoothing, readPovHandFrame } from './livePovSmoothing';
import { createSceneSampler } from '../core/sceneSampler';
import { shotPlayback } from '../core/shots';
import { createDesktopCameraDrafts } from './desktopCameraDrafts';
import { applyHandIk } from './handIk';
import { bodyCapture, registerBodyPoseSolver, registerBodyContactSampler } from './bodyCapture';
import { sampleSquish } from '../core/squishyBall';
import { orbitCameraPosition } from '../core/cameraLock';
import { CAMERA_LOCK_GUIDE_LAYER } from './cameraLockGuide';
import { cameraFrameInPane, splitViewPanes, visibleEditorSize } from './splitView';
import { applyCameraLens, createCameraOpticsRenderer } from './cameraOptics';
import { samplePhoneReviewCamera } from './phoneReviewCamera';
import { createViewportShading, type RenderMode } from './renderMode';
import { applyCharacterLighting } from './sceneTheme';
import { applyRenderDistance } from './renderDistance';
import { createDesktopPov } from './desktopPov';
import { applyPhonePovProjection, phonePovFrameInPane } from './phonePovProjection';
import ViewportFeedPanel from './ViewportFeedPanel';
import { layoutFromFeeds, layoutGeometry, updateLayout, type ViewLayout } from './viewportLayout';
import { viewportFeedPanes, type ViewportFeedId, type ViewportFeedPane } from './viewportFeeds';

const RENDER_MODES: { mode: RenderMode; label: string; description: string; icon: string }[] = [
  { icon: 'shading_solid', mode: 'solid', label: 'Solid', description: 'Neutral shaded surfaces' },
  { icon: 'shading_wire', mode: 'wireframe', label: 'Wireframe', description: 'Triangle edges' },
  { icon: 'shading_rendered', mode: 'rendered', label: 'Rendered', description: 'Scene materials and lighting' },
];

function primaryPhoneMapping(mappings: readonly PhoneMapping[]) {
  return mappings.find(mapping => mapping.controller.get().mode === 'pov')
    ?? mappings.find(mapping => mapping.controller.get().targetId === CAMERA_ID) ?? mappings[0];
}

export default function Viewport({ active = true, toolsHost, workflowRequest = 0, onWorkflowView }: { active?: boolean; toolsHost: HTMLDivElement | null; workflowRequest?: number; onWorkflowView?: (open: boolean) => void }) {
  const activeView = useRef(active);
  activeView.current = active;
  const wakeViewport = useRef<() => void>(() => {});
  const [renderMode, setRenderMode] = useState<RenderMode>('rendered');
  const renderModeRef = useRef<RenderMode>('rendered');
  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>('high');
  const previewQualityRef = useRef<PreviewQuality>('high');
  const host = useRef<HTMLDivElement>(null);
  const matchCamera = useRef<() => void>(() => {});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [propStatus, setPropStatus] = useState('');
  const [appearanceStatus, setAppearanceStatus] = useState('');
  const [environmentStatus, setEnvironmentStatus] = useState('');
  const [skyboxStatus, setSkyboxStatus] = useState('');
  const [frameScale, setFrameScale] = useState(1);
  const resizeCameraPreview = useRef<(scale: number, resetPosition?: boolean) => void>(() => {});
  const [desktopCameraId, setDesktopCameraId] = useState<string | null>(null);
  const desktopCameraRef = useRef<string | null>(null);
  const [splitRatio] = useState(.5);
  const splitRatioRef = useRef(.5);
  const [feedIds, setFeedIds] = useState<ViewportFeedId[] | null>(null);
  const [viewLayout, setViewLayout] = useState<ViewLayout | null>(null);
  const viewLayoutRef = useRef<ViewLayout | null>(null); viewLayoutRef.current = viewLayout;
  const feedIdsRef = useRef<ViewportFeedId[] | null>(null); feedIdsRef.current = feedIds;
  const [povTargetId, setPovTargetId] = useState('');
  const povTargetRef = useRef('');
  const focusPovInput = useRef<() => void>(() => {});
  const state = useStudioFields('project', 'camera', 'phoneControl', 'selectionActive', 'objectId', 'preview', 'exporting', 'directorPicking', 'mode', 'cameraTargetEditing', 'playing');
  const bodyCaptureActive = useSyncExternalStore(bodyCapture.subscribe, () => bodyCapture.get().active);
  const mappings = usePhoneMappings();
  const liveMappings = mappings.filter(mapping => mapping.controller.get().aligned);
  const primaryMapping = primaryPhoneMapping(liveMappings);
  const phone = primaryMapping?.controller.get();
  const phonePov = state.phoneControl && phone?.mode === 'pov';
  const characters = state.project.objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const povTarget = characters.find(object => object.id === povTargetId) ?? characters.find(object => object.id === state.objectId) ?? characters[0];
  povTargetRef.current = povTarget?.id ?? '';
  const inPov = phonePov || !!feedIds?.includes('pov') && !!povTarget;
  const desktopCameras = sceneCameras(state.project);
  const desktopCamera = inPov ? desktopCameras.find(view => view.id === desktopCameraId) : undefined;
  const desktopReadOnly = !!desktopCamera && liveMappings.some(mapping => mapping.controller.get().targetId === desktopCamera.id);
  const showingPov = inPov && !desktopCamera;
  const recording = liveMappings.some(mapping => mapping.controller.get().recording);
  const monitors = state.phoneControl && !desktopCamera ? sceneCameras(state.project).filter(view => inPov || view.id !== phone?.targetId).slice(0, 3) : [];
  const selectedSceneCamera = getSceneCamera(state.project, state.objectId) ?? desktopCameras[0];
  const visibleFeeds: ViewportFeedId[] = feedIds ?? (phonePov ? ['pov', ...(desktopCamera ? [`camera:${desktopCamera.id}` as const] : [])] : state.camera === 'shot' && selectedSceneCamera ? [`camera:${selectedSceneCamera.id}`] : ['editor']);
  const mappingPane = feedIds?.includes('mapping') ? viewportFeedPanes(1, 1, visibleFeeds, splitRatio).find(pane => pane.id === 'mapping') : undefined;
  const retainedMappingPane = useRef<{ projectId: string; pane?: ViewportFeedPane }>({ projectId: state.project.id });
  if (retainedMappingPane.current.projectId !== state.project.id) retainedMappingPane.current = { projectId: state.project.id };
  if (mappingPane) retainedMappingPane.current.pane = mappingPane;
  const mappingDisplay = mappingPane ?? retainedMappingPane.current.pane;
  const sensorMapping = mappings.find(mapping => mapping.controller.get().connected && mapping.controller.get().mode === 'pov') ?? mappings.find(mapping => mapping.controller.get().connected) ?? mappings[0];
  const changeLayout = (next: ViewLayout) => {
    setViewLayout(next); setFeedIds([...new Set(layoutGeometry(next).panes.map(pane => pane.id))]);
    wakeViewport.current();
  };
  const handledWorkflowRequest = useRef(0);
  useEffect(() => {
    if (!workflowRequest || workflowRequest === handledWorkflowRequest.current) return;
    handledWorkflowRequest.current = workflowRequest;
    const layout = viewLayoutRef.current ?? layoutFromFeeds(feedIdsRef.current ?? visibleFeeds), first = layoutGeometry(layout).panes[0];
    changeLayout(updateLayout(layout, first.key, node => node.kind === 'view' ? { ...node, view: first.id === 'workflows' ? 'editor' : 'workflows' } : node));
  }, [workflowRequest]);
  const allWorkflow = visibleFeeds.every(id => id === 'workflows');
  useEffect(() => {
    if (!state.playing || !state.project.shots?.length || !feedIdsRef.current) return;
    const layout = viewLayoutRef.current ?? layoutFromFeeds(feedIdsRef.current);
    const pane = layoutGeometry(layout).panes.find(pane => pane.id === 'editor' || pane.id.startsWith('camera:'));
    if (pane && pane.id !== `camera:${CAMERA_ID}`) changeLayout(updateLayout(layout, pane.key, node => node.kind === 'view' ? { ...node, view: `camera:${CAMERA_ID}`, cameraId: CAMERA_ID } : node));
  }, [state.playing, state.project.shots]);
  useEffect(() => { onWorkflowView?.(allWorkflow); }, [allWorkflow, onWorkflowView]);
  const switchMainView = (view: 'orbit' | 'shot', paneKey?: string) => {
    if (!feedIds && !paneKey) { void changeCameraView(view); return; }
    const layout = viewLayout ?? layoutFromFeeds(visibleFeeds), pane = layoutGeometry(layout).panes.find(pane => !paneKey || pane.key === paneKey);
    if (!pane) return;
    if (view === 'shot' && !desktopCameras.length) studio.addCamera();
    changeLayout(updateLayout(layout, pane.key, node => {
      if (node.kind !== 'view') return node;
      const cameraId = node.view.startsWith('camera:') ? node.view.slice(7) : node.cameraId;
      const target = desktopCameras.find(camera => camera.id === cameraId)?.id ?? selectedSceneCamera?.id ?? CAMERA_ID;
      return { ...node, cameraId: view === 'shot' ? target : cameraId, view: view === 'orbit' ? 'editor' : `camera:${target}` };
    }));
  };
  useEffect(() => { wakeViewport.current(); }, [active]);
  useEffect(() => { wakeViewport.current(); }, [feedIds, viewLayout, povTargetId]);
  useEffect(() => { setFeedIds(null); setViewLayout(null); setPovTargetId(''); }, [state.project.id]);
  useEffect(() => {
    const container = host.current!;
    let scheduler: ReturnType<typeof createFrameScheduler> | undefined;
    const invalidate = () => scheduler?.invalidate();
    let viewed = false;
    setLoading(true); setError('');
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
    catch { setError('This browser could not start WebGL. Enable hardware acceleration and reload.'); return; }
    const initialSize = container.getBoundingClientRect();
    renderer.setPixelRatio(editorPixelRatio(initialSize.width, initialSize.height, devicePixelRatio, false, previewQualityRef.current));
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
    const optics = createCameraOpticsRenderer(renderer);
    const propGeometry = createPrimitiveGeometryPool();
    const shading = createViewportShading();
    renderer.domElement.setAttribute('aria-label', 'Interactive 3D character viewport');
    renderer.domElement.tabIndex = 0; container.appendChild(renderer.domElement);
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#ffffff'); scene.fog = new THREE.Fog('#ffffff', 6, 18);
    const content = new THREE.Group(); scene.add(content);
    const camera = new THREE.PerspectiveCamera(38, 1, .05, 60); camera.position.set(3.1, 2.1, 5.2); camera.layers.enable(CAMERA_LOCK_GUIDE_LAYER);
    const orbit = new OrbitControls(camera, renderer.domElement); orbit.target.set(0, .95, 0); orbit.enableDamping = true; orbit.minDistance = .5; orbit.maxDistance = 16; orbit.maxPolarAngle = Math.PI * .49;
    orbit.update();
    const shot = createShotCamera(scene);
    const shots = new Map([[CAMERA_ID, shot]]);
    const povCameras = new Map<string, THREE.PerspectiveCamera>();
    const desktopPov = createDesktopPov(), desktopPovCamera = new THREE.PerspectiveCamera(65, SHOT_ASPECT, .03, 60);
    let inputPaneKey = '', activeEditorKey = '';
    const editorViews = new Map<string, { camera: THREE.PerspectiveCamera; target: THREE.Vector3 }>();
    let inputFeed: ViewportFeedId = 'pov', povDragging = false, offlineActivityUntil = 0, desktopPovAuthored = '';
    let feedPanes: ViewportFeedPane[] = [];
    const animatedFeeds = new Map<ViewportFeedId, ViewportFeedPane>();
    const reviewCameras = new Map<string, THREE.PerspectiveCamera>();
    const cameraDrafts = createDesktopCameraDrafts();
    const playbackCameraDrafts = createDesktopCameraDrafts();
    let playbackCameraProject: Project | undefined;
    let cameraInputActive = true, splitCameraShare = 0, lastSplitCameraId: string | null = null;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let desktopProjectId = studio.get().project.id;
    function livePhones() { return phoneMappings.get().filter(mapping => mapping.controller.get().aligned); }
    function independentCameras() {
      const phones = livePhones();
      return sceneCameras(studio.get().project).filter(view => !phones.some(mapping => mapping.controller.get().targetId === view.id));
    }
    function selectDesktopCamera(id: string | null) {
      const changed = desktopCameraRef.current !== id;
      desktopCameraRef.current = id; cameraInputActive = !!id; setDesktopCameraId(id);
      if (id && changed) setPreviewScale(1, true);
    }
    let splitPovId: string | null = null;
    let knownSceneCameraIds = new Set<string>();
    function syncPovSplit() {
      const povId = studio.get().phoneControl ? livePhones().find(mapping => mapping.controller.get().mode === 'pov')?.id ?? null : null;
      const cameras = sceneCameras(studio.get().project);
      const addedCamera = cameras.some(view => !knownSceneCameraIds.has(view.id));
      if (povId && (povId !== splitPovId || addedCamera) && !desktopCameraRef.current) {
        const target = independentCameras()[0] ?? cameras[0];
        if (target) selectDesktopCamera(target.id);
      }
      splitPovId = povId;
      knownSceneCameraIds = new Set(cameras.map(view => view.id));
    }
    function syncCameras(project: Project, time: number) {
      const ids = new Set(sceneCameras(project).map(view => view.id));
      for (const [id, view] of shots) if (id !== CAMERA_ID && !ids.has(id)) { void environment.releaseView(renderer, view.camera); optics.release(view.camera); view.dispose(); shots.delete(id); }
      for (const id of ids) { if (!shots.has(id)) shots.set(id, createShotCamera(scene, id)); shots.get(id)!.sync(project, time); }
    }
    function selectedCameraId() { return desktopCameraRef.current ?? studio.get().objectId; }
    function selectedCamera() { return shots.get(selectedCameraId()) ?? shot; }
    function liveLockTarget(id: string, project: Project) {
      const lock = getSceneCamera(project, id)?.cameraLock, model = lock && models.get(lock.targetId);
      if (!lock || !model?.root.visible) return undefined;
      model.root.updateWorldMatrix(true, false);
      return model.root.localToWorld(new THREE.Vector3(...lock.offset)).toArray() as Vec3;
    }
    function hideCameras() { shots.forEach(view => view.show(false, view.lockGuide.group.visible)); }
    function editorPose() { return { position: camera.position.toArray() as Vec3, rotation: fromQuaternion(camera.quaternion) }; }
    function enterCamera(preferredId = studio.get().objectId) {
      blur();
      if (studio.get().phoneControl) {
        if (!livePhones().some(mapping => mapping.controller.get().mode === 'pov')) return;
        const available = independentCameras();
        let target: ReturnType<typeof getSceneCamera> = getSceneCamera(studio.get().project, preferredId) ?? available[0] ?? sceneCameras(studio.get().project)[0];
        if (!target) {
          if (livePhones().some(mapping => mapping.controller.get().recording)) { studio.patch({ status: 'Add a scene camera after the take finishes.' }); return; }
          try { const id = studio.addSceneCamera(); target = getSceneCamera(studio.get().project, id); }
          catch (error) { studio.patch({ status: (error as Error).message }); return; }
        }
        if (!target) return;
        selectDesktopCamera(target.id);
        syncCameras(studio.get().project, studio.get().time);
        studio.patch({ selectionActive: false });
        renderer.domElement.focus({ preventScroll: true });
        return;
      }
      const project = studio.get().project;
      if (!isSceneCamera(project, preferredId) && !project.camera) {
        const cameras = sceneCameras(project);
        if (cameras.length >= MAX_SCENE_CAMERAS && preferredId !== CAMERA_ID) preferredId = cameras[0].id;
        else studio.addCamera(editorPose());
      }
      const objectId = isSceneCamera(studio.get().project, preferredId) ? preferredId : CAMERA_ID;
      syncCameras(studio.get().project, studio.get().time);
      studio.patch({ camera: 'shot', objectId, selected: 'model', channel: 'position', mode: 'translate', selectionActive: false });
      renderer.domElement.focus({ preventScroll: true });
    }
    matchCamera.current = () => {
      studio.begin();
      if (!isSceneCamera(studio.get().project, studio.get().objectId)) studio.addCamera(editorPose());
      studio.cameraPose(editorPose(), studio.get().objectId); studio.end();
      enterCamera();
    };
    const ambient = new THREE.HemisphereLight('#ffffff', '#b5b2a9', 2.1); scene.add(ambient);
    const keyLight = new THREE.DirectionalLight('#fff2db', 3.4); keyLight.position.set(3, 6, 4); keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048); keyLight.shadow.camera.left = -7; keyLight.shadow.camera.right = 7; keyLight.shadow.camera.top = 7; keyLight.shadow.camera.bottom = -7; keyLight.shadow.bias = -.0004; scene.add(keyLight);
    const rim = new THREE.DirectionalLight('#b0c7ba', 2); rim.position.set(-3, 3, -3); scene.add(rim);
    const sceneLights = { ambient, key: keyLight, rim };
    const groundGeometry = new THREE.PlaneGeometry(80, 80);
    const groundMaterial = new THREE.MeshStandardMaterial({ color: '#e6e4df', roughness: 1 });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial); ground.rotation.x = -Math.PI / 2; ground.position.y = -.015; ground.receiveShadow = true; scene.add(ground);
    const grid = new THREE.GridHelper(40, 80, '#b5b4ae', '#d1d0c9'); grid.position.y = -.009; scene.add(grid);
    const skybox = createSkyboxController(scene, ground, message => { setSkyboxStatus(message); invalidate(); });
    const environment = createEnvironmentController(scene, ground, message => { setEnvironmentStatus(message); invalidate(); });
    const placement = new THREE.Mesh(new THREE.RingGeometry(.1, .15, 40), new THREE.MeshBasicMaterial({ color: '#b45122', side: THREE.DoubleSide, depthTest: false }));
    placement.rotation.x = -Math.PI / 2; placement.renderOrder = 100; placement.visible = false; scene.add(placement);
    const models = new Map<string, Mannequin>();
    const modelLoads = new Map<string, { assetId?: string; promise: Promise<Mannequin> }>();
    const failedModels = new Map<string, string | undefined>();
    const wantedModels = new Map(studio.get().project.objects.filter(object => object.kind === 'humanoid').map(object => [object.id, object.modelAssetId]));
    const props = new Map<string, ReturnType<typeof createProp>>();
    const appearanceLoads = new WeakMap<Mannequin, string | undefined>();
    let lastObjects: Project['objects'] | null = null;
    let sampledProject: Project | undefined, sampleScene: ReturnType<typeof createSceneSampler>;
    function ensureModel(id: string, assetId = wantedModels.get(id)) {
      const ready = models.get(id); if (ready && ready.assetId === assetId) return Promise.resolve(ready);
      const pending = modelLoads.get(id); if (pending && pending.assetId === assetId) return pending.promise;
      const load = createMannequin(assetId).then(model => {
        if (disposed || modelLoads.get(id)?.promise !== load || !wantedModels.has(id) || wantedModels.get(id) !== assetId) { model.dispose(); return model; }
        model.root.userData.objectId = id;
        model.meshes.forEach(mesh => { mesh.userData.objectId = id; });
        model.markers.forEach(marker => { marker.userData.objectId = id; });
        models.set(id, model); content.add(model.root); scene.add(model.helper); lastProject = null; lastObjects = null; lastSelection = ''; sizedSelection = '';
        failedModels.delete(id);
        if (!failedModels.size) setError('');
        invalidate();
        return model;
      }).catch(error => {
        if (!disposed && modelLoads.get(id)?.promise === load && wantedModels.has(id) && wantedModels.get(id) === assetId) {
          failedModels.set(id, assetId); setError(id === HUMANOID_ID ? 'The humanoid could not load. Reload to try again.' : 'A humanoid could not load. Reload to try again.');
        }
        throw error;
      }).finally(() => { if (modelLoads.get(id)?.promise === load) modelLoads.delete(id); });
      modelLoads.set(id, { assetId, promise: load }); return load;
    }
    function syncObjects(project: Project, time: number) {
      ({ project, time } = shotPlayback(project, time));
      syncCameras(project, time);
      if (sampledProject !== project) { sampledProject = project; sampleScene = createSceneSampler(project); }
      const pose = sampleScene(time);
      // Project edits replace the object list. Playback only changes time, so
      // asset reconciliation and material updates stay outside the pose loop.
      if (lastObjects !== project.objects) {
        lastObjects = project.objects;
        const currentObjects = new Map(project.objects.map(object => [object.id, object]));
        wantedModels.clear(); project.objects.filter(object => object.kind === 'humanoid').forEach(object => wantedModels.set(object.id, object.modelAssetId));
        for (const [id, assetId] of failedModels) if (!wantedModels.has(id) || wantedModels.get(id) !== assetId) { failedModels.delete(id); if (!failedModels.size) setError(''); }
        for (const [id, prop] of props) if (currentObjects.get(id)?.kind !== 'box') { content.remove(prop.root); prop.dispose(); props.delete(id); }
        for (const [id, model] of models) if (currentObjects.get(id)?.kind !== 'humanoid' || currentObjects.get(id)?.modelAssetId !== model.assetId) {
          if (studio.get().objectId === id) transform.detach();
          content.remove(model.root); scene.remove(model.helper); model.dispose(); models.delete(id); lastSelection = ''; sizedSelection = '';
        }
        for (const object of project.objects) {
          if (object.kind === 'humanoid') {
            const model = models.get(object.id);
            const pending = modelLoads.get(object.id), failed = failedModels.has(object.id) && failedModels.get(object.id) === object.modelAssetId;
            if (!model && (!pending || pending.assetId !== object.modelAssetId) && !failed) void ensureModel(object.id, object.modelAssetId).catch(() => {});
            if (!model) continue;
            model.root.visible = !object.hidden;
            model.appearance.update(object.appearance);
            if (appearanceLoads.get(model) !== object.appearance?.textureAssetId) {
              appearanceLoads.set(model, object.appearance?.textureAssetId);
              // Texture completion wakes an ordinary scene that has gone idle.
              if (object.appearance?.textureAssetId) void model.appearance.ready(object.appearance).then(invalidate, invalidate);
            }
          } else {
            let prop = props.get(object.id);
            if (!prop || prop.signature !== propSignature(object)) {
              if (prop) { content.remove(prop.root); prop.dispose(); }
              prop = createProp(object, propGeometry); content.add(prop.root); props.set(object.id, prop);
              void prop.ready.then(() => { if (!disposed && props.get(object.id) === prop) { lastProject = null; lastSelection = ''; sizedSelection = ''; invalidate(); } }).catch(() => { if (!disposed) { lastProject = null; invalidate(); } });
              lastSelection = ''; sizedSelection = '';
            }
            prop.resize(object.dimensions); prop.root.visible = !object.hidden;
          }
        }
      }
      for (const object of project.objects) {
        const model = object.kind === 'humanoid' ? models.get(object.id) : undefined;
        const root = model?.root ?? props.get(object.id)?.root;
        if (!root) continue;
        root.position.fromArray(pose('model', 'position', object.id));
        root.quaternion.copy(toQuaternion(pose('model', 'rotation', object.id)));
        root.scale.fromArray(pose('model', 'scale', object.id));
        if (object.kind === 'humanoid' && model) {
          root.scale.multiply(new THREE.Vector3(...object.dimensions.map((value, index) => value / HUMANOID_DIMENSIONS[index]) as Vec3));
          for (const id of model.bones.keys()) model.setJointPose(id, pose(id, 'rotation', object.id));
          model.setHipsOffset(pose('hips', 'position', object.id));
        }
      }
      const visibleProps = project.objects.filter(object => object.kind === 'box' && !object.hidden).map(object => props.get(object.id)!);
      setPropStatus(visibleProps.find(prop => prop.error)?.error ?? (visibleProps.some(prop => !prop.loaded) ? 'Loading object models...' : ''));
    }
    function selectedModel() { return models.get(studio.get().objectId); }
    const unregisterPov = registerPhonePovAnchor(async objectId => {
      const before = studio.get();
      const object = before.project.objects.find(object => object.id === objectId && object.kind === 'humanoid' && !object.hidden);
      if (!object) throw new Error('Select a visible humanoid for POV.');
      const model = await ensureModel(objectId, object.modelAssetId);
      if (disposed || before.project !== studio.get().project || before.time !== studio.get().time) throw new Error('The scene changed while preparing POV. Set the starting pose again.');
      syncObjects(before.project, before.time);
      const parent = new THREE.Quaternion();
      for (const id of ['hips', 'spine', 'chest', 'neck']) parent.multiply(toQuaternion(sample(before.project, id, 'rotation', before.time, objectId)));
      const eye = model.getPartBounds('head').getCenter(new THREE.Vector3());
      if (!Number.isFinite(eye.x + eye.y + eye.z)) throw new Error('This character has no usable head for POV.');
      model.root.worldToLocal(eye);
      return { position: model.root.position.toArray() as Vec3, rotation: sample(before.project, 'model', 'rotation', before.time, objectId),
        headRotation: sample(before.project, 'head', 'rotation', before.time, objectId), parentRotation: fromQuaternion(parent),
        eyeOffset: eye.toArray() as Vec3, scale: model.root.scale.toArray() as Vec3 };
    });
    const unregisterHands = registerPhoneHandPose((objectId, pose, targets) => {
      const model = models.get(objectId);
      return model ? applyHandIk(model, pose, targets) : pose.joints ?? {};
    });
    const unregisterBody = registerBodyPoseSolver((objectId, observation, project, time) => {
      const model = models.get(objectId);
      if (!model) return undefined;
      model.root.position.fromArray(sample(project, 'model', 'position', time, objectId));
      model.root.quaternion.copy(toQuaternion(sample(project, 'model', 'rotation', time, objectId)));
      model.root.scale.fromArray(sample(project, 'model', 'scale', time, objectId));
      const object = project.objects.find(object => object.id === objectId)!;
      model.root.scale.multiply(new THREE.Vector3(...object.dimensions.map((value, index) => value / HUMANOID_DIMENSIONS[index]) as Vec3));
      for (const id of model.bones.keys()) model.setJointPose(id, sample(project, id, 'rotation', time, objectId));
      model.setHipsOffset(sample(project, 'hips', 'position', time, objectId)); model.root.updateMatrixWorld(true);
      const joints = model.retargetBody(observation);
      // The solver only supplies rotations; the normal scene sampler owns rendering.
      lastProject = null; invalidate();
      return joints;
    });
    const unregisterHandFrame = registerPhoneHandFrame((objectId, side, time) => {
      const model = models.get(objectId);
      return model && readPovHandFrame(model, side, time);
    });
    const unregisterBodyContact = registerBodyContactSampler((objectId, joints, project, time) => {
      const model = models.get(objectId);
      if (!model) return [];
      for (const [id, rotation] of Object.entries(joints)) model.setJointPose(id, rotation);
      model.setHipsOffset(sample(project, 'hips', 'position', time, objectId));
      model.root.updateMatrixWorld(true);
      return ['hand.L', 'hand.R'].map(id => model.getPartBounds(id).getCenter(new THREE.Vector3()).toArray() as Vec3);
    });
    function selectedRoot() { return isSceneCamera(studio.get().project, studio.get().objectId) ? selectedCamera().camera : selectedModel()?.root ?? props.get(studio.get().objectId)?.root; }

    const transform = new TransformControls(camera, renderer.domElement); transform.setSize(.8); scene.add(transform.getHelper());
    // Route public pointer methods ourselves so gizmo rays use the Editor pane's bounds.
    transform.disconnect();
    renderer.domElement.style.touchAction = 'none';
    const partBounds = new THREE.Box3(), partSize = new THREE.Vector3(), pivotPosition = new THREE.Vector3();
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
    let sizedSelection = '', partDiameter = .3;
    let rotationPath: Vec3[] | null = null;
    let refinementBase: Vec3[] | null = null;
    let dragging = false, disposed = false, frameRequest = -1, lastSelection = '', lastMode = '', lastSpace = '', lastTime = -1, lastProject: unknown = null;
    let editSource: Project | null = null, editId: string | null = null, editView: Project | null = null;
    const unregisterNavigation = registerCameraNavigation(async (view, cameraId) => {
      if (disposed) return;
      // Main-camera phone alignment also uses this navigation path.
      if (view === 'shot' && cameraId === CAMERA_ID && studio.get().phoneControl && !studio.get().project.camera) {
        if (livePhones().some(mapping => mapping.controller.get().recording)) throw new Error('Finish the current take before adding a camera.');
        studio.addCamera(editorPose());
      }
      if (view === 'shot') enterCamera(cameraId);
      else {
        blur();
        if (studio.get().phoneControl) { selectDesktopCamera(null); return; }
        if (view === 'orbit' && isSceneCamera(studio.get().project, studio.get().objectId) && camera.position.distanceTo(selectedCamera().camera.position) < 1) {
          orbit.target.copy(selectedCamera().camera.position); camera.position.copy(orbit.target).add(new THREE.Vector3(3, 1.5, 4)); orbit.update();
        }
        studio.patch({ camera: view, selectionActive: false });
      }
    });
    const modelReady = ensureModel(HUMANOID_ID).then(() => {
      if (disposed) return;
      lastTime = -1; lastProject = null; frameRequest = -1;
      setLoading(false); invalidate();
    }).catch(() => {
      if (!disposed) setLoading(false);
    });
    transform.addEventListener('mouseDown', () => {
      dragging = true; studio.patch({ playing: false }); studio.begin();
      const s = studio.get();
      if (s.cameraTargetEditing) { rotationPath = null; refinementBase = null; return; }
      const view = clipPreview(s.project, s.editingClip), clip = clipAt(view, s.time, s.objectId);
      rotationPath = s.channel === 'rotation' ? rotationPathTo(view, s.selected, s.time, s.objectId) : null;
      const existing = (clip?.tracks ?? view.tracks).find(t => t.objectId === s.objectId && t.target === s.selected && t.channel === 'rotation')?.keys
        .some(k => Math.abs(k.time - (clip ? clipSourceTime(clip, s.time) : s.time)) < 1 / 60);
      refinementBase = existing && rotationPath && rotationPath.length > 1 ? rotationPath : null;
      if (refinementBase) rotationPath = [[...refinementBase[refinementBase.length - 1]]];
    });
    transform.addEventListener('mouseUp', () => {
      if (dragging) { dragging = false; rotationPath = null; refinementBase = null; studio.end(); lastTime = -1; lastProject = null; invalidate(); }
    });
    transform.addEventListener('change', invalidate);
    orbit.addEventListener('change', invalidate);
    transform.addEventListener('objectChange', () => {
      if (!dragging || !transform.object) return;
      const s = studio.get(), object = transform.object, model = selectedModel();
      if (s.cameraTargetEditing) {
        const lock = getSceneCamera(s.project, s.objectId)?.cameraLock, target = lock && models.get(lock.targetId);
        if (target) {
          target.root.updateWorldMatrix(true, false);
          studio.moveCameraLockPoint(s.objectId, target.root.worldToLocal(object.getWorldPosition(new THREE.Vector3())).toArray() as Vec3);
        }
        return;
      }
      let value = s.channel === 'rotation' ? (s.selected === 'model' ? fromQuaternion(object.quaternion) : model!.readJointPose(s.selected)) : (s.channel === 'position' ? object.position.toArray() : object.scale.toArray()) as Vec3;
      if (s.channel === 'rotation' && rotationPath) {
        const previous = rotationPath[rotationPath.length - 1];
        const startRotation = toQuaternion(previous), endRotation = toQuaternion(value);
        const distance = startRotation.angleTo(endRotation);
        if (distance < 1e-7) return;
        const steps = Math.max(1, Math.ceil(distance / THREE.MathUtils.degToRad(10)));
        if (rotationPath.length + steps > MAX_ROTATION_PATH_POINTS) {
          if (s.selected === 'model') object.quaternion.copy(startRotation);
          else model!.setJointPose(s.selected, previous);
          studio.patch({ status: 'This rotation path is full. Add another keyframe to continue.' });
          return;
        }
        // Small consecutive samples retain the actual arc, even across full turns.
        for (let step = 1; step <= steps; step++) {
          value = unwrapRotation(fromQuaternion(startRotation.clone().slerp(endRotation, step / steps)), rotationPath[rotationPath.length - 1]);
          rotationPath.push(value);
        }
      }
      const selectedObject = s.project.objects.find(candidate => candidate.id === s.objectId);
      if (s.channel === 'scale' && selectedObject?.kind === 'humanoid') value = value.map((v, i) => v / (selectedObject.dimensions[i] / HUMANOID_DIMENSIONS[i])) as Vec3;
      if (s.channel === 'scale') value.forEach((v, i) => value[i] = Math.max(.05, Math.min(10, v)));
      const route = refinementBase ? refineRotationPath(refinementBase, value) : rotationPath;
      studio.setTransformValue(value, s.channel === 'rotation' ? route ?? undefined : undefined, true);
    });
    const ray = new THREE.Raycaster(), pointer = new THREE.Vector2(), start = new THREE.Vector2();
    let holding = false, piloting = false, pilotIsLive = false, pilotIsPlayback = false, previewPanning = false;
    const keys = new Set<string>();
    const movementKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
    const povKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ShiftLeft', 'ShiftRight']);
    function canWalkPov() {
      const s = studio.get(), target = povTargetRef.current;
      return document.activeElement === renderer.domElement && inputFeed === 'pov' && !!feedIdsRef.current?.includes('pov') && !!target && !s.exporting && !s.playing && !s.preview
        && !livePhones().some(mapping => mapping.controller.get().targetId === target);
    }
    function canPilot() {
      const s = studio.get();
      return !s.exporting && !s.preview
        && (feedIdsRef.current ? inputFeed.startsWith('camera:') && !!desktopCameraRef.current && independentCameras().some(view => view.id === desktopCameraRef.current)
        : s.phoneControl ? cameraInputActive && !!desktopCameraRef.current && livePhones().some(mapping => mapping.controller.get().mode === 'pov')
          && independentCameras().some(view => view.id === desktopCameraRef.current) : s.camera === 'shot');
    }
    function flushCameraDrafts() {
      if (!cameraDrafts.size) return;
      const s = studio.get();
      cameraDrafts.flush(s.project.id, independentCameras().map(view => view.id), s.playing || livePhones().some(mapping => mapping.controller.get().recording), (id, pose, time) => {
        studio.begin();
        try { studio.cameraPose(pose, id, time); }
        finally { studio.end(); }
      });
    }
    function discardPlaybackCameraDrafts() { playbackCameraDrafts.clear(); playbackCameraProject = undefined; }
    function flushPlaybackCameraDrafts() {
      if (!playbackCameraDrafts.size) return;
      const s = studio.get();
      // Undo, imports and other scene edits must not receive a pending playback pose.
      if (s.preview || s.exporting || playbackCameraProject !== s.project) { discardPlaybackCameraDrafts(); return; }
      playbackCameraDrafts.flush(s.project.id, independentCameras().map(view => view.id), s.playing || livePhones().some(mapping => mapping.controller.get().recording), (id, pose) => {
        const clip = clipAt(s.project, s.time, id);
        const time = clip ? Math.min(s.time, clip.start + clip.duration) : s.time;
        studio.begin();
        try { studio.cameraPose(pose, id, time); }
        finally { studio.end(); }
      });
      if (!playbackCameraDrafts.size) playbackCameraProject = undefined;
    }
    function moveCamera(target: THREE.Camera, dt: number) {
      const speed = dt * (keys.has('ShiftLeft') ? 4 : 1.7);
      if (keys.has('KeyW')) target.translateZ(-speed); if (keys.has('KeyS')) target.translateZ(speed);
      if (keys.has('KeyA')) target.translateX(-speed); if (keys.has('KeyD')) target.translateX(speed);
      if (keys.has('KeyQ')) target.position.y -= speed; if (keys.has('KeyE')) target.position.y += speed;
    }
    function beginPilot() {
      if (piloting) return;
      pilotIsLive = studio.get().phoneControl;
      pilotIsPlayback = studio.get().playing;
      if (!pilotIsLive && !pilotIsPlayback) studio.begin();
      piloting = true;
    }
    function endPilot() {
      if (!piloting) return;
      piloting = false;
      if (pilotIsLive && !pilotIsPlayback) flushCameraDrafts(); else if (!pilotIsPlayback) studio.end();
    }
    function savePilot() {
      const target = selectedCamera().camera, id = selectedCameraId(), s = studio.get();
      const lock = getSceneCamera(s.project, id)?.cameraLock;
      const rotation = new THREE.Euler().setFromQuaternion(target.quaternion, 'YXZ');
      if (lock?.mode === 'orbit') {
        const authored = new THREE.Euler().setFromQuaternion(toQuaternion(sample(s.project, 'model', 'rotation', s.time, id)), 'YXZ');
        if (lock.yaw) rotation.y = authored.y;
        if (lock.pitch) rotation.x = authored.x;
      }
      const pose = { position: target.position.toArray() as Vec3,
        rotation: unwrapRotation(fromQuaternion(new THREE.Quaternion().setFromEuler(rotation)), sample(s.project, 'model', 'rotation', s.time, id)) };
      if (s.playing) {
        playbackCameraProject = s.project;
        playbackCameraDrafts.stage(s.project.id, id, pose, s.time);
      } else if (pilotIsLive) cameraDrafts.stage(s.project.id, id, pose, s.time);
      else studio.cameraPose(pose, id);
      selectedCamera().applyLock(s.project, s.time, liveLockTarget(id, s.project));
    }
    function pointerDown(event: PointerEvent) {
      start.set(event.clientX, event.clientY);
      renderer.domElement.focus({ preventScroll: true });
      if (feedIdsRef.current) {
        const bounds = container.getBoundingClientRect();
        const pane = feedPanes.find(pane => (!!viewLayoutRef.current || feedIdsRef.current!.includes(pane.id)) && event.clientX >= bounds.left + pane.x && event.clientX < bounds.left + pane.x + pane.width && event.clientY >= bounds.top + pane.y && event.clientY < bounds.top + pane.y + pane.height);
        inputPaneKey = pane?.key ?? '';
        if (pane?.id === 'editor' && pane.key && pane.key !== activeEditorKey) {
          const previous = editorViews.get(activeEditorKey); if (previous) { previous.camera.copy(camera); previous.target.copy(orbit.target); }
          const saved = editorViews.get(pane.key); if (saved) { camera.copy(saved.camera); orbit.target.copy(saved.target); orbit.update(); }
          activeEditorKey = pane.key;
        }
        blur(); inputFeed = pane?.id ?? (feedIdsRef.current.includes(inputFeed) ? inputFeed : feedIdsRef.current[0]);
        orbit.enabled = inputFeed === 'editor' && !studio.get().phoneControl;
        if (inputFeed.startsWith('camera:')) selectDesktopCamera(inputFeed.slice(7));
        cameraInputActive = inputFeed.startsWith('camera:');
        if (canWalkPov() && event.button === 0) { povDragging = true; renderer.domElement.setPointerCapture(event.pointerId); invalidate(); return; }
        if (inputFeed === 'pov' || inputFeed === 'mapping' || inputFeed === 'phone') return;
      }
      if (desktopCameraRef.current && !feedIdsRef.current) {
        if (!inCameraPane(event.clientX, event.clientY)) { blur(); cameraInputActive = false; return; }
        cameraInputActive = true;
      }
      const gizmoPointer = editorPointer(event);
      if (gizmoPointer && transform.object) {
        transform.pointerHover(gizmoPointer); transform.pointerDown(gizmoPointer);
        if (transform.dragging) { renderer.domElement.setPointerCapture(event.pointerId); orbit.enabled = false; invalidate(); return; }
      } else transform.axis = null;
      if (canPilot() && event.button === 1) {
        event.preventDefault(); previewPanning = true; renderer.domElement.setPointerCapture(event.pointerId); invalidate(); return;
      }
      if (canPilot() && event.button === 0 && !transform.axis) {
        holding = true; renderer.domElement.setPointerCapture(event.pointerId);
        beginPilot();
      }
      invalidate();
    }
    function pointerMove(event: PointerEvent) {
      if (povDragging && canWalkPov()) { desktopPov.aim(-event.movementX * .004, -event.movementY * .004); invalidate(); return; }
      if (previewPanning) {
        if (!canPilot()) { previewPanning = false; return; }
        event.preventDefault(); moveCameraPreview(event.movementX, event.movementY); return;
      }
      const gizmoPointer = editorPointer(event, dragging);
      if (gizmoPointer && transform.object) {
        if (dragging) transform.pointerMove(gizmoPointer); else transform.pointerHover(gizmoPointer);
      } else if (!dragging) transform.axis = null;
      if (!canPilot() || !holding || dragging) return;
      const activeCamera = selectedCamera().camera;
      const lock = getSceneCamera(studio.get().project, selectedCameraId())?.cameraLock;
      if (lock?.mode === 'orbit') {
        const target = liveLockTarget(selectedCameraId(), studio.get().project);
        if (target) activeCamera.position.fromArray(orbitCameraPosition(activeCamera.position.toArray(), target, lock.orbitAxis, -event.movementX * .004));
      }
      const look = new THREE.Euler().setFromQuaternion(activeCamera.quaternion, 'YXZ');
      if (lock?.mode !== 'orbit') look.y -= event.movementX * .004;
      if (lock?.mode !== 'orbit' || !lock.pitch) look.x = THREE.MathUtils.clamp(look.x - event.movementY * .004, -1.5, 1.5);
      activeCamera.quaternion.setFromEuler(look);
      savePilot();
    }
    function pointerUp(event: PointerEvent) {
      const wasTransformDragging = transform.dragging;
      transform.pointerUp(editorPointer(event, true));
      const wasPovDragging = povDragging; povDragging = false;
      holding = false; previewPanning = false;
      if (![...keys].some(key => movementKeys.has(key))) endPilot();
      if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
      if (wasTransformDragging || wasPovDragging || feedIdsRef.current && inputFeed !== 'editor') return;
      if (studio.get().phoneControl || studio.get().exporting || !feedIdsRef.current && studio.get().camera === 'shot' || studio.get().preview || dragging || transform.axis || start.distanceTo(new THREE.Vector2(event.clientX, event.clientY)) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect(), pane = feedIdsRef.current ? feedPanes.find(pane => pane.id === 'editor' && (!inputPaneKey || pane.key === inputPaneKey)) : undefined;
      if (pane) { camera.aspect = pane.width / pane.height; camera.updateProjectionMatrix(); }
      pointer.set((event.clientX - rect.left - (pane?.x ?? 0)) / (pane?.width ?? rect.width) * 2 - 1, -(event.clientY - rect.top - (pane?.y ?? 0)) / (pane?.height ?? rect.height) * 2 + 1); ray.setFromCamera(pointer, camera);
      if (studio.get().directorPicking) {
        const point = environment.placement(ray);
        if (point && Math.abs(point.x) <= 20 && Math.abs(point.z) <= 20) studio.patch({ directorPlacement: [point.x, point.y, point.z], directorPicking: false, status: 'Placement point set. Tell the director what belongs here.' });
        return;
      }
      ray.layers.set(CAMERA_LOCK_GUIDE_LAYER);
      const targetHit = ray.intersectObjects([...shots.values()].filter(view => view.lockGuide.target.visible && view.lockGuide.group.visible).map(view => view.lockGuide.target), false)[0];
      ray.layers.set(0);
      if (targetHit) {
        studio.selectObject(targetHit.object.userData.cameraLockTargetId);
        studio.patch({ cameraTargetEditing: true, mode: 'translate', channel: 'position', selectionActive: true });
        return;
      }
      const humanoidMeshes = [...models.values()].filter(model => model.root.visible).flatMap(model => studio.get().showRig && studio.get().selectionActive ? [...model.markers.values(), ...model.meshes] : model.meshes);
      const hits = ray.intersectObjects([...humanoidMeshes, ...[...props.values()].filter(p => p.root.visible).flatMap(p => p.meshes), ...[...shots.values()].filter(view => view.body.visible).map(view => view.body)], false);
      if (hits[0]) {
        const propId = hits[0].object.userData.objectId;
        const model = typeof propId === 'string' ? models.get(propId) : undefined;
        if (model) { const id = model.pickJoint(hits[0]); if (id) { studio.patch({ objectId: propId }); studio.select(id); } else studio.patch({ selectionActive: false }); }
        else if (propId) studio.selectObject(propId);
      } else studio.patch({ selectionActive: false });
    }
    function editorPointer(event: PointerEvent, allowOutside = false): PointerEvent | null {
      const s = studio.get();
      if (s.phoneControl || s.exporting || s.preview || s.playing || !feedIdsRef.current && s.camera === 'shot') return null;
      const rect = renderer.domElement.getBoundingClientRect(), pane = feedIdsRef.current ? feedPanes.find(pane => pane.id === 'editor' && (!inputPaneKey || pane.key === inputPaneKey)) : undefined;
      if (feedIdsRef.current && !pane) return null;
      const x = event.clientX - rect.left - (pane?.x ?? 0), y = event.clientY - rect.top - (pane?.y ?? 0);
      const width = pane?.width ?? rect.width, height = pane?.height ?? rect.height;
      if (!width || !height || !allowOutside && (x < 0 || x > width || y < 0 || y > height)) return null;
      if (pane) { camera.aspect = width / height; camera.updateProjectionMatrix(); }
      // Three's public methods consume an NDC pointer with a button, despite the PointerEvent type.
      return { x: x / width * 2 - 1, y: -y / height * 2 + 1, button: event.button } as unknown as PointerEvent;
    }
    function keyDown(e: KeyboardEvent) {
      if (!activeView.current || studio.get().exporting || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest('input,textarea,select,button,[contenteditable="true"],[role="dialog"],[role="separator"]')) return;
      if (canWalkPov() && povKeys.has(e.code)) { e.preventDefault(); e.stopImmediatePropagation(); keys.add(e.code); offlineActivityUntil = performance.now() + 700; invalidate(); return; }
      if (studio.get().phoneControl && !canPilot()) return;
      if ((studio.get().phoneControl || studio.get().camera === 'shot') && movementKeys.has(e.code)) {
        if (!canPilot()) return;
        e.preventDefault(); e.stopImmediatePropagation(); beginPilot();
      }
      if (feedIdsRef.current && canPilot() && movementKeys.has(e.code)) { e.preventDefault(); e.stopImmediatePropagation(); beginPilot(); }
      keys.add(e.code);
      invalidate();
    }
    function keyUp(e: KeyboardEvent) { keys.delete(e.code); if (povKeys.has(e.code)) offlineActivityUntil = performance.now() + 700; if (!holding && ![...keys].some(key => movementKeys.has(key))) endPilot(); invalidate(); }
    function blur() { keys.clear(); desktopPov.release(); povDragging = false; holding = false; previewPanning = false; endPilot(); transform.pointerUp(null); if (dragging) { dragging = false; rotationPath = null; refinementBase = null; studio.end(); lastTime = -1; lastProject = null; } invalidate(); }
    focusPovInput.current = () => { blur(); inputFeed = 'pov'; renderer.domElement.focus({ preventScroll: true }); invalidate(); };
    function focusChanged(event: FocusEvent) { if (event.target !== renderer.domElement) blur(); }
    function visibility() { if (document.hidden) { studio.patch({ playing: false }); blur(); } refreshScheduling(); }
    renderer.domElement.addEventListener('pointerdown', pointerDown, true);
    renderer.domElement.addEventListener('pointermove', pointerMove);
    renderer.domElement.addEventListener('pointerup', pointerUp);
    renderer.domElement.addEventListener('pointercancel', blur);
    renderer.domElement.addEventListener('blur', blur);
    window.addEventListener('keydown', keyDown, true); window.addEventListener('keyup', keyUp); window.addEventListener('blur', blur); document.addEventListener('visibilitychange', visibility);
    document.addEventListener('focusin', focusChanged);
    let previewScale = 1, previewOffsetX = 0, previewOffsetY = 0;
    let editorWidth = container.clientWidth, editorHeight = container.clientHeight;
    let renderedPovWidth = -1;
    function updatePovWidth(width: number) {
      if (renderedPovWidth === width) return;
      renderedPovWidth = width;
      container.parentElement!.style.setProperty('--render-pov-width', `${width}px`);
    }
    function cameraPane(width: number, height: number) {
      if (feedIdsRef.current) return feedPanes.find(pane => pane.id === `camera:${desktopCameraRef.current}` && (!inputPaneKey || pane.key === inputPaneKey)) ?? { x: 0, y: 0, width, height };
      return desktopCameraRef.current ? splitViewPanes(editorWidth, editorHeight, 1 - splitCameraShare).camera : { x: 0, y: 0, width, height };
    }
    function inCameraPane(clientX: number, clientY: number) {
      const bounds = container.getBoundingClientRect(), pane = cameraPane(bounds.width, bounds.height);
      return clientX >= bounds.left + pane.x && clientX <= bounds.left + pane.x + pane.width && clientY >= bounds.top + pane.y && clientY <= bounds.top + pane.y + pane.height;
    }
    function updateCameraFrame(width: number, height: number) {
      const pane = cameraPane(width, height);
      const centered = cameraPreviewFrame(pane.width, pane.height, previewScale);
      previewOffsetX = Math.max(-centered.x, Math.min(centered.x, previewOffsetX));
      previewOffsetY = Math.max(-centered.y, Math.min(centered.y, previewOffsetY));
      const frame = cameraFrameInPane(pane, previewScale, previewOffsetX, previewOffsetY);
      for (const [name, value] of Object.entries(frame)) container.style.setProperty(`--frame-${name}`, `${value}px`);
    }
    function setPreviewScale(scale: number, resetPosition = false) {
      const next = Math.max(MIN_PREVIEW_SCALE, Math.min(1, scale));
      if (resetPosition) { previewOffsetX = 0; previewOffsetY = 0; }
      if (Math.abs(next - previewScale) < .001 && !resetPosition) return;
      previewScale = next; setFrameScale(next);
      const { width, height } = container.getBoundingClientRect();
      if (width && height) updateCameraFrame(width, height);
      invalidate();
    }
    function moveCameraPreview(x: number, y: number) {
      previewOffsetX += x; previewOffsetY += y;
      const { width, height } = container.getBoundingClientRect();
      if (width && height) updateCameraFrame(width, height);
      invalidate();
    }
    resizeCameraPreview.current = setPreviewScale;
    function wheel(event: WheelEvent) {
      if (!canPilot() || (desktopCameraRef.current && !inCameraPane(event.clientX, event.clientY))) return;
      event.preventDefault();
      setPreviewScale(previewScale * Math.exp(-event.deltaY * .0015));
    }
    renderer.domElement.addEventListener('wheel', wheel, { passive: false });
    function resizeViewport() {
      const { width, height } = container.getBoundingClientRect();
      if (!width || !height) return;
      camera.aspect = width / height; camera.updateProjectionMatrix();
      renderer.setPixelRatio(editorPixelRatio(width, height, devicePixelRatio, environment.usesSplats(renderModeRef.current), previewQualityRef.current)); renderer.setSize(width, height);
      resizeEditorArea();
    }
    const resize = new ResizeObserver(resizeViewport); resize.observe(container);
    const workspace = container.closest('.workspace')!;
    // The timeline covers the scene; its height must not change render panes or camera projection.
    const overlaySelector = '.assistant-panel, .output-sidebar';
    function resizeEditorArea() {
      const bounds = container.getBoundingClientRect();
      const overlays = [...workspace.querySelectorAll<HTMLElement>(overlaySelector)].map(element => {
        const pane = element.getBoundingClientRect();
        return { x: pane.x - bounds.x, y: pane.y - bounds.y, width: pane.width, height: pane.height };
      });
      ({ width: editorWidth, height: editorHeight } = visibleEditorSize(bounds.width, bounds.height, overlays));
      const viewport = container.parentElement!;
      viewport.style.setProperty('--editor-width', `${editorWidth}px`);
      viewport.style.setProperty('--editor-height', `${editorHeight}px`);
      updatePovWidth(Math.round(editorWidth * (1 - splitCameraShare)));
      updateCameraFrame(bounds.width, bounds.height);
      invalidate();
    }
    const overlayResize = new ResizeObserver(resizeEditorArea);
    function observeOverlays() {
      overlayResize.disconnect();
      workspace.querySelectorAll(overlaySelector).forEach(element => overlayResize.observe(element));
      resizeEditorArea();
    }
    const overlayChanges = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches(overlaySelector) || node.querySelector(overlaySelector))))) observeOverlays();
    });
    overlayChanges.observe(workspace, { childList: true, subtree: true });
    observeOverlays();
    let wasPhoneControlled = false, lastPhoneTargets = '', lastCameraFrameTarget: string | null = null;
    const liveCameraSmoothing = new Map<string, ReturnType<typeof createLiveCameraSmoothing>>();
    const livePovSmoothing = new Map<string, ReturnType<typeof createLivePovSmoothing>>();
    const liveHandObjects = new Map<string, ReturnType<typeof createLiveHandObjects>>();
    scheduler = createFrameScheduler(dt => {
      if (desktopProjectId !== studio.get().project.id) {
        cameraDrafts.clear(); discardPlaybackCameraDrafts(); editorViews.clear(); activeEditorKey = ''; blur(); desktopPov.reset(); selectDesktopCamera(null); desktopProjectId = studio.get().project.id;
      }
      const desktopId = desktopCameraRef.current;
      if (desktopId && ((!feedIdsRef.current && (!studio.get().phoneControl || !livePhones().some(mapping => mapping.controller.get().mode === 'pov')))
        || !isSceneCamera(studio.get().project, desktopId))) {
        blur(); selectDesktopCamera(null);
        if (!studio.get().phoneControl && isSceneCamera(studio.get().project, desktopId)) studio.patch({ objectId: desktopId, camera: 'shot' });
      }
      if (!piloting) flushCameraDrafts();
      if (disposed || !activeView.current || document.hidden || studio.get().exporting) return false;
      studio.tick(dt);
      flushPlaybackCameraDrafts();
      const s = studio.get();
      applyRenderDistance(camera, s.renderDistance);
      viewed = true;
      const phoneReleased = wasPhoneControlled && !s.phoneControl;
      wasPhoneControlled = s.phoneControl;
      if (editSource !== s.project || editId !== s.editingClip) { editSource = s.project; editId = s.editingClip; editView = clipPreview(s.project, s.editingClip); }
      const playback = shotPlayback(s.preview ?? editView ?? s.project, s.time);
      const project = playback.project, sceneTime = playback.time;
      const mode = renderModeRef.current;
      const theme = mode === 'rendered' ? project.sceneTheme : undefined;
      const forceComposite = mode === 'rendered' && !!project.environment;
      applyCharacterLighting(sceneLights, mode === 'rendered' ? project.characterLighting : undefined);
      const inShot = !feedIdsRef.current && s.camera === 'shot';
      const marker = s.preview ? s.directorPreviewPlacement : s.directorPlacement;
      placement.visible = !!marker;
      if (marker) placement.position.set(marker[0], marker[1] + .005, marker[2]);
      if (piloting && (!canPilot() || pilotIsLive !== s.phoneControl || pilotIsPlayback !== s.playing)) blur();
      skybox.update(project.environment ? undefined : project.skybox);
      environment.update(project.environment);
      // Active splat draws need continuous sorting; quality budgets cover the entire canvas.
      const hasSplats = environment.usesSplats(mode);
      const width = container.clientWidth, height = container.clientHeight;
      const pixelRatio = editorPixelRatio(width, height, devicePixelRatio, hasSplats, previewQualityRef.current);
      if (renderer.getPixelRatio() !== pixelRatio) renderer.setPixelRatio(pixelRatio);
      grid.visible = s.showGrid && !project.environment && (!project.skybox || project.skybox.showFloor);
      const controls = phoneMappings.get().filter(mapping => mapping.controller.get().aligned);
      const smoothingKeys = new Set(controls.map(mapping => `${mapping.id}:${mapping.controller.get().targetId}`));
      for (const key of liveCameraSmoothing.keys()) if (!smoothingKeys.has(key)) liveCameraSmoothing.delete(key);
      for (const key of livePovSmoothing.keys()) if (!smoothingKeys.has(key)) livePovSmoothing.delete(key);
      for (const key of liveHandObjects.keys()) if (!smoothingKeys.has(key)) liveHandObjects.delete(key);
      const primary = primaryPhoneMapping(controls);
      const pov = primary?.controller.pov();
      const offlineId = feedIdsRef.current?.includes('pov') && !pov && !s.playing && !s.preview ? povTargetRef.current : '';
      if ((!offlineId || controls.some(mapping => mapping.controller.get().targetId === offlineId)) && desktopPov.pose()) {
        desktopPov.reset(); blur(); lastProject = null;
      }
      if (desktopPov.pose() && desktopPov.pose()!.objectId !== offlineId) { desktopPov.reset(); lastProject = null; }
      const targets = phoneMappings.get().filter(mapping => mapping.controller.get().aligned || mapping.controller.get().locomotionTest.enabled)
        .map(mapping => `${mapping.id}:${mapping.controller.get().targetId}:${mapping.controller.get().locomotionTest.enabled}`).join(',');
      const poseChanged = phoneReleased || targets !== lastPhoneTargets || s.time !== lastTime || project !== lastProject;
      lastPhoneTargets = targets;
      if (poseChanged && !dragging) { syncObjects(project, sceneTime); lastTime = s.time; lastProject = project; }
      const offlineModel = offlineId && models.get(offlineId);
      if (offlineModel && !controls.some(mapping => mapping.controller.get().targetId === offlineId)) {
        if (!desktopPov.pose() || poseChanged && !dragging) {
          offlineModel.root.updateMatrixWorld(true);
          const eye = offlineModel.getPartBounds('head').getCenter(new THREE.Vector3()); offlineModel.root.worldToLocal(eye);
          const authored = { objectId: offlineId, position: offlineModel.root.position.toArray() as Vec3,
            rotation: fromQuaternion(offlineModel.root.quaternion), scale: offlineModel.root.scale.toArray() as Vec3,
            eyeOffset: eye.toArray() as Vec3, joints: Object.fromEntries([...offlineModel.bones.keys()].map(id => [id, offlineModel.readJointPose(id)])) };
          const signature = JSON.stringify(authored);
          if (!desktopPov.pose() || signature !== desktopPovAuthored) {
            desktopPov.activate({ ...authored, time: s.time }); desktopPovAuthored = signature;
          }
        }
        const walking = canWalkPov();
        if (walking && (keys.size || povDragging)) offlineActivityUntil = performance.now() + 700;
        const offline = !dragging ? desktopPov.step(dt, { forward: walking ? Number(keys.has('KeyW')) - Number(keys.has('KeyS')) : 0,
          right: walking ? Number(keys.has('KeyD')) - Number(keys.has('KeyA')) : 0,
          turn: walking ? (Number(keys.has('ArrowLeft')) - Number(keys.has('ArrowRight'))) * 1.5 : 0,
          look: walking ? (Number(keys.has('ArrowUp')) - Number(keys.has('ArrowDown'))) * 1 : 0,
          sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'), enabled: !s.preview && !s.playing }) : undefined;
        if (offline) {
          offlineModel.root.position.fromArray(offline.position); offlineModel.root.quaternion.fromArray(offline.quaternion);
          for (const [id, rotation] of Object.entries(offline.joints)) offlineModel.setJointPose(id, rotation);
          offlineModel.setHipsOffset(offline.hipsOffset ?? [0, 0, 0]); offlineModel.root.updateMatrixWorld(true);
          desktopPovCamera.position.fromArray(offline.view.position); desktopPovCamera.quaternion.fromArray(offline.view.quaternion);
          container.parentElement!.dataset.povSource = 'keyboard'; container.parentElement!.dataset.povPosition = JSON.stringify(offline.position);
        }
      } else { delete container.parentElement!.dataset.povPosition; container.parentElement!.dataset.povSource = pov ? 'phone' : ''; }
      shots.forEach((view, id) => {
        const draft = playbackCameraDrafts.pose(project.id, id) ?? cameraDrafts.pose(project.id, id);
        if (draft) { view.camera.position.fromArray(draft.position); view.camera.quaternion.copy(toQuaternion(draft.rotation)); }
      });
      const visibleSkins = project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).map(object => models.get(object.id)?.appearance);
      setAppearanceStatus(visibleSkins.find(skin => skin?.error)?.error ?? (visibleSkins.some(skin => skin && !skin.loaded) ? 'Loading humanoid textures...' : ''));
      for (const mapping of controls) {
        const rawPose = mapping.controller.pose(), rawPerformance = mapping.controller.pov();
        const key = `${mapping.id}:${mapping.controller.get().targetId}`;
        let performance = rawPerformance;
        if (rawPerformance) {
          let smooth = livePovSmoothing.get(key);
          if (!smooth) { smooth = createLivePovSmoothing(); livePovSmoothing.set(key, smooth); }
          const settings = mapping.controller.get();
          performance = smooth.update(rawPerformance, dt, { paused: settings.paused });
        }
        if (performance) {
          const model = models.get(performance.objectId);
          if (model) {
            model.root.position.fromArray(performance.position); model.root.quaternion.fromArray(performance.quaternion);
            for (const [id, rotation] of Object.entries(performance.joints)) model.setJointPose(id, rotation);
            model.root.scale.fromArray(performance.scale); model.setJointPose('head', performance.headRotation);
            model.setHipsOffset(performance.hipsOffset ?? [0, 0, 0]);
          }
          let view = povCameras.get(mapping.id);
          if (!view) { view = new THREE.PerspectiveCamera(65, SHOT_ASPECT, .03, 60); povCameras.set(mapping.id, view); }
          applyPhonePovProjection(view, mapping.controller.povOptics());
          view.position.fromArray(performance.view.position); view.quaternion.fromArray(performance.view.quaternion);
        } else {
          let smoothing = liveCameraSmoothing.get(key);
          if (!smoothing) { smoothing = createLiveCameraSmoothing(); liveCameraSmoothing.set(key, smoothing); }
          const pose = rawPose && smoothing.update(rawPose, dt, mapping.controller.get().paused || dt === 0);
          const view = shots.get(mapping.controller.get().targetId ?? CAMERA_ID);
          if (view) {
            applyCameraLens(view.camera, mapping.controller.get().lensAvailable ? mapping.controller.get().lens : undefined);
            if (pose) { view.camera.position.fromArray(pose.position); view.camera.quaternion.fromArray(pose.quaternion); }
          }
        }
      }
      for (const mapping of phoneMappings.get()) {
        const settings = mapping.controller.get();
        if (settings.aligned && !s.playing) {
          const key = `${mapping.id}:${settings.targetId}`;
          let objects = liveHandObjects.get(key);
          if (!objects) { objects = createLiveHandObjects(); liveHandObjects.set(key, objects); }
          const model = models.get(settings.targetId ?? '');
          for (const pose of objects.update(mapping.controller.objectPoses(), side => model && readPovHandFrame(model, side, s.time), dt)) {
            const prop = props.get(pose.objectId);
            if (prop) { prop.root.position.fromArray(pose.position); prop.root.quaternion.fromArray(pose.quaternion); }
          }
        }
        const test = mapping.controller.testPose(dt);
        const model = test && models.get(test.objectId);
        if (test && model) {
          for (const [id, rotation] of Object.entries(test.joints)) model.setJointPose(id, rotation);
          model.setHipsOffset(test.hipsOffset);
        }
      }
      for (const [id, view] of povCameras) if (!phoneMappings.get().some(mapping => mapping.id === id && mapping.controller.get().pairing)) { void environment.releaseView(renderer, view); optics.release(view); povCameras.delete(id); }
      for (const [id, view] of reviewCameras) if (!phoneMappings.get().some(mapping => mapping.id === id && mapping.controller.reviewing()?.mode === 'camera')) {
        void environment.releaseView(renderer, view); optics.release(view); reviewCameras.delete(id);
      }
      shots.forEach((view, id) => {
        view.applyLock(project, sceneTime, liveLockTarget(id, project));
        const editorView = feedIdsRef.current ? feedIdsRef.current.includes('editor') : !s.phoneControl && s.camera === 'orbit';
        view.show(isSceneCamera(project, id) && (!inShot || !!feedIdsRef.current?.includes('editor')) && !controls.length,
          isSceneCamera(project, id) && editorView && !s.exporting);
      });
      models.forEach((model, id) => {
        const selected = s.selectionActive && s.objectId === id;
        model.highlightJoint(!s.preview && selected && !s.playing && s.selected !== 'model' ? s.selected : null);
        model.helper.visible = model.root.visible && !s.preview && selected && s.showRig;
        model.markers.forEach((marker, joint) => { marker.visible = model.root.visible && !s.preview && selected && s.showRig; marker.scale.setScalar(joint === s.selected ? 1.8 : 1); });
      });
      const liveSquish = new Map(bodyCapture.deformations().map(value => [value.objectId, value.pose]));
      props.forEach((prop, id) => {
        prop.highlight(!s.preview && s.selectionActive && s.objectId === id && !s.playing);
        prop.deform(liveSquish.get(id) ?? sampleSquish(project, sceneTime, id));
      });
      const selection = !s.phoneControl && (!inShot || !!feedIdsRef.current?.includes('editor')) && !s.preview && s.selectionActive && hasTarget(project, s.objectId) && !s.playing ? `${s.objectId}:${s.selected}:${s.cameraTargetEditing ? 'target' : 'object'}` : '';
      if (selection !== lastSelection) {
        const object = s.cameraTargetEditing ? shots.get(s.objectId)?.lockGuide.target : s.selected === 'model' ? selectedRoot() : selectedModel()?.bones.get(s.selected);
        if (selection && object) transform.attach(object); else transform.detach(); lastSelection = selection;
      }
      if (selection && transform.object) {
        if (selection !== sizedSelection || poseChanged || dragging) {
          if (s.cameraTargetEditing) partSize.set(.3, .3, .3);
          else if (selectedModel()) selectedModel()!.getPartBounds(s.selected, partBounds).getSize(partSize);
          else if (isSceneCamera(project, s.objectId)) partSize.set(.5, .5, .5);
          else partBounds.setFromObject(selectedRoot()!).getSize(partSize);
          partDiameter = Math.max(partSize.x, partSize.y, partSize.z, .05);
          if (s.selected === 'model') partDiameter *= .55;
          sizedSelection = selection;
        }
        transform.object.getWorldPosition(pivotPosition);
        transform.setSize(gizmoSizeForPart(partDiameter, camera.position.distanceTo(pivotPosition), camera.fov, camera.zoom, container.clientHeight, coarsePointer));
      }
      const transformMode = s.cameraTargetEditing ? 'translate' : s.mode;
      if (transformMode !== lastMode) { transform.setMode(transformMode); lastMode = transformMode; }
      const space = s.cameraTargetEditing ? 'world' : s.selected === 'model' ? s.space : 'local';
      if (space !== lastSpace) { transform.setSpace(space); lastSpace = space; }
      if (!inShot && frameRequest !== s.frameRequest) {
        const center = (selectedRoot()?.position.clone() ?? new THREE.Vector3()).add(new THREE.Vector3(0, 1, 0));
        camera.position.copy(center).add(new THREE.Vector3(3.1, 1.1, 5.2)); orbit.target.copy(center); camera.lookAt(center); frameRequest = s.frameRequest;
      }
      orbit.enabled = !s.phoneControl && !s.exporting && !dragging && !s.directorPicking && (feedIdsRef.current ? inputFeed === 'editor' : s.camera === 'orbit');
      const orbitMoving = orbit.enabled && orbit.update();
      if ([...keys].some(key => movementKeys.has(key)) && canPilot() && getSceneCamera(project, selectedCameraId())?.cameraLock?.mode !== 'target') {
        beginPilot();
        moveCamera(selectedCamera().camera, dt);
        savePilot();
      }
      const shadingMeshes = mode === 'rendered' ? [] : [
        ...[...models.values()].flatMap(model => model.renderMeshes),
        ...[...props.values()].flatMap(prop => prop.meshes),
        ...(mode === 'solid' ? [ground] : []),
      ];
      const renderedCameras = new Set<THREE.Camera>();
      function phoneView(mapping: PhoneMapping) {
        return mapping.controller.pov() ? povCameras.get(mapping.id) : shots.get(mapping.controller.get().targetId ?? CAMERA_ID)?.camera;
      }
      function drawView(view: THREE.PerspectiveCamera, lens?: Parameters<typeof environment.render>[2]) {
        renderedCameras.add(view);
        const shadows = renderer.shadowMap.enabled;
        if (mode === 'wireframe') renderer.shadowMap.enabled = false;
        try { shading.render(mode, scene, shadingMeshes, () => environment.render(renderer, view, lens, mode)); }
        finally { renderer.shadowMap.enabled = shadows; }
      }
      const desktopView = desktopCameraRef.current ? shots.get(desktopCameraRef.current) : undefined;
      const targetShare = pov && desktopView ? 1 - splitRatioRef.current : 0;
      const previousShare = splitCameraShare;
      splitCameraShare = !pov || reducedMotion.matches ? targetShare : THREE.MathUtils.damp(splitCameraShare, targetShare, 18, dt || 1 / 60);
      if (Math.abs(splitCameraShare - targetShare) < .001) splitCameraShare = targetShare;
      if (desktopView) lastSplitCameraId = desktopCameraRef.current;
      const splitDesktopView = pov && splitCameraShare > 0 && lastSplitCameraId ? shots.get(lastSplitCameraId) : undefined;
      const panes = splitViewPanes(editorWidth, editorHeight, 1 - splitCameraShare);
      if (!feedIdsRef.current) updatePovWidth(panes.pov.width);
      if (previousShare !== splitCameraShare || lastCameraFrameTarget !== desktopCameraRef.current) {
        updateCameraFrame(width, height); lastCameraFrameTarget = desktopCameraRef.current;
      }
      function renderFrame(view: THREE.PerspectiveCamera, frame: ReturnType<typeof cameraFrame>, hiddenCharacter?: string, clear = true, editorView = false) {
        if (clear) { renderer.setViewport(0, 0, width, height); renderer.setScissorTest(false); renderer.clear(); }
        renderer.setViewport(frame.x, height - frame.y - frame.height, frame.width, frame.height);
        renderer.setScissor(frame.x, height - frame.y - frame.height, frame.width, frame.height); renderer.setScissorTest(true);
        const model = hiddenCharacter ? models.get(hiddenCharacter) : undefined;
        const gizmo = transform.getHelper(), gizmoVisible = gizmo.visible;
        const cameraVisibility = view !== camera && !editorView ? [...shots.values()].map(shot => ({ shot, visible: shot.body.visible, guideVisible: shot.lockGuide.group.visible })) : [];
        if (view !== camera) gizmo.visible = false;
        if (view !== camera && !editorView) hideCameras();
        const lens = lensForView(view);
        const render = () => optics.render(view, mode === 'rendered' ? lens : undefined, () => drawView(view, lens), theme, forceComposite);
        try { if (model) model.povBody.render(render); else render(); }
        finally { cameraVisibility.forEach(({ shot, visible, guideVisible }) => shot.show(visible, guideVisible)); gizmo.visible = gizmoVisible; renderer.setScissorTest(false); renderer.setViewport(0, 0, width, height); }
      }
      function lensForView(view: THREE.PerspectiveCamera) {
        applyRenderDistance(view, s.renderDistance);
        const ownedReview = phoneMappings.get().find(mapping => reviewCameras.get(mapping.id) === view && mapping.controller.reviewing());
        if (ownedReview?.controller.get().lastTake) return ownedReview.controller.get().lastTake!.lens;
        const savedReview = phoneMappings.get().find(mapping => {
          const review = mapping.controller.reviewing();
          return review?.mode === 'camera' && shots.get(review.targetId)?.camera === view;
        });
        if (savedReview?.controller.get().lastTake) {
          const lens = savedReview.controller.get().lastTake!.lens;
          applyCameraLens(view, lens);
          return lens;
        }
        const controlled = controls.find(mapping => povCameras.get(mapping.id) === view || shots.get(mapping.controller.get().targetId ?? CAMERA_ID)?.camera === view);
        if (controlled) return controlled.controller.get().mode !== 'pov' && controlled.controller.get().lensAvailable ? controlled.controller.get().lens : undefined;
        for (const [id, shot] of shots) if (shot.camera === view) {
          const setup = !s.playing && phoneMappings.get().find(mapping => {
            const state = mapping.controller.get();
            return state.connected && state.targetId === id && state.mode !== 'pov' && !state.lastTake && state.lensAvailable;
          });
          const lens = setup ? setup.controller.get().lens : cameraLensAt(project, sceneTime, id);
          applyCameraLens(view, lens);
          return lens;
        }
        return undefined;
      }
      // A take remains tied to its own camera even when the desktop selection
      // changes. Render that saved target for its phone before the main view.
      const reviewingMappings = phoneMappings.get().filter(mapping => mapping.controller.reviewing() && mapping.controller.previewDue());
      if (reviewingMappings.length) {
        const cameraVisibility = [...shots.values()].map(view => ({ view, visible: view.body.visible, guideVisible: view.lockGuide.group.visible }));
        const frame = cameraFrame(width, height);
        hideCameras();
        try {
          for (const mapping of reviewingMappings) {
            const review = mapping.controller.reviewing()!;
            const take = mapping.controller.get().lastTake!;
            let view: THREE.PerspectiveCamera | undefined;
            if (review.mode === 'camera') {
              view = reviewCameras.get(mapping.id);
              if (!view) { view = new THREE.PerspectiveCamera(38, SHOT_ASPECT, .05, 60); reviewCameras.set(mapping.id, view); }
            }
            if (review.mode === 'pov') {
              const model = models.get(review.targetId);
              if (!model) continue;
              view = povCameras.get(mapping.id);
              if (!view) { view = new THREE.PerspectiveCamera(65, SHOT_ASPECT, .03, 60); povCameras.set(mapping.id, view); }
            }
            if (view && review.mode === 'pov') applyPhonePovProjection(view);
            if (!view || !samplePhoneReviewCamera(view, s.project, take, review, mapping.controller.get().reviewTime)) continue;
            renderFrame(view, frame, review.mode === 'pov' ? review.targetId : undefined);
            if (skybox.isReady() && environment.isReady()) mapping.controller.preview(renderer.domElement, frame, width);
          }
        } finally { cameraVisibility.forEach(({ view, visible, guideVisible }) => view.show(visible, guideVisible)); }
      }
      let feedDestinations: ViewportFeedPane[] = [];
      const passivePovTarget = !pov && feedIdsRef.current?.includes('pov') ? povTargetRef.current : '';
      const passivePovModel = passivePovTarget && models.get(passivePovTarget);
      if (passivePovModel && !desktopPov.pose()) {
        passivePovModel.root.updateMatrixWorld(true);
        desktopPovCamera.position.copy(passivePovModel.getPartBounds('head').getCenter(new THREE.Vector3()));
        desktopPovCamera.quaternion.copy(passivePovModel.root.quaternion);
        for (const id of ['hips', 'spine', 'chest', 'neck', 'head']) desktopPovCamera.quaternion.multiply(toQuaternion(passivePovModel.readJointPose(id)));
        desktopPovCamera.quaternion.multiply(new THREE.Quaternion(0, 1, 0, 0)).normalize();
      }
      if (feedIdsRef.current) {
        const ids = feedIdsRef.current.filter(id => id !== 'pov' || !!pov || !!desktopPov.pose() || !!passivePovModel).filter(id => !id.startsWith('camera:') || shots.has(id.slice(7)));
        const destinations = viewLayoutRef.current ? layoutGeometry(viewLayoutRef.current, editorWidth, editorHeight).panes.map(pane => ({ ...pane, id: ids.includes(pane.id) ? pane.id : 'editor' as const })) : viewportFeedPanes(editorWidth, editorHeight, ids.length ? ids : ['editor'], splitRatioRef.current);
        feedDestinations = destinations;
        if (viewLayoutRef.current) {
          animatedFeeds.clear(); feedPanes = destinations;
          const previous = editorViews.get(activeEditorKey); if (previous) { previous.camera.copy(camera); previous.target.copy(orbit.target); }
          const keys = new Set(destinations.map(pane => pane.key));
          for (const key of editorViews.keys()) if (!keys.has(key)) editorViews.delete(key);
          for (const pane of destinations) if (pane.id === 'editor' && pane.key && !editorViews.has(pane.key)) {
            const parent = editorViews.get(pane.key.slice(0, pane.key.lastIndexOf('/')));
            editorViews.set(pane.key, { camera: (parent?.camera ?? camera).clone(), target: (parent?.target ?? orbit.target).clone() });
          }
          if (!destinations.some(pane => pane.id === 'editor' && pane.key === activeEditorKey)) {
            activeEditorKey = destinations.find(pane => pane.id === 'editor')?.key ?? '';
            const saved = editorViews.get(activeEditorKey); if (saved) { camera.copy(saved.camera); orbit.target.copy(saved.target); orbit.update(); }
          }
        }
        else {
        const activeIds = new Set(destinations.map(pane => pane.id));
        for (const destination of destinations) {
          const before = animatedFeeds.get(destination.id) ?? { ...destination, x: editorWidth, width: 0 };
          for (const key of ['x', 'width', 'height'] as const) before[key] = reducedMotion.matches ? destination[key] : THREE.MathUtils.damp(before[key], destination[key], 18, dt || 1 / 60);
          animatedFeeds.set(destination.id, before);
        }
        for (const [id, pane] of animatedFeeds) if (!activeIds.has(id)) {
          pane.x = THREE.MathUtils.damp(pane.x, editorWidth, 18, dt || 1 / 60); pane.width = THREE.MathUtils.damp(pane.width, 0, 18, dt || 1 / 60);
          if (pane.width < 1) animatedFeeds.delete(id);
        }
        feedPanes = [...animatedFeeds.values()];
        }
        updatePovWidth(feedPanes.find(pane => pane.id === 'pov')?.width ?? 0);
        if (controls.length) {
          hideCameras();
          for (const mapping of controls) if (mapping.controller.previewDue()) {
            const performance = mapping.controller.pov(), view = phoneView(mapping);
            if (!view) continue;
            const frame = performance ? phonePovFrameInPane({ x: 0, y: 0, width, height }, view.aspect) : cameraFrame(width, height); renderFrame(view, frame, performance?.objectId);
            if (skybox.isReady() && environment.isReady()) mapping.controller.preview(renderer.domElement, frame, width);
          }
        }
        renderer.setViewport(0, 0, width, height); renderer.setScissorTest(false); renderer.clear();
        for (const pane of feedPanes) {
          if (pane.width < 1 || pane.id === 'mapping' || pane.id === 'phone' || pane.id === 'video' || pane.id === 'workflows') continue;
          const view = pane.id === 'pov' ? pov && primary ? povCameras.get(primary.id) : desktopPov.pose() || passivePovModel ? desktopPovCamera : undefined
            : pane.id === 'editor' ? pane.key && pane.key !== activeEditorKey ? editorViews.get(pane.key)?.camera ?? camera : camera : shots.get(pane.id.slice(7))?.camera;
          if (!view) continue;
          if (pane.id === 'pov' && viewLayoutRef.current) {
            const aspect = view.aspect, projection = view.projectionMatrix.clone(), inverse = view.projectionMatrixInverse.clone();
            view.aspect = pane.width / pane.height; view.updateProjectionMatrix();
            try { renderFrame(view, pane, pov?.objectId ?? desktopPov.pose()?.objectId ?? passivePovTarget, false); }
            finally { view.aspect = aspect; view.projectionMatrix.copy(projection); view.projectionMatrixInverse.copy(inverse); }
          } else if (pane.id === 'editor' && !inShot) { view.aspect = pane.width / pane.height; view.updateProjectionMatrix(); renderFrame(view, pane, undefined, false, true); }
          else {
            const focusedCamera = pane.id === `camera:${desktopCameraRef.current}`;
            const frame = pane.id === 'pov' ? phonePovFrameInPane(pane, view.aspect) : cameraFrameInPane(pane, focusedCamera ? previewScale : 1, focusedCamera ? previewOffsetX : 0, focusedCamera ? previewOffsetY : 0);
            renderFrame(view, frame, pane.id === 'pov' ? pov?.objectId ?? desktopPov.pose()?.objectId ?? passivePovTarget : undefined, false);
          }
        }
      } else if (primary) {
        animatedFeeds.clear(); feedPanes = [];
        hideCameras();
        const frame = cameraFrame(width, height);
        for (const mapping of controls) {
          const view = phoneView(mapping);
          if (!view || (!splitDesktopView && mapping === primary) || !mapping.controller.previewDue()) continue;
          const phoneFrame = mapping.controller.pov() ? phonePovFrameInPane({ x: 0, y: 0, width, height }, view.aspect) : frame;
          renderFrame(view, phoneFrame, mapping.controller.pov()?.objectId);
          if (skybox.isReady() && environment.isReady()) mapping.controller.preview(renderer.domElement, phoneFrame, width);
        }
        const view = phoneView(primary);
        if (splitDesktopView && view) {
          renderFrame(view, phonePovFrameInPane(panes.pov, view.aspect), pov?.objectId);
          renderFrame(splitDesktopView.camera, cameraFrameInPane(panes.camera, previewScale, previewOffsetX, previewOffsetY), undefined, false);
        } else if (view) {
          const phoneFrame = pov ? phonePovFrameInPane({ x: 0, y: 0, width, height }, view.aspect) : frame;
          renderFrame(view, phoneFrame, pov?.objectId);
          if (skybox.isReady() && environment.isReady()) primary.controller.preview(renderer.domElement, phoneFrame, width);
        }
        const monitors = splitDesktopView ? [] : sceneCameras(project).filter(view => pov || view.id !== primary.controller.get().targetId).slice(0, 3);
        const w = Math.min(width * .25, 220), h = w / SHOT_ASPECT;
        monitors.forEach((monitor, index) => {
          const view = shots.get(monitor.id);
          if (!view) return;
          const x = width - (w + 8) * (index + 1) - 8;
          renderer.setViewport(x, 16, w, h); renderer.setScissor(x, 16, w, h); renderer.setScissorTest(true);
          const lens = lensForView(view.camera);
          optics.render(view.camera, mode === 'rendered' ? lens : undefined, () => drawView(view.camera, lens), theme, forceComposite);
        });
        renderer.setScissorTest(false); renderer.setViewport(0, 0, width, height);
      } else if (inShot) {
        const frame = cameraPreviewFrame(width, height, previewScale, previewOffsetX, previewOffsetY);
        renderFrame(selectedCamera().camera, frame);
        for (const mapping of phoneMappings.get()) if (!mapping.controller.reviewing() && skybox.isReady() && environment.isReady()) mapping.controller.preview(renderer.domElement, frame, width);
      } else {
        camera.aspect = width / height; camera.updateProjectionMatrix();
        optics.render(camera, undefined, () => drawView(camera), theme, forceComposite);
      }
      // Phone previews are throttled independently of desktop frames. Retain
      // their buffers between deliveries, but release closed desktop views now.
      for (const mapping of phoneMappings.get()) {
        const review = mapping.controller.reviewing();
        const view = review ? review.mode === 'pov' ? povCameras.get(mapping.id) : reviewCameras.get(mapping.id)
          : controls.includes(mapping) ? phoneView(mapping) : undefined;
        if (view) renderedCameras.add(view);
      }
      optics.retain(renderedCameras);
      environment.retainViews(renderer, hasSplats ? renderedCameras : new Set());
      // Phone preview delivery and splat internals currently need continuous
      // frames. Ordinary scenes settle after OrbitControls finishes damping.
      const connectedPreview = phoneMappings.get().some(mapping => mapping.controller.get().connected && (inShot || mapping.controller.reviewing()));
      const testingLocomotion = phoneMappings.get().some(mapping => mapping.controller.get().locomotionTest.enabled);
      const feedsMoving = feedIdsRef.current && feedPanes.some(pane => {
        const target = feedDestinations.find(target => pane.key ? target.key === pane.key : target.id === pane.id);
        return !target || Math.abs(target.x - pane.x) + Math.abs(target.width - pane.width) > 1;
      });
      return s.playing || bodyCapture.deformations().some(value => value.pose.amount > 0) || dragging || piloting || povDragging || previewPanning || orbitMoving || !!controls.length || testingLocomotion || connectedPreview || hasSplats
        || !!feedsMoving || !!desktopPov.pose() && (keys.size > 0 || performance.now() < offlineActivityUntil || desktopPov.status().mode !== 'idle');
    });
    function refreshScheduling() {
      if (disposed) return;
      if (playbackCameraDrafts.size && (studio.get().exporting || studio.get().preview)) discardPlaybackCameraDrafts();
      syncPovSplit();
      if (!activeView.current) { blur(); flushCameraDrafts(); }
      scheduler!.setEnabled(activeView.current && !document.hidden && !studio.get().exporting);
      invalidate();
    }
    wakeViewport.current = refreshScheduling;
    const unsubscribeStudio = studio.subscribe(refreshScheduling);
    const unsubscribePhones = phoneMappings.subscribe(refreshScheduling);
    refreshScheduling();
    let directorRenderer: THREE.WebGLRenderer | undefined;
    let directorOptics: ReturnType<typeof createCameraOpticsRenderer> | undefined;
    const directorView = new THREE.PerspectiveCamera();
    const unregisterDirector = registerDirectorCapture(() => {
      const current = studio.get();
      const { project, time } = shotPlayback(current.project, current.time);
      skybox.assertReady(project.environment ? undefined : project.skybox);
      environment.assertReady(project.environment);
      syncObjects(project, time);
      if (project.objects.some(object => object.kind === 'box' && !object.hidden && !props.get(object.id)?.loaded)) throw new Error('Wait for object models to load before capturing the scene.');
      project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).forEach(object => models.get(object.id)?.appearance.assertReady());
      const visibleHumanoidsReady = project.objects.filter(object => object.kind === 'humanoid' && !object.hidden).every(object => models.has(object.id));
      if (disposed || !visibleHumanoidsReady || dragging || current.exporting || current.phoneControl || !activeView.current) throw new Error('Finish loading, dragging or capture before asking the director.');
      directorRenderer ??= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      directorOptics ??= createCameraOpticsRenderer(directorRenderer);
      environment.assertPrepared(directorRenderer);
      directorRenderer.setPixelRatio(1); directorRenderer.setSize(768, 432); directorRenderer.toneMapping = renderer.toneMapping; directorRenderer.toneMappingExposure = renderer.toneMappingExposure;
      const view = directorView.copy(current.camera === 'shot' ? selectedCamera().camera : camera); view.aspect = 16 / 9; view.updateProjectionMatrix();
      view.layers.disable(CAMERA_LOCK_GUIDE_LAYER);
      applyRenderDistance(view, current.renderDistance);
      const lens = current.camera === 'shot' ? cameraLensAt(project, time, selectedCameraId()) : undefined;
      const hidden = [grid, placement, transform.getHelper(), ...[...shots.values()].flatMap(view => [view.body, view.helper]), ...[...models.values()].flatMap(model => [model.helper, ...model.markers.values()])];
      const visible = hidden.map(object => object.visible);
      try {
        syncObjects(project, time); hidden.forEach(object => { object.visible = false; }); models.forEach(model => model.highlightJoint(null));
        props.forEach(prop => prop.highlight(false));
        applyCharacterLighting(sceneLights, project.characterLighting);
        directorOptics.render(view, lens, () => environment.render(directorRenderer!, view, lens), project.sceneTheme, !!project.environment);
        return { image: directorRenderer.domElement.toDataURL('image/jpeg', .75), view: { position: view.position.toArray() as Vec3, rotation: fromQuaternion(view.quaternion), fov: view.fov } };
      } finally {
        hidden.forEach((object, index) => { object.visible = visible[index]; });
        applyCharacterLighting(sceneLights, renderModeRef.current === 'rendered' ? current.project.characterLighting : undefined);
        lastProject = null; invalidate();
      }
    }, async () => {
      const snapshot = studio.get().project;
      await environment.ready(snapshot.environment);
      if (disposed || studio.get().project !== snapshot) throw new Error('The scene changed while preparing the Director view. Try again.');
      if (!snapshot.environment) return;
      directorRenderer ??= new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
      directorRenderer.setPixelRatio(1); directorRenderer.setSize(768, 432);
      const view = directorView.copy(studio.get().camera === 'shot' ? selectedCamera().camera : camera); view.aspect = 16 / 9; view.updateProjectionMatrix();
      view.layers.disable(CAMERA_LOCK_GUIDE_LAYER);
      const current = studio.get();
      const playback = shotPlayback(current.project, current.time);
      const lens = current.camera === 'shot' ? cameraLensAt(playback.project, playback.time, selectedCameraId()) : undefined;
      applyRenderDistance(view, current.renderDistance);
      await environment.prepare(directorRenderer, view, lens);
    }, () => {
      const current = studio.get(), view = current.camera === 'shot' ? selectedCamera().camera : camera;
      const playback = shotPlayback(current.project, current.time);
      return { view: { position: view.position.toArray() as Vec3, rotation: fromQuaternion(view.quaternion), fov: view.fov },
        lens: current.camera === 'shot' ? cameraLensAt(playback.project, playback.time, selectedCameraId()) : undefined };
    });
    const unregisterSurfaceProbes = registerDirectorSurfaceProbes((snapshot, selectedId, capturedView) => {
      const current = studio.get();
      if (disposed || !activeView.current || dragging || current.preview || current.exporting || current.phoneControl ||
        current.project.id !== snapshot.project.id || current.time !== snapshot.time || sceneSignature(current.project) !== sceneSignature(snapshot.project)) return undefined;
      environment.update(current.project.environment);
      if (!environment.isReady()) return undefined;
      const view = directorView.copy(current.camera === 'shot' ? selectedCamera().camera : camera);
      view.layers.disable(CAMERA_LOCK_GUIDE_LAYER);
      if (capturedView) {
        view.position.fromArray(capturedView.view.position); view.quaternion.copy(toQuaternion(capturedView.view.rotation)); view.fov = capturedView.view.fov;
      }
      view.aspect = 16 / 9; view.updateProjectionMatrix(); view.updateMatrixWorld(true);
      applyRenderDistance(view, current.renderDistance);
      return captureSurfaceProbes(snapshot.project, snapshot.time, view, environment, selectedId);
    });
    const exportView = () => studio.get().project.camera ? undefined : JSON.stringify([...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov, camera.aspect].map(value => Number(value.toFixed(5))));
    const unregisterExport = registerGuideExporter(async options => {
      if (disposed) throw new Error('The scene was closed. Return to the editor and try again.');
      if (studio.get().phoneControl) throw new Error('Stop phone control before exporting a guide.');
      if (dragging || studio.get().preview) throw new Error('Finish dragging or close the suggestion preview before exporting.');
      const snapshot = options?.project ?? studio.get().project;
      const captureCamera = camera.clone();
      const viewSignature = snapshot.camera ? undefined : JSON.stringify([...captureCamera.position.toArray(), ...captureCamera.quaternion.toArray(), captureCamera.fov, captureCamera.aspect].map(value => Number(value.toFixed(5))));
      const result = await renderGuideSnapshot(snapshot, captureCamera, options);
      return { ...result, viewSignature };
    // Opening a saved Output directly has no new Orbit framing to compare yet.
    }, () => viewed ? exportView() : undefined);
    return () => {
      // Save the phone take before applying any deferred desktop camera pose.
      phoneMappings.stopAll();
      unregisterBody();
      unregisterBodyContact();
      blur(); flushCameraDrafts(); cameraDrafts.clear(); discardPlaybackCameraDrafts(); desktopCameraRef.current = null;
      disposed = true; scheduler?.dispose(); wakeViewport.current = () => {}; focusPovInput.current = () => {}; unsubscribeStudio(); unsubscribePhones(); void environment.dispose().then(() => { directorOptics?.dispose(); optics.dispose(); shading.dispose(); directorRenderer?.dispose(); renderer.dispose(); }); skybox.dispose(); unregisterNavigation(); unregisterPov(); unregisterHands(); unregisterHandFrame(); unregisterExport(); unregisterDirector(); unregisterSurfaceProbes(); placement.geometry.dispose(); placement.material.dispose(); resize.disconnect(); overlayResize.disconnect(); overlayChanges.disconnect(); shots.forEach(view => view.dispose()); povCameras.clear(); reviewCameras.clear();
      renderer.domElement.removeEventListener('pointerdown', pointerDown, true); renderer.domElement.removeEventListener('pointermove', pointerMove); renderer.domElement.removeEventListener('pointerup', pointerUp); renderer.domElement.removeEventListener('pointercancel', blur);
      renderer.domElement.removeEventListener('blur', blur);
      renderer.domElement.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', keyDown, true); window.removeEventListener('keyup', keyUp); window.removeEventListener('blur', blur); document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('focusin', focusChanged);
      if (dragging) studio.end(); transform.dispose(); orbit.dispose(); models.forEach(model => model.dispose()); props.forEach(p => p.dispose()); grid.geometry.dispose();
      (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach(m => m.dispose()); groundGeometry.dispose(); groundMaterial.dispose(); keyLight.shadow.map?.dispose(); renderer.domElement.remove();
    };
  }, []);
  return <section className={`viewport${(desktopCamera || state.camera === 'shot') && !showingPov ? ' shot-active' : ''}${inPov ? ' pov-active' : ''}${desktopCamera ? ' split-active' : ''}`} style={{ '--pov-width': `${splitRatio * 100}%` } as CSSProperties} aria-label="Scene editor" aria-busy={loading && !error} data-render-mode={renderMode}>
    {renderMode !== 'rendered' && state.project.environment && !state.project.environment.colliderAssetId && state.project.environment.renderMode !== 'mesh' && <p className="viewport-shading-note">Environment has no mesh; its background stays rendered.</p>}
    <div ref={host} className="canvas-host"><div className="shot-frame" hidden={!!feedIds || (!desktopCamera && state.camera !== 'shot') || showingPov} aria-label="Camera frame"><span>{desktopCamera?.name ?? getSceneCamera(state.project, state.objectId)?.name ?? 'Camera'} · 16:9 · {Math.round(frameScale * 100)}%</span></div></div>
    {(!state.preview || bodyCaptureActive) && (!state.exporting || visibleFeeds.includes('workflows')) && <ViewportFeedPanel toolsHost={toolsHost} phoneController={sensorMapping?.controller} layout={viewLayout ?? layoutFromFeeds(visibleFeeds)} onLayout={changeLayout} onEditorView={feedIds ? switchMainView : undefined} navigationDisabled={state.phoneControl || !!state.preview} cameras={desktopCameras} characters={characters} targetId={(phonePov ? phone?.targetId : povTarget?.id) ?? ''} povTargetLocked={!!phonePov} disabled={loading || !!error || state.exporting}
      onPovTarget={id => { setPovTargetId(id); requestAnimationFrame(() => focusPovInput.current()); }} />}
    {!!feedIds?.includes('pov') && !phonePov && <p className="desktop-pov-hint">Click POV · WASD walk · drag or arrows to look · Shift run</p>}
    {!feedIds && monitors.map((monitor, index) => <div key={monitor.id} className="pov-film-label" style={{ right: `calc(16px + ${index} * (min(25%, 220px) + 8px))` }}>{monitor.id === CAMERA_ID ? 'Film camera' : monitor.name} · 16:9</div>)}
    {!feedIds && (desktopCamera || state.camera === 'shot') && !showingPov && (!state.phoneControl || desktopCamera) && <button className="camera-frame-toggle icon-button" title={frameScale < 1 ? 'Reset camera preview' : 'Shrink camera preview'} aria-label={frameScale < 1 ? 'Reset camera preview' : 'Shrink camera preview'} aria-pressed={frameScale < 1} onClick={() => resizeCameraPreview.current(frameScale < 1 ? 1 : .72, frameScale < 1)}>{frameScale < 1 ? <Maximize2 size={18} /> : <Minimize2 size={18} />}</button>}
    {loading && !error && <div className="editor-loading" role="status">Loading editor…</div>}
    {error && <DismissibleNotice className="viewport-error" role="alert" message={error} />}
    {appearanceStatus && <DismissibleNotice className="skybox-status humanoid-status" message={appearanceStatus} />}
    {environmentStatus && <DismissibleNotice className="skybox-status" message={environmentStatus} />}
    {skyboxStatus && <DismissibleNotice className="skybox-status" message={skyboxStatus} />}
    {propStatus && <DismissibleNotice className="viewport-notice" message={propStatus} />}
    {state.directorPicking && <div className="director-placement-hint" role="status">Click the floor to place your marker <button onClick={() => studio.patch({ directorPicking: false })}>Cancel</button></div>}
    {toolsHost && visibleFeeds.includes('editor') && !state.preview && !state.exporting && !error && createPortal(<div className="viewport-tools">
      <button title="Move model (G)" aria-label="Move model" disabled={state.phoneControl} className={state.mode === 'translate' ? 'active' : ''} onClick={() => studio.setMode('translate')}><Move size={18} /></button>
      <button title="Rotate selected joint or model (R)" aria-label="Rotate selection" disabled={state.phoneControl} className={state.mode === 'rotate' ? 'active' : ''} onClick={() => studio.setMode('rotate')}><Rotate3D size={19} /></button>
      {!isSceneCamera(state.project, state.objectId) && <button title="Scale model (S)" aria-label="Scale model" disabled={state.phoneControl} className={state.mode === 'scale' ? 'active' : ''} onClick={() => studio.setMode('scale')}><Maximize size={17} /></button>}
      {!!sceneCameras(state.project).length && <button title="Character lock and orbit settings" aria-label="Camera lock settings" disabled={state.phoneControl} onClick={() => {
        const id = desktopCamera?.id ?? (isSceneCamera(state.project, state.objectId) ? state.objectId : sceneCameras(state.project)[0].id);
        studio.selectObject(id); studio.patch({ selectionActive: true });
      }}><Focus size={18} /></button>}
      <span className="viewport-tools-divider" aria-hidden="true" />
    <div className="viewport-shading" role="group" aria-label="Rendering mode">
      {RENDER_MODES.map(option => <button key={option.mode} aria-label={option.label} aria-pressed={renderMode === option.mode} title={option.description} disabled={loading || !!error || state.exporting} onClick={() => {
        renderModeRef.current = option.mode; setRenderMode(option.mode); wakeViewport.current();
      }}><span className="blender-shading-icon" aria-hidden="true" style={{ maskImage: `url(/icons/blender/${option.icon}.svg)` }} /></button>)}
    </div>
    </div>, toolsHost)}
    {!allWorkflow && !state.preview && !state.exporting && !error && <select hidden className="viewport-quality" aria-label="Preview quality" title="Preview quality" value={previewQuality} disabled={loading || !!error || state.exporting} onChange={event => {
      const quality = event.target.value as PreviewQuality;
      previewQualityRef.current = quality; setPreviewQuality(quality); wakeViewport.current();
    }}><option value="high">High quality</option><option value="performance">Performance</option></select>}
    {!state.project.environment && !sceneCameras(state.project).length && !state.project.objects.some(o => !o.hidden) && <div className="empty-scene"><Box size={30} /><h2>Add a character</h2><button className="button primary" disabled={state.phoneControl} onClick={studio.add}>Add sample mannequin</button></div>}
    {!state.phoneControl && isSceneCamera(state.project, state.objectId) && state.selectionActive && state.camera === 'orbit' && <button className="button secondary camera-match" onClick={() => matchCamera.current()}>Set camera from this view</button>}
    {!allWorkflow && !inPov && !state.preview && !state.exporting && <div className="viewport-bottom" inert={state.phoneControl}>
      {desktopCamera && !desktopReadOnly && <p className="desktop-camera-hint">Drag in Camera to aim · WASD to move · Q/E up/down{recording ? ' · Position saves after the take' : ''}</p>}
      {inPov && <label className="desktop-camera-picker">Desktop camera<select aria-label="Desktop camera" value={desktopCamera?.id ?? ''} disabled={loading || !!error} onChange={event => event.target.value ? changeCameraView('shot', event.target.value) : changeCameraView('orbit')}>
        <option value="">Phone POV</option>{desktopCameras.map(view => <option key={view.id} value={view.id}>{view.name}{liveMappings.some(mapping => mapping.controller.get().targetId === view.id) ? ' · Phone' : ''}</option>)}
      </select></label>}
      {!feedIds && <div className="camera-switch"><button title={inPov ? 'Show the phone’s character view' : 'Drag to orbit; scroll to zoom'} className={(showingPov || (!state.phoneControl && state.camera === 'orbit')) ? 'selected' : ''} onClick={() => switchMainView('orbit')}><MousePointer2 size={15} />{inPov ? 'Phone POV' : 'Orbit'}</button><button title="Drag to aim; WASD to move; Q/E up and down. During playback, adjust live framing and save it when paused. Middle-drag moves the preview; scroll resizes it." className={(desktopCamera || (!state.phoneControl && state.camera === 'shot')) ? 'selected' : ''} disabled={loading || !!error || !!state.preview || (inPov && recording && !desktopCameras.length)} onClick={() => switchMainView('shot')}><Camera size={15} /> Camera view</button></div>}
    </div>}
  </section>;
}
