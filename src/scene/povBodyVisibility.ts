import { Bone, BufferGeometry, Mesh, Object3D, SkinnedMesh } from 'three';

interface PovBody {
  bones: ReadonlyMap<string, Bone>;
  meshes: readonly SkinnedMesh[];
  renderMeshes: readonly Mesh[];
  markers: ReadonlyMap<string, Mesh>;
  helper: Object3D;
}
function below(object: Object3D, ancestor: Object3D | undefined) {
  for (let parent: Object3D | null = object; parent; parent = parent.parent) if (parent === ancestor) return true;
  return false;
}

/** Keep the performer's arms and body in first person while removing geometry around the eye. */
export function createPovBodyVisibility(model: PovBody) {
  const head = model.bones.get('head'), neck = model.bones.get('neck');
  const geometries = new Map<SkinnedMesh, { source: BufferGeometry; pov: BufferGeometry }>();
  const hiddenMeshes = model.renderMeshes.filter(mesh => !(mesh instanceof SkinnedMesh) && (below(mesh, head) || below(mesh, neck)));
  function geometry(mesh: SkinnedMesh) {
    const cached = geometries.get(mesh);
    if (cached && (cached.source === mesh.geometry || cached.pov === mesh.geometry)) return cached.pov;
    cached?.pov.dispose();
    const source = mesh.geometry, skin = source.getAttribute('skinIndex'), weights = source.getAttribute('skinWeight');
    if (!skin || !weights) return source;
    const headVertices = new Uint8Array(skin.count);
    for (let vertex = 0; vertex < skin.count; vertex++) {
      let headWeight = 0, otherWeight = 0;
      for (let slot = 0; slot < skin.itemSize; slot++) {
        const bone = mesh.skeleton.bones[skin.getComponent(vertex, slot)], weight = weights.getComponent(vertex, slot);
        if (bone && (below(bone, head) || below(bone, neck))) headWeight += weight;
        else otherWeight += weight;
      }
      headVertices[vertex] = headWeight > otherWeight ? 1 : 0;
    }
    const sourceIndex = source.getIndex(), count = sourceIndex?.count ?? source.getAttribute('position').count;
    const groups = source.groups.length ? source.groups : [{ start: 0, count, materialIndex: 0 }];
    const indices: number[] = [], pov = source.clone(); pov.clearGroups();
    const highlight = pov.getAttribute('compositionPartWeight');
    if (highlight) for (let vertex = 0; vertex < highlight.count; vertex++) highlight.setX(vertex, 0);
    const drawStart = source.drawRange.start, drawEnd = Math.min(count, drawStart + source.drawRange.count);
    for (const group of groups) {
      const start = indices.length;
      for (let triangle = Math.max(group.start, drawStart); triangle + 2 < Math.min(group.start + group.count, drawEnd); triangle += 3) {
        const a = sourceIndex?.getX(triangle) ?? triangle, b = sourceIndex?.getX(triangle + 1) ?? triangle + 1, c = sourceIndex?.getX(triangle + 2) ?? triangle + 2;
        if (headVertices[a] + headVertices[b] + headVertices[c] < 2) indices.push(a, b, c);
      }
      pov.addGroup(start, indices.length - start, group.materialIndex);
    }
    pov.setIndex(indices); pov.setDrawRange(0, indices.length);
    geometries.set(mesh, { source, pov });
    return pov;
  }
  return {
    render<T>(render: () => T): T {
      const originals = model.meshes.map(mesh => ({ mesh, geometry: mesh.geometry }));
      const hidden = [...hiddenMeshes, ...model.markers.values(), model.helper].map(object => ({ object, visible: object.visible }));
      try {
        for (const { mesh } of originals) mesh.geometry = geometry(mesh);
        for (const { object } of hidden) object.visible = false;
        return render();
      } finally {
        for (const { mesh, geometry: original } of originals) mesh.geometry = original;
        for (const { object, visible } of hidden) object.visible = visible;
      }
    },
    dispose() { for (const { pov } of geometries.values()) pov.dispose(); geometries.clear(); },
  };
}
