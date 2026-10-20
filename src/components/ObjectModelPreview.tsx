import { useEffect, useMemo, useRef, useState } from 'react';
import { Box3, Color, DirectionalLight, Group, HemisphereLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createProp } from '../scene/prop';
import { HUMANOID_DIMENSIONS, toQuaternion, type AnimationAsset, type SceneObject, type Vec3 } from '../core/project';
import { createMannequin, type Mannequin } from '../scene/mannequin';
import ProgressStatus from './ProgressStatus';
import { editorPixelRatio } from '../scene/editorResolution';
import { createMotionPreviewSampler } from '../core/motionPreview';
import type { FrameSampler } from '../core/sceneSampler';

type PreviewModel = Pick<SceneObject, 'kind' | 'modelAssetId' | 'geometry' | 'appearance' | 'pose'> & { dimensions?: Vec3 };
const ignoreSize = () => {};

function characterPreview(assetId: string | undefined, appearance: SceneObject['appearance']) {
  const root = new Group(), motionRoot = new Group(); root.add(motionRoot);
  let model: Mannequin | undefined, disposed = false, size: Vec3 = [1, 1, 1];
  const ready = createMannequin(assetId).then(async value => {
    if (disposed) { value.dispose(); return; }
    model = value; motionRoot.add(model.root); model.markers.forEach(marker => { marker.visible = false; });
    await model.appearance.ready(appearance);
    const bounds = new Box3().setFromObject(model.root), center = bounds.getCenter(new Vector3());
    size = bounds.getSize(new Vector3()).toArray() as Vec3;
    model.root.position.set(-center.x, -bounds.min.y, -center.z);
  });
  return { root, ready, get naturalSize() { return size; }, resize(dimensions: Vec3) { root.scale.set(...dimensions.map((value, index) => value / size[index]) as Vec3); },
    pose(frame: FrameSampler) {
      if (!model) return;
      for (const id of model.bones.keys()) model.setJointPose(id, frame(id, 'rotation'));
      model.setHipsOffset(frame('hips', 'position'));
      motionRoot.position.fromArray(frame('model', 'position'));
      motionRoot.quaternion.copy(toQuaternion(frame('model', 'rotation')));
      motionRoot.scale.fromArray(frame('model', 'scale'));
    },
    getPosition(target: Vector3) { return motionRoot.getWorldPosition(target); },
    dispose() { disposed = true; model?.dispose(); } };
}

interface Props {
  model: PreviewModel; onSize?: (size: Vec3 | null) => void; tone?: 'light' | 'dark';
  animation?: AnimationAsset; playing?: boolean; restartKey?: number;
  onTimeChange?: (time: number) => void; onReadyChange?: (ready: boolean) => void;
}

