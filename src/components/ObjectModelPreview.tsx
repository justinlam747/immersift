import { useEffect, useRef, useState } from 'react';
import { Box3, Color, DirectionalLight, Group, HemisphereLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createProp } from '../scene/prop';
import { HUMANOID_DIMENSIONS, type SceneObject, type Vec3 } from '../core/project';
import { createMannequin, type Mannequin } from '../scene/mannequin';
import ProgressStatus from './ProgressStatus';
import { editorPixelRatio } from '../scene/editorResolution';

type PreviewModel = Pick<SceneObject, 'kind' | 'modelAssetId' | 'geometry' | 'appearance'> & { dimensions?: Vec3 };
const ignoreSize = () => {};

function characterPreview(assetId: string | undefined, appearance: SceneObject['appearance']) {
  const root = new Group(); let model: Mannequin | undefined, disposed = false, size: Vec3 = [1, 1, 1];
  const ready = createMannequin(assetId).then(async value => {
    if (disposed) { value.dispose(); return; }
    model = value; root.add(model.root); model.markers.forEach(marker => { marker.visible = false; });
    await model.appearance.ready(appearance);
    const bounds = new Box3().setFromObject(model.root), center = bounds.getCenter(new Vector3());
    size = bounds.getSize(new Vector3()).toArray() as Vec3;
    model.root.position.set(-center.x, -bounds.min.y, -center.z);
  });
  return { root, ready, get naturalSize() { return size; }, resize(dimensions: Vec3) { root.scale.set(...dimensions.map((value, index) => value / size[index]) as Vec3); }, dispose() { disposed = true; model?.dispose(); } };
}

export default function ObjectModelPreview({ model, onSize = ignoreSize, tone = 'light' }: { model: PreviewModel; onSize?: (size: Vec3 | null) => void; tone?: 'light' | 'dark' }) {
  const { kind, modelAssetId, geometry, appearance, dimensions } = model;
  // Project validation clones object data, so use values rather than identities
  // to keep name/size edits from rebuilding the renderer and resetting orbit.
  const source = JSON.stringify({ kind, modelAssetId, geometry, appearance });
  const host = useRef<HTMLDivElement>(null), [status, setStatus] = useState('Loading model...');
  const frame = useRef<(() => void) | null>(null), latestDimensions = useRef(dimensions); latestDimensions.current = dimensions;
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
    const { kind, modelAssetId, geometry, appearance } = JSON.parse(source) as PreviewModel;
    onSize(null); setStatus('Loading model...');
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
    const prop = kind === 'humanoid' ? characterPreview(modelAssetId, appearance) : createProp({ id: 'object-preview', modelAssetId, geometry, dimensions: [1, 1, 1] }); scene.add(prop.root);
    let disposed = false, loaded = false;
    function fit() {
      if (!loaded) return;
      const requested = latestDimensions.current;
      // Humanoid dimensions are multipliers against the editor's reference body,
      // whereas prop dimensions describe their exact bounding box.
      const size = requested ? kind === 'humanoid' ? prop.naturalSize.map((value, axis) => value * requested[axis] / HUMANOID_DIMENSIONS[axis]) : requested : prop.naturalSize;
      const ratio = size.map(value => value / size[1]) as Vec3; prop.resize(ratio);
      const radius = Math.hypot(...ratio) / 2;
      const halfAngle = Math.atan(Math.tan(38 * Math.PI / 360) * Math.min(1, camera.aspect));
      const distance = radius / Math.sin(halfAngle) * 1.15;
      camera.far = Math.max(100, distance + radius * 2); camera.updateProjectionMatrix();
      camera.position.set(distance * .55, .5 + distance * .3, distance * .8); controls.target.set(0, .5, 0); controls.update(); render();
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
      loaded = true; fit(); onSize(prop.naturalSize); setStatus('');
    }).catch(error => { if (!disposed) setStatus(error.message); });
    return () => { disposed = true; frame.current = null; resize.disconnect(); controls.removeEventListener('change', render); controls.dispose(); prop.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); };
  }, [source, onSize, tone, visible]);
  useEffect(() => { frame.current?.(); }, [dimensions?.[0], dimensions?.[1], dimensions?.[2]]);
  return <div className="object-model-preview"><div ref={host} />{status && (status === 'Loading model...' ? <section className="model-preview-progress"><ProgressStatus key={source} label={status} /></section> : <p role="alert">{status}</p>)}</div>;
}
