import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { Bone, BoxGeometry, Mesh, MeshBasicMaterial, SkinnedMesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildMannequin } from '../src/scene/mannequin';
import { createPovBodyVisibility } from '../src/scene/povBodyVisibility';

async function model() {
  const bytes = await readFile('public/models/humanoid.glb');
  return buildMannequin((await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene);
}
function descendant(bone: Bone, ancestor: Bone) {
  for (let current: Bone | null = bone; current; current = current.parent instanceof Bone ? current.parent : null) if (current === ancestor) return true;
  return false;
}
function triangles(mesh: SkinnedMesh) {
  const index = mesh.geometry.getIndex(), count = index?.count ?? mesh.geometry.getAttribute('position').count;
  return Array.from({ length: count / 3 }, (_, triangle) => [0, 1, 2].map(corner => index?.getX(triangle * 3 + corner) ?? triangle * 3 + corner));
}
it('removes actual humanoid head triangles while preserving every body and arm triangle and its material group', async () => {
  const rig = await model();
  try {
    const sources = rig.meshes.map(mesh => mesh.geometry);
    const expected = rig.meshes.map(mesh => {
      const skin = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
      const headVertex = (vertex: number) => {
        let head = 0, rest = 0;
        for (let slot = 0; slot < 4; slot++) {
          const bone = mesh.skeleton.bones[skin.getComponent(vertex, slot)], weight = weights.getComponent(vertex, slot);
          if (descendant(bone, rig.bones.get('neck')!)) head += weight; else rest += weight;
        }
        return head > rest;
      };
      const all = triangles(mesh);
      return { removed: all.filter(triangle => triangle.filter(headVertex).length >= 2),
        preserved: all.filter(triangle => triangle.filter(headVertex).length < 2), groups: [...mesh.geometry.groups] };
    });
    expect(expected.reduce((count, item) => count + item.removed.length, 0)).toBeGreaterThan(0);
    rig.povBody.render(() => {
      expect(rig.root.visible).toBe(true);
      expect(rig.helper.visible).toBe(false);
      expect([...rig.markers.values()].every(marker => !marker.visible)).toBe(true);
      rig.meshes.forEach((mesh, index) => {
        const actual = triangles(mesh);
        expect(actual).toEqual(expected[index].preserved);
        expect(mesh.geometry.groups.map(group => group.materialIndex)).toEqual(expected[index].groups.length
          ? expected[index].groups.map(group => group.materialIndex) : [0]);
        expect(mesh.geometry.groups.reduce((count, group) => count + group.count, 0)).toBe(actual.length * 3);
      });
    });
    rig.meshes.forEach((mesh, index) => expect(mesh.geometry).toBe(sources[index]));
    expect(rig.helper.visible).toBe(true);
    expect([...rig.markers.values()].every(marker => marker.visible)).toBe(true);
  } finally { rig.dispose(); }
});
it('restores original geometry and visibility after a failed render and releases cached geometry on model disposal', async () => {
  const rig = await model();
  const sources = rig.meshes.map(mesh => mesh.geometry), groups = sources.map(source => structuredClone(source.groups));
  const firstMarker = rig.markers.values().next().value!; firstMarker.visible = false;
  let disposed = 0;
  expect(() => rig.povBody.render(() => {
    rig.meshes.forEach(mesh => mesh.geometry.addEventListener('dispose', () => { disposed++; }));
    throw new Error('Render failed');
  })).toThrow('Render failed');
  rig.meshes.forEach((mesh, index) => { expect(mesh.geometry).toBe(sources[index]); expect(mesh.geometry.groups).toEqual(groups[index]); });
  expect(rig.helper.visible).toBe(true); expect(firstMarker.visible).toBe(false);
  rig.dispose(); expect(disposed).toBe(rig.meshes.length);
});
it('hides a static head accessory while retaining an unrelated mesh and reuses cached body geometry', async () => {
  const rig = await model(), accessory = new Mesh(new BoxGeometry(.05, .05, .05), new MeshBasicMaterial());
  rig.bones.get('head')!.add(accessory);
  const visibility = createPovBodyVisibility({ ...rig, renderMeshes: [...rig.renderMeshes, accessory] });
  let bodyGeometry: unknown;
  try {
    visibility.render(() => { expect(accessory.visible).toBe(false); bodyGeometry = rig.meshes[0].geometry; });
    expect(accessory.visible).toBe(true);
    visibility.render(() => {
      expect(rig.meshes[0].geometry).toBe(bodyGeometry);
      visibility.render(() => { expect(rig.meshes[0].geometry).toBe(bodyGeometry); expect(accessory.visible).toBe(false); });
      expect(rig.meshes[0].geometry).toBe(bodyGeometry); expect(accessory.visible).toBe(false);
    });
  } finally { visibility.dispose(); accessory.removeFromParent(); accessory.geometry.dispose(); (accessory.material as MeshBasicMaterial).dispose(); rig.dispose(); }
});
