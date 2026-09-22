import { Box3, BoxGeometry, Color, CylinderGeometry, Group, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three';
import { toQuaternion, type SceneObject, type Vec3 } from '../core/project';
import type { PropGeometry } from '../core/propGeometry';
import { disposeModel, loadModel } from './modelAsset';

type PropObject = Pick<SceneObject, 'id' | 'geometry' | 'dimensions' | 'modelAssetId'>;
export const propSignature = (object: PropObject) => JSON.stringify([object.geometry, object.modelAssetId]);
export function createProp(object: PropObject) {
  const root = new Group(), normalized = new Group(); root.add(normalized);
  const meshes: Mesh[] = [], colors = new Map<MeshStandardMaterial, Color>();
  let shape = new Group(), size = new Vector3(1, 1, 1), dimensions = object.dimensions;
  let disposed = false, loaded = false, error = '';
  const resize = (value: Vec3) => { dimensions = value; normalized.scale.set(value[0] / size.x, value[1] / size.y, value[2] / size.z); };
  function install(group: Group) {
    if (disposed) { disposeModel(group); return; }
    shape = group;
    const bounds = new Box3().setFromObject(shape); size = bounds.getSize(new Vector3());
    if (![size.x, size.y, size.z].every(value => Number.isFinite(value) && value > 1e-6)) { disposeModel(shape); throw new Error('The model has empty or invalid dimensions.'); }
    const center = bounds.getCenter(new Vector3());
    shape.position.x -= center.x; shape.position.y -= bounds.min.y; shape.position.z -= center.z;
    shape.traverse(child => {
      if (!(child instanceof Mesh)) return;
      child.castShadow = child.receiveShadow = true; child.userData.objectId = object.id; meshes.push(child);
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
        if (material instanceof MeshStandardMaterial) colors.set(material, material.emissive.clone());
      }
    });
    normalized.add(shape); resize(dimensions); loaded = true;
  }
  function primitive() {
    const group = new Group();
    const parts: PropGeometry['parts'] = object.geometry?.parts ?? [{ shape: 'box', position: [0, .5, 0], size: [1, 1, 1], rotation: [0, 0, 0], color: '#cdc7bc' }];
    for (const part of parts) {
      const geometry = part.shape === 'box' ? new BoxGeometry(1, 1, 1) : part.shape === 'sphere' ? new SphereGeometry(.5, 24, 16) : new CylinderGeometry(.5, .5, 1, 24);
      const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: part.color, roughness: .7 }));
      mesh.position.fromArray(part.position); mesh.scale.fromArray(part.size); mesh.quaternion.copy(toQuaternion(part.rotation)); group.add(mesh);
    }
    install(group);
  }
  if (!object.modelAssetId) primitive();
  const ready = object.modelAssetId ? loadModel(object.modelAssetId).then(install).catch(reason => { error = reason instanceof Error ? reason.message : 'The model could not load.'; throw new Error(error); }) : Promise.resolve();
  void ready.catch(() => {});
  const highlightColor = new Color('#372315');
  return { root, meshes, ready, signature: propSignature(object), resize,
    get loaded() { return loaded; }, get error() { return error; },
    get naturalSize(): Vec3 { return size.toArray() as Vec3; },
    highlight(selected: boolean) { colors.forEach((color, material) => { material.emissive.copy(color); if (selected) material.emissive.add(highlightColor); }); },
    dispose() { disposed = true; if (loaded) disposeModel(shape); root.clear(); },
  };
}
