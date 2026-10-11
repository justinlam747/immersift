import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { BONES, type Vec3 } from '../core/project';
import { createJointAdapter } from './rigAdapter';
import { createSelectionHighlighter } from './selectionHighlight';
import { createHumanoidAppearance } from './humanoidAppearance';
import { CHARACTER_BONES, mapCharacterBones } from '../core/characterRig';
import { disposeModel, loadModel } from './modelAsset';
import { createPovLegRig } from '../core/phoneFeet';

let sourceAsset: Promise<THREE.Group> | undefined;
async function loadSourceAsset() {
  try { return await (sourceAsset ??= new GLTFLoader().loadAsync('/models/humanoid.glb').then(gltf => gltf.scene)); }
  catch (error) { sourceAsset = undefined; throw error; }
}
export async function createMannequin(assetId?: string) {
  if (assetId) {
    const asset = await loadModel(assetId, true);
    try { return buildMannequin(asset, { assetId, reference: await loadSourceAsset() }); }
    catch (error) { disposeModel(asset); throw error; }
  }
  const asset = clone(await loadSourceAsset()) as THREE.Group;
  // SkeletonUtils creates independent bones, while geometry/material clones keep
  // per-character selection and appearance attributes isolated.
  asset.traverse(object => {
    if (!(object instanceof THREE.SkinnedMesh)) return;
    object.geometry = object.geometry.clone();
    object.material = Array.isArray(object.material) ? object.material.map(material => material.clone()) : object.material.clone();
  });
  return buildMannequin(asset);
}