export default function ObjectModelPreview({ model, onSize = ignoreSize, tone = 'light', animation, playing = false, restartKey = 0, onTimeChange, onReadyChange }: Props) {
  const { kind, modelAssetId, geometry, appearance, dimensions, pose } = model;
  // Project validation clones object data, so use values rather than identities
  // to keep name/size edits from rebuilding the renderer and resetting orbit.
  const source = JSON.stringify({ kind, modelAssetId, geometry, appearance, pose });
  // Workflow persistence clones its snapshots. Compare actual asset contents,
  // without serializing dense motion tracks on local playback clock updates.
  const animationSource = useMemo(() => animation ? JSON.stringify(animation) : undefined, [animation]);
  const host = useRef<HTMLDivElement>(null), [status, setStatus] = useState('Loading model...');
  const frame = useRef<(() => void) | null>(null), latestDimensions = useRef(dimensions); latestDimensions.current = dimensions;
  const playback = useRef<((restart?: boolean) => void) | null>(null);
  const motionTime = useRef({ assetId: animation?.id, time: 0 });
  const latest = useRef({ playing, onTimeChange, onReadyChange }); latest.current = { playing, onTimeChange, onReadyChange };
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let intersecting = false;
    const update = () => setVisible(intersecting && !document.hidden);
    const observer = new IntersectionObserver(entries => { intersecting = entries[0].isIntersecting; update(); });
    observer.observe(host.current!); document.addEventListener('visibilitychange', update);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', update); };
  }, []);
  useEffect(() => {
    if (!visible) return;
    const { kind, modelAssetId, geometry, appearance, pose } = JSON.parse(source) as PreviewModel;
    onSize(null); latest.current.onReadyChange?.(false); setStatus('Loading model...');
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ antialias: true }); } catch { setStatus('This browser could not start the 3D preview.'); return; }
    const container = host.current!; container.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', kind === 'humanoid' ? 'Character 3D preview' : 'Object 3D preview');
    const scene = new Scene(); scene.background = new Color().setScalar(tone === 'dark' ? .012 : 1);
    scene.add(new HemisphereLight('#ffffff', '#b5b2a9', 3));
    const light = new DirectionalLight('#ffffff', 3); light.position.set(3, 5, 4); scene.add(light);
    const camera = new PerspectiveCamera(38, 1, .01, 100);
    const render = () => renderer.render(scene, camera);
    const controls = new OrbitControls(camera, renderer.domElement); controls.enablePan = false; controls.addEventListener('change', render);
    const character = kind === 'humanoid' ? characterPreview(modelAssetId, appearance) : undefined;
    const prop = character ?? createProp({ id: 'object-preview', modelAssetId, geometry, dimensions: [1, 1, 1] }); scene.add(prop.root);
    const prepared = animationSource ? JSON.parse(animationSource) as AnimationAsset : undefined;
    const motion = prepared && character ? createMotionPreviewSampler(prepared, pose) : undefined;
    if (motionTime.current.assetId !== prepared?.id) motionTime.current = { assetId: prepared?.id, time: 0 };
    const position = new Vector3(), previousPosition = new Vector3(), delta = new Vector3();
    let disposed = false, loaded = false;
    let request = 0, previousAt = 0, reportedAt = -Infinity;
    function sampleMotion() {
      if (!motion || !character || !loaded) return;
      character.pose(motion.sample(motionTime.current.time));
      character.getPosition(position); position.y = 0;
      delta.copy(position).sub(previousPosition);
      camera.position.add(delta); controls.target.add(delta); previousPosition.copy(position);
    }
    function animate(now: number) {
      request = 0;
      if (disposed || !loaded || !motion || !latest.current.playing) return;
      motionTime.current.time = (motionTime.current.time + (now - previousAt) / 1000) % motion.duration;
      previousAt = now; sampleMotion(); render();
      if (now - reportedAt >= 100) { reportedAt = now; latest.current.onTimeChange?.(motionTime.current.time); }
      request = requestAnimationFrame(animate);
    }
    function updatePlayback(restart = false) {
      cancelAnimationFrame(request); request = 0;
      if (restart) { motionTime.current.time = 0; latest.current.onTimeChange?.(0); sampleMotion(); if (loaded) render(); }
      if (loaded && motion && latest.current.playing) { previousAt = performance.now(); request = requestAnimationFrame(animate); }
    }
    playback.current = updatePlayback;
    function fit() {
      if (!loaded) return;
      const requested = latestDimensions.current;
      // Humanoid dimensions are multipliers against the editor's reference body,
      // whereas prop dimensions describe their exact bounding box.
      const size = requested ? kind === 'humanoid' ? prop.naturalSize.map((value, axis) => value * requested[axis] / HUMANOID_DIMENSIONS[axis]) : requested : prop.naturalSize;
      const ratio = size.map(value => value / size[1]) as Vec3; prop.resize(ratio);
      const radius = Math.hypot(...ratio) / 2;
      const halfAngle = Math.atan(Math.tan(38 * Math.PI / 360) * Math.min(1, camera.aspect));
      const distance = radius / Math.sin(halfAngle) * (motion ? 1.4 : 1.15);
      camera.far = Math.max(100, distance + radius * 2); camera.updateProjectionMatrix();
      camera.position.set(distance * .55 + previousPosition.x, .5 + distance * .3, distance * .8 + previousPosition.z); controls.target.set(previousPosition.x, .5, previousPosition.z); sampleMotion(); controls.update(); render();
    }
    frame.current = fit;
    const resize = new ResizeObserver(() => {
      const width = container.clientWidth, height = container.clientHeight;
      if (!width || !height) return;
      renderer.setPixelRatio(editorPixelRatio(width, height, devicePixelRatio));
      renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix(); fit(); render();
    }); resize.observe(container);
    void prop.ready.then(() => {
      if (disposed) return;
      loaded = true; fit(); onSize(prop.naturalSize); setStatus(''); latest.current.onReadyChange?.(true); updatePlayback();
    }).catch(error => { if (!disposed) setStatus(error.message); });
    return () => { disposed = true; cancelAnimationFrame(request); frame.current = null; playback.current = null; latest.current.onReadyChange?.(false); resize.disconnect(); controls.removeEventListener('change', render); controls.dispose(); prop.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); };
  }, [source, onSize, tone, visible, animationSource]);
  useEffect(() => { frame.current?.(); }, [dimensions?.[0], dimensions?.[1], dimensions?.[2]]);
  useEffect(() => { playback.current?.(); }, [playing]);
  useEffect(() => { playback.current?.(true); }, [restartKey]);
  return <div className="object-model-preview"><div ref={host} />{status && (status === 'Loading model...' ? <section className="model-preview-progress"><ProgressStatus key={source} label={status} /></section> : <p role="alert">{status}</p>)}</div>;
}
