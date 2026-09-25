import { useEffect, useRef, useState } from 'react';
import { Box3, Color, DirectionalLight, Group, HemisphereLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createProp } from '../scene/prop';
import type { Vec3 } from '../core/project';
import { createMannequin, type Mannequin } from '../scene/mannequin';

function characterPreview(assetId: string) {
  const root = new Group(); let model: Mannequin | undefined, disposed = false, size: Vec3 = [1, 1, 1];
  const ready = createMannequin(assetId).then(value => {
    if (disposed) { value.dispose(); return; }
    model = value; root.add(model.root); model.markers.forEach(marker => { marker.visible = false; });
    size = new Box3().setFromObject(model.root).getSize(new Vector3()).toArray() as Vec3;
  });
  return { root, ready, get naturalSize() { return size; }, resize(dimensions: Vec3) { root.scale.set(...dimensions.map((value, index) => value / size[index]) as Vec3); }, dispose() { disposed = true; model?.dispose(); } };
}

export default function ObjectModelPreview({ assetId, onSize, character = false }: { assetId: string; onSize: (size: Vec3 | null) => void; character?: boolean }) {
  const host = useRef<HTMLDivElement>(null), [status, setStatus] = useState('Loading model...');
  useEffect(() => {
    onSize(null); setStatus('Loading model...');
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ antialias: true }); } catch { setStatus('This browser could not start the 3D preview.'); return; }
    const container = host.current!; renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); container.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', character ? 'Generated character 3D preview' : 'Generated object 3D preview');
    const scene = new Scene(); scene.background = new Color('#f3f2ef');
    scene.add(new HemisphereLight('#ffffff', '#b5b2a9', 3));
    const light = new DirectionalLight('#ffffff', 3); light.position.set(3, 5, 4); scene.add(light);
    const camera = new PerspectiveCamera(38, 1, .01, 100);
    const render = () => renderer.render(scene, camera);
    const controls = new OrbitControls(camera, renderer.domElement); controls.enablePan = false; controls.addEventListener('change', render);
    const prop = character ? characterPreview(assetId) : createProp({ id: 'object-preview', modelAssetId: assetId, dimensions: [1, 1, 1] }); scene.add(prop.root);
    let disposed = false;
    const resize = new ResizeObserver(() => { const width = container.clientWidth; renderer.setSize(width, width); camera.aspect = 1; camera.updateProjectionMatrix(); render(); }); resize.observe(container);
    void prop.ready.then(() => {
      if (disposed) return;
      const size = prop.naturalSize, ratio = size.map(value => value / size[1]) as Vec3; prop.resize(ratio);
      const radius = Math.hypot(...ratio) / 2, distance = radius / Math.sin(38 * Math.PI / 360) * 1.15;
      camera.far = Math.max(100, distance + radius * 2); camera.updateProjectionMatrix();
      camera.position.set(distance * .55, .5 + distance * .3, distance * .8); controls.target.set(0, .5, 0); controls.update();
      onSize(size); setStatus(''); render();
    }).catch(error => { if (!disposed) setStatus(error.message); });
    return () => { disposed = true; resize.disconnect(); controls.removeEventListener('change', render); controls.dispose(); prop.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); };
  }, [assetId, character, onSize]);
  return <div className="object-model-preview"><div ref={host} />{status && <p role="status">{status}</p>}</div>;
}