// Keep the original skinned geometry and full skeleton. The editor maps only its
// 17 major controls; fingers, shoulders and additional spine bones are preserved.
export function buildMannequin(asset: THREE.Group, custom?: { assetId: string; reference: THREE.Group }) {
  const root = new THREE.Group(); root.name = 'model'; root.add(asset);
  const meshes: THREE.SkinnedMesh[] = [];
  const renderMeshes: THREE.Mesh[] = [];
  const sourceBones = new Map<string, THREE.Bone>();
  asset.traverse(object => {
    if (object instanceof THREE.Mesh) renderMeshes.push(object);
    if (object instanceof THREE.Bone) sourceBones.set(object.name, object);
    if (object instanceof THREE.SkinnedMesh) { object.castShadow = true; object.receiveShadow = true; object.frustumCulled = false; meshes.push(object); }
  });
  if (!meshes.length) throw new Error('The humanoid asset does not contain a skinned mesh.');
  const bones = custom ? mapCharacterBones([...sourceBones].map(([name, value]) => ({ name, value }))) : new Map<string, THREE.Bone>();
  for (const definition of BONES) {
    if (custom) continue;
    const originalName = CHARACTER_BONES[definition.id][0];
    const bone = sourceBones.get(originalName) ?? sourceBones.get(THREE.PropertyBinding.sanitizeNodeName(originalName));
    if (!bone) throw new Error(`The humanoid asset is missing ${definition.name}.`);
    bones.set(definition.id, bone);
  }
  asset.updateMatrixWorld(true);
  if (custom) {
    // Bring T/A-pose imports to the mannequin's neutral limb directions before
    // recording adapter rest frames. Skin bind matrices remain unchanged.
    custom.reference.updateMatrixWorld(true);
    const referenceBones = new Map<string, THREE.Bone>();
    custom.reference.traverse(object => { if (object instanceof THREE.Bone) referenceBones.set(object.name, object); });
    const reference = mapCharacterBones([...referenceBones].map(([name, value]) => ({ name, value })));
    const bodyFrame = (rig: Map<string, THREE.Bone>) => {
      const up = rig.get('head')!.getWorldPosition(new THREE.Vector3()).sub(rig.get('hips')!.getWorldPosition(new THREE.Vector3())).normalize();
      const side = rig.get('thigh.L')!.getWorldPosition(new THREE.Vector3()).sub(rig.get('thigh.R')!.getWorldPosition(new THREE.Vector3()));
      side.addScaledVector(up, -side.dot(up)).normalize();
      if (up.lengthSq() < .5 || side.lengthSq() < .5) throw new Error('Unsupported character skeleton: invalid body orientation.');
      return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, up, new THREE.Vector3().crossVectors(side, up)));
    };
    asset.quaternion.premultiply(bodyFrame(reference).multiply(bodyFrame(bones).invert()));
    asset.updateMatrixWorld(true);
    const children: Record<string, string> = { hips: 'spine', spine: 'chest', chest: 'neck', neck: 'head', 'arm.L': 'forearm.L', 'forearm.L': 'hand.L', 'arm.R': 'forearm.R', 'forearm.R': 'hand.R', 'thigh.L': 'shin.L', 'shin.L': 'foot.L', 'thigh.R': 'shin.R', 'shin.R': 'foot.R' };
    for (const [id, child] of Object.entries(children)) {
      const bone = bones.get(id)!, target = reference.get(id)!;
      const direction = bones.get(child)!.getWorldPosition(new THREE.Vector3()).sub(bone.getWorldPosition(new THREE.Vector3())).normalize();
      const neutral = reference.get(child)!.getWorldPosition(new THREE.Vector3()).sub(target.getWorldPosition(new THREE.Vector3())).normalize();
      if (direction.lengthSq() < .5 || neutral.lengthSq() < .5) throw new Error('Unsupported character skeleton: invalid limb lengths.');
      const rotation = new THREE.Quaternion().setFromUnitVectors(direction, neutral).multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
      bone.quaternion.copy(bone.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(rotation));
      bone.updateMatrixWorld(true);
    }
    meshes.forEach(mesh => mesh.computeBoundingBox());
  }
  const bounds = new THREE.Box3().setFromObject(asset);
  const height = bounds.max.y - bounds.min.y;
  if (!Number.isFinite(height) || height <= 0) throw new Error('The humanoid asset has invalid bounds.');
  const normalization = 1.9 / height;
  const center = bounds.getCenter(new THREE.Vector3());
  asset.scale.multiplyScalar(normalization);
  asset.position.set(-center.x * normalization, -bounds.min.y * normalization, -center.z * normalization);
  root.updateMatrixWorld(true);
  const adapters = new Map(BONES.map(def => [def.id, createJointAdapter(bones.get(def.id)!, def.rest)]));
  const reverseBones = new Map([...bones].map(([id, bone]) => [bone, id]));
  const markers = new Map<string, THREE.Mesh>();
  const markerGeometry = new THREE.OctahedronGeometry(.02 / normalization);
  const markerMaterial = new THREE.MeshBasicMaterial({ color: '#b45122', depthTest: false });
  for (const [id, bone] of bones) {
    const marker = new THREE.Mesh(markerGeometry, markerMaterial);
    marker.renderOrder = 5; marker.userData.boneId = id; bone.add(marker); markers.set(id, marker);
  }
  const helper = new THREE.SkeletonHelper(root);
  const helperMaterial = helper.material as THREE.LineBasicMaterial;
  helperMaterial.color.set('#b45122'); helperMaterial.depthTest = false; helperMaterial.transparent = true; helperMaterial.opacity = .55; helper.renderOrder = 4;
  function majorJoint(bone: THREE.Object3D | null): string | undefined {
    while (bone) { const id = reverseBones.get(bone as THREE.Bone); if (id) return id; bone = bone.parent; }
    return undefined;
  }
  const partVertices = new Map<string, number[][]>();
  const point = new THREE.Vector3();
  const appearance = createHumanoidAppearance(meshes);
  const ownedTextures = new Set<THREE.Texture>();
  if (custom) for (const mesh of renderMeshes) for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) for (const value of Object.values(material)) if (value instanceof THREE.Texture) ownedTextures.add(value);
  return {
    root, bones, meshes, markers, helper, assetId: custom?.assetId,
    appearance,
    highlightJoint: createSelectionHighlighter(meshes, majorJoint),
    getPartBounds(id: string, target = new THREE.Box3()) {
      let vertices = partVertices.get(id);
      if (!vertices) {
        vertices = meshes.map(mesh => {
          const indices = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
          const selected: number[] = [];
          for (let vertex = 0; vertex < indices.count; vertex++) {
            let influence = 0;
            for (let slot = 0; slot < 4; slot++) {
              if (id === 'model' || majorJoint(mesh.skeleton.bones[indices.getComponent(vertex, slot)]) === id) influence += weights.getComponent(vertex, slot);
            }
            if (influence >= .25) selected.push(vertex);
          }
          return selected;
        });
        partVertices.set(id, vertices);
      }
      root.updateMatrixWorld(true);
      target.makeEmpty();
      meshes.forEach((mesh, index) => {
        for (const vertex of vertices[index]) target.expandByPoint(mesh.getVertexPosition(vertex, point).applyMatrix4(mesh.matrixWorld));
      });
      return target;
    },
    setJointPose: (id: string, value: Vec3) => adapters.get(id)?.apply(value),
    readJointPose: (id: string): Vec3 => adapters.get(id)?.read() ?? [0, 0, 0],
    createPovLegRig() {
      const copies = new Map<THREE.Object3D, THREE.Object3D>();
      function copyTransforms(source: THREE.Object3D): THREE.Object3D {
        const target = source instanceof THREE.Bone ? new THREE.Bone() : new THREE.Object3D();
        target.position.copy(source.position); target.quaternion.copy(source.quaternion); target.scale.copy(source.scale);
        copies.set(source, target);
        for (const child of source.children) if (!child.userData.boneId) target.add(copyTransforms(child));
        return target;
      }
      const skeleton = copyTransforms(root);
      const copiedBones = new Map([...bones].map(([id, bone]) => [id, copies.get(bone) as THREE.Bone]));
      return createPovLegRig(skeleton, copiedBones, new Map([...adapters].map(([id, adapter]) => [id, adapter.copy(copiedBones.get(id)!)])));
    },
    pickJoint(hit: THREE.Intersection): string | undefined {
      if (hit.object.userData.boneId) return hit.object.userData.boneId;
      const mesh = hit.object;
      if (!(mesh instanceof THREE.SkinnedMesh) || !hit.face) return undefined;
      const indices = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
      const scores = new Map<string, number>();
      for (const vertex of [hit.face.a, hit.face.b, hit.face.c]) {
        for (let i = 0; i < 4; i++) {
          const weight = weights.getComponent(vertex, i);
          if (!weight) continue;
          const id = majorJoint(mesh.skeleton.bones[indices.getComponent(vertex, i)]);
          if (id) scores.set(id, (scores.get(id) ?? 0) + weight);
        }
      }
      return [...scores].sort((a, b) => b[1] - a[1])[0]?.[0];
    },
    dispose() {
      appearance.dispose();
      ownedTextures.forEach(texture => { texture.dispose(); const data = texture.source.data; if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) data.close(); });
      const geometries = new Set(renderMeshes.map(mesh => mesh.geometry));
      const materials = new Set(renderMeshes.flatMap(mesh => Array.isArray(mesh.material) ? mesh.material : [mesh.material]));
      const skeletons = new Set(meshes.map(mesh => mesh.skeleton));
      geometries.forEach(geometry => geometry.dispose()); materials.forEach(material => material.dispose()); skeletons.forEach(skeleton => skeleton.dispose());
      markerGeometry.dispose(); markerMaterial.dispose(); helper.geometry.dispose(); helperMaterial.dispose();
    },
  };
}
export type Mannequin = ReturnType<typeof buildMannequin>;
